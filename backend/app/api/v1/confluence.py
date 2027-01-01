"""Confluence dashboard and setup journal endpoints."""
import time
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from backend.app.analysis.confluence import build_confluence
from backend.app.analysis.market_structure.service import timeframe_to_milliseconds
from backend.app.analysis.service import _extract_ohlcv
from backend.app.api.v1.analysis import _handle_provider_exception
from backend.app.data.providers.base import BaseMarketDataProvider
from backend.app.data.providers.exceptions import ProviderSymbolNotFoundError
from backend.app.data.providers.factory import get_active_provider
from backend.app.journal import service as journal
from backend.app.research.confluence_test import pip_size

router = APIRouter(tags=["Confluence"])


@router.get("/confluence", summary="1H / 15M / 3M confluence, levels and if/then plan")
def confluence(symbol: Optional[str] = None, stop_pips: float = Query(default=10, ge=1, le=500), reward: float = Query(default=3, ge=0.5, le=20),
               provider: BaseMarketDataProvider = Depends(get_active_provider)):
    if not hasattr(provider, "get_history"):
        raise HTTPException(400, f"The confluence dashboard needs forex data, but the active provider is {provider.name}. Set MARKET_DATA_PROVIDER=mt5-live (or mt5 for CSV files).")
    now = time.time_ns() // 1_000_000
    try:
        target = provider.validate_symbol(symbol)
        raw = {"1h": provider.get_history(target, "1h", 300), "15m": provider.get_history(target, "15m")}
        try:
            raw["3m"] = provider.get_history(target, "3m", 300)
        except ProviderSymbolNotFoundError:
            raw["3m"] = []  # 3M is optional for file users
        ticker = provider.get_ticker(target)
    except Exception as exc:
        _handle_provider_exception(exc, provider.name)
    closed = {}
    try:
        for frame, candles in raw.items():
            duration = timeframe_to_milliseconds(frame)
            closed[frame] = [c for c in candles if c["timestamp"] + duration <= now]
            if closed[frame]:
                _extract_ohlcv(closed[frame])
        pip, bid, ask = pip_size(target), ticker["bid"], ticker["ask"]
        result = build_confluence(h1=closed["1h"][-200:], m15=closed["15m"][-200:], m3=closed["3m"][-200:], history=closed["15m"],
                                  price=ticker["last_price"], pip=pip, stop_pips=stop_pips, reward=reward,
                                  spread_pips=(ask - bid) / pip if ask and bid else None,
                                  day_offset_ms=int(provider.utc_offset_hours * 3_600_000))
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return {"exchange": provider.name, "symbol": target, "age_minutes": max(0, (now - result["as_of"]) / 60_000), **result,
            "candles": {frame: raw[frame][-160:] for frame in raw}}


class SetupCreate(BaseModel):
    symbol: str = Field(min_length=3, max_length=20)
    side: Literal["buy", "sell"]
    price: float = Field(gt=0, allow_inf_nan=False)
    stop_pips: float = Field(gt=0, allow_inf_nan=False)
    items: dict[str, Literal["supports", "against", "neutral"]] = Field(max_length=20)
    note: str = Field(default="", max_length=500)


class SetupResult(BaseModel):
    result_r: float = Field(ge=-20, le=100, allow_inf_nan=False)


@router.get("/journal")
def get_journal(): return journal.summary()


@router.post("/journal", status_code=201)
def add_setup(request: SetupCreate): return journal.add(**request.model_dump())


@router.post("/journal/{setup_id}/result")
def set_setup_result(setup_id: int, request: SetupResult):
    row = journal.set_result(setup_id, request.result_r)
    if not row: raise HTTPException(404, "Setup not found.")
    return row
