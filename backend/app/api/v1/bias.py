"""Bias, pair scanner, past record and volume map endpoints."""
import threading
import time
from datetime import datetime, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query

from backend.app.analysis import bias
from backend.app.analysis.market_structure.service import timeframe_to_milliseconds
from backend.app.analysis.volume_map import volume_map
from backend.app.api.v1.analysis import _handle_provider_exception
from backend.app.data.providers.base import BaseMarketDataProvider
from backend.app.data.providers.exceptions import ProviderSymbolNotFoundError
from backend.app.data.providers.factory import get_active_provider
from backend.app.macro import sources
from backend.app.research.confluence_test import pip_size

router = APIRouter(tags=["Bias"])
_records: dict[tuple, dict] = {}
_record_lock = threading.Lock()


def _require_forex(provider: BaseMarketDataProvider) -> None:
    if not hasattr(provider, "get_history"):
        raise HTTPException(400, f"This page needs forex data, but the active provider is {provider.name}. Start it with start.ps1.")


def _hourly(provider, count: int, now: int) -> dict[str, list]:
    out = {}
    for symbol in bias.MAJORS:
        try:
            out[symbol] = [c for c in provider.get_history(symbol, "1h", count) if c["timestamp"] + bias.HOUR_MS <= now]
        except ProviderSymbolNotFoundError:
            continue  # not every broker lists every major
        except Exception as exc:
            _handle_provider_exception(exc, provider.name)
    if not out:
        raise HTTPException(404, "None of the dollar majors were found.")
    return out


def _macro() -> tuple[dict, dict]:
    loaded = {name: sources.load(name) for name in sources.SOURCES}
    return {k: v["data"] for k, v in loaded.items()}, {k: {"age_hours": v["age_hours"], "error": v["error"], "available": v["data"] is not None} for k, v in loaded.items()}


def _record_key(provider, symbol: str) -> tuple:
    return provider.name, symbol, datetime.now(timezone.utc).date()


@router.get("/bias", summary="Bias for every dollar major, with the best pairs first")
def get_bias(provider: BaseMarketDataProvider = Depends(get_active_provider)):
    _require_forex(provider)
    now = time.time_ns() // 1_000_000
    moment = datetime.fromtimestamp(now / 1000, timezone.utc)
    candles = _hourly(provider, bias.HISTORY + 50, now)
    macro, status = _macro()
    offset = int(provider.utc_offset_hours * bias.HOUR_MS)
    session = bias.session_open(moment)
    # The feed covers one week, so a copy from an earlier week says nothing about today.
    calendar_ok = bool(macro["calendar"]) and macro["calendar"][-1]["time"] > now - bias.DAY_MS and (status["calendar"]["age_hours"] or 0) < 48
    pairs = []
    for symbol, h1 in candles.items():
        pip = pip_size(symbol)
        try:
            votes = bias.factors(symbol, candles, macro, moment.date(), offset, pip)
        except ValueError:
            continue
        record = _records.get(_record_key(provider, symbol))
        dropped = {k for k, r in record["records"].items() if r["verdict"] == "hurt"} if record else set()
        result = bias.decide(votes, dropped)
        news = bias.news_for(symbol, macro["calendar"] if calendar_ok else None, now)
        if news["blocking"]:
            result = {**result, "verdict": "stand_aside"}
        used = bias.range_used(h1, offset)
        try:
            ticker = provider.get_ticker(symbol)
            price = ticker["last_price"]
            spread = (ticker["ask"] - ticker["bid"]) / pip if ticker["ask"] and ticker["bid"] else None
        except Exception:
            price, spread = h1[-1]["close"], None
        closed = now - h1[-1]["timestamp"] > 3 * bias.HOUR_MS
        blocks = [text for test, text in (
            (closed, "Market closed"), (news["blocking"], "Big news within 30 minutes"), (not calendar_ok, "News calendar unavailable"),
            (not session, "Outside London and New York hours"), (news["holidays"], "Bank holiday, so moves may be thin"),
            (used is not None and used >= 1, "Already moved its normal daily range"),
            (spread is not None and spread > 3, f"Wide spread ({spread or 0:.1f} pips)")) if test]
        pairs.append({"symbol": symbol, "price": price, "pip": pip, "spread_pips": spread, "range_used": used, **result,
                      "factors": [{**f, "dropped": f["key"] in dropped} for f in votes], "news": news, "blocks": blocks,
                      "suggested": result["verdict"] in ("buy", "sell") and result["conviction"] != "weak" and not blocks})
    pairs.sort(key=lambda p: (p["suggested"], p["verdict"] in ("buy", "sell"), p["score"], -(p["spread_pips"] or 0)), reverse=True)
    return {"time": now, "session": session, "calendar_ok": calendar_ok, "sources": status, "pairs": pairs, "missing": [s for s in bias.MAJORS if s not in candles]}


@router.get("/bias/record", summary="How often this bias was right in the past")
def get_record(symbol: str = "EUR/USD", provider: BaseMarketDataProvider = Depends(get_active_provider)):
    _require_forex(provider)
    target = symbol.strip().upper()
    if target not in bias.MAJORS:
        raise HTTPException(400, f"Only the dollar majors are covered: {', '.join(bias.MAJORS)}.")
    key = _record_key(provider, target)
    with _record_lock:  # slow, so never run it twice at once
        if key not in _records:
            candles = _hourly(provider, 25_000, time.time_ns() // 1_000_000)
            if target not in candles:
                raise HTTPException(404, f"Your broker does not list {target}.")
            macro, _ = _macro()
            _records[key] = bias.evidence(target, candles, macro, int(provider.utc_offset_hours * bias.HOUR_MS), pip_size(target))
        return _records[key]


@router.get("/volume-map", summary="Volume at each price inside every candle")
def get_volume_map(symbol: Optional[str] = None, timeframe: Literal["15m", "1h", "4h", "1d"] = "1h", count: int = Query(default=12, ge=3, le=24),
                   provider: BaseMarketDataProvider = Depends(get_active_provider)):
    _require_forex(provider)
    duration = timeframe_to_milliseconds(timeframe)
    try:
        target = provider.validate_symbol(symbol)
        m1 = provider.get_history(target, "1m", min(25_000, (count + 1) * duration // 60_000))
        result = volume_map(m1, duration, pip_size(target), count, int(provider.utc_offset_hours * bias.HOUR_MS))
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except Exception as exc:
        _handle_provider_exception(exc, provider.name)
    return {"symbol": target, "timeframe": timeframe, "pip": pip_size(target), **result}
