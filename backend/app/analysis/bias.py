"""Day-trading bias for the dollar majors: which side, if any, before looking for an entry.

Four "today" votes set the direction. Three slow "background" votes can only raise
or lower conviction, because positions are closed the same day. News blocks it all.
Votes are +1 (pair up), -1 (pair down) or 0.
"""
from __future__ import annotations

import bisect
import math
from datetime import date, datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

import numpy as np

from backend.app.analysis.indicators import atr
from backend.app.analysis.market_structure import calculate_market_structure
from backend.app.analysis.volume_flow import volume_profile

MAJORS = ("EUR/USD", "GBP/USD", "USD/JPY", "USD/CHF", "USD/CAD", "AUD/USD", "NZD/USD")
HOUR_MS, DAY_MS = 3_600_000, 86_400_000
NEWS_MS = 30 * 60_000
HISTORY = 2000  # hourly candles, about 80 trading days


def foreign(symbol: str) -> str:
    return symbol.replace("USD", "").strip("/")


def usd_sign(symbol: str) -> int:
    """+1 when a stronger dollar pushes the pair up."""
    return 1 if symbol.startswith("USD/") else -1


def _ema(values: np.ndarray, period: int) -> np.ndarray:
    out, k = np.empty(len(values)), 2 / (period + 1)
    out[0] = values[0]
    for i in range(1, len(values)):
        out[i] = values[i] * k + out[i - 1] * (1 - k)
    return out


def _trend(closes: np.ndarray, period: int, slope: int) -> int:
    if len(closes) < period + slope:
        return 0
    line = _ema(closes, period)
    above, rising = closes[-1] > line[-1], line[-1] > line[-1 - slope]
    return 1 if above and rising else -1 if not above and not rising else 0


def dollar_move(symbol: str, h1: list[dict[str, Any]]) -> float | None:
    """Last 24 hours, in units of normal daily noise, signed so + means a stronger dollar."""
    if len(h1) < 60:
        return None
    last = h1[-60:]
    noise = float(atr([c["high"] for c in last], [c["low"] for c in last], [c["close"] for c in last], 14)[-1]) * math.sqrt(24)
    return (last[-1]["close"] - last[-25]["close"]) / noise * usd_sign(symbol) if noise > 0 else None


def _before(series: list, day: str) -> int:
    return bisect.bisect_right([r[0] for r in series], day)


def rate_vote(symbol: str, day: date, us: list | None, eu: list | None) -> tuple[int, str]:
    """Change over about a month. Yields for a day are only known two days later."""
    if not us:
        return 0, "US yield data isn't available."
    known = (day - timedelta(days=2)).isoformat()
    if symbol == "EUR/USD" and eu:
        american = dict(us)
        gap = [[d, v - american[d]] for d, v in eu if d in american and d <= known]
        label, sign = "Euro minus US two-year yield", 1
    else:
        gap = us[:_before(us, known)]
        label, sign = "US two-year yield", usd_sign(symbol)
    if len(gap) < 21:
        return 0, "Not enough yield history."
    change = gap[-1][1] - gap[-21][1]
    return (0 if abs(change) < 0.05 else sign * (1 if change > 0 else -1)), f"{label} moved {change:+.2f} points in a month (to {gap[-1][0]})."


def cot_vote(symbol: str, day: date, cot: dict | None) -> tuple[int, str]:
    """Four-week change in leveraged funds' net futures position. Reports are days late."""
    rows = (cot or {}).get(foreign(symbol))
    if not rows:
        return 0, "Futures position data isn't available."
    end = _before(rows, (day - timedelta(days=4)).isoformat())
    if not end:
        return 0, "Not enough position history."
    latest = rows[end - 1]
    start = _before(rows, (date.fromisoformat(latest[0]) - timedelta(days=26)).isoformat())
    if not start:
        return 0, "Not enough position history."
    change = latest[1] - rows[start - 1][1]
    vote = 0 if abs(change) < 0.02 else (1 if change > 0 else -1) * -usd_sign(symbol)
    verb = "added to" if change > 0 else "cut"
    return vote, f"Funds {verb} net {foreign(symbol)} positions by {abs(change):.1%} of the market in a month (report {latest[0]})."


def factors(symbol: str, candles: dict[str, list], macro: dict[str, Any], day: date, offset_ms: int = 0, pip: float = 0.0001) -> list[dict[str, Any]]:
    """Every vote, using only the closed hourly candles supplied."""
    h1 = candles[symbol][-HISTORY:]
    if len(h1) < 250:
        raise ValueError(f"Not enough hourly history for {symbol}.")
    days = np.array([(c["timestamp"] + offset_ms) // DAY_MS for c in h1])
    closes = np.array([c["close"] for c in h1])
    daily = closes[np.append(days[1:] != days[:-1], True)]
    words = {1: "up", -1: "down", 0: "unclear"}
    out = []

    def add(key, title, group, vote, detail):
        out.append({"key": key, "title": title, "group": group, "vote": int(vote), "detail": detail})

    vote = _trend(daily, 20, 5)
    add("daily", "Daily trend", "today", vote, f"Daily trend is {words[vote]} (20-day average).")
    moves = [m for s in MAJORS if s != symbol and s in candles and (m := dollar_move(s, candles[s])) is not None]
    vote, text = 0, "Not enough other pairs to judge."
    if len(moves) >= 4:
        mean = sum(moves) / len(moves)
        same = sum((m > 0) == (mean > 0) for m in moves)
        if abs(mean) >= 0.25 and same >= len(moves) * 2 / 3:
            vote = usd_sign(symbol) * (1 if mean > 0 else -1)
        text = f"Dollar {'stronger' if mean > 0 else 'weaker'} against {same} of {len(moves)} other majors in 24 hours" + ("." if vote else ", but not clearly enough to count.")
    add("dollar", "Dollar strength", "today", vote, text)
    state = calculate_market_structure(h1[-200:], "1h")["trend"]["classification"]
    add("structure", "1H structure", "today", {"bullish": 1, "bearish": -1}.get(state, 0), f"1H structure is {state}.")
    now, past = volume_profile(h1[-24:], 30), volume_profile(h1[-48:-24], 30)
    vote, text = 0, "No volume to compare."
    if now and past:
        shift = now["poc"] - past["poc"]
        need = 0.15 * (max(c["high"] for c in h1[-48:]) - min(c["low"] for c in h1[-48:]))
        vote = 0 if abs(shift) < need else 1 if shift > 0 else -1
        text = f"Busiest price moved {shift / pip:+.0f} pips against the previous 24 hours" + ("." if vote else ", too little to count.")
    add("volume", "Volume shift", "today", vote, text)
    vote = _trend(daily, 50, 10)
    add("weekly", "Bigger trend", "background", vote, f"Ten-week trend is {words[vote]}.")
    add("rates", "Interest rates", "background", *rate_vote(symbol, day, macro.get("us2y"), macro.get("eu2y")))
    add("cot", "Futures positions", "background", *cot_vote(symbol, day, macro.get("cot")))
    return out


def decide(votes: list[dict[str, Any]], dropped: set[str] = frozenset()) -> dict[str, Any]:
    """Direction needs today's votes to lead by two with at most one against."""
    def group(name):
        return [f["vote"] for f in votes if f["group"] == name and f["key"] not in dropped]
    today, background = group("today"), sum(group("background"))
    side = 1 if sum(today) > 0 else -1
    if abs(sum(today)) < 2 or today.count(-side) > 1:
        return {"verdict": "mixed", "side": 0, "conviction": None, "score": 0}
    support = background * side
    conviction = "strong" if support >= 1 and sum(today) * side >= 3 else "weak" if support < 0 else "moderate"
    return {"verdict": "buy" if side > 0 else "sell", "side": side, "conviction": conviction, "score": sum(today) * side + support / 2}


def session_open(moment: datetime) -> str | None:
    """London and New York business hours in their own clocks, so daylight saving is handled."""
    if moment.weekday() >= 5:
        return None
    london = 8 <= moment.astimezone(ZoneInfo("Europe/London")).hour < 17
    york = 8 <= moment.astimezone(ZoneInfo("America/New_York")).hour < 17
    return "London and New York" if london and york else "London" if london else "New York" if york else None


def news_for(symbol: str, calendar: list | None, now_ms: int) -> dict[str, Any]:
    wanted = {"USD", foreign(symbol)}
    today = [e for e in calendar or [] if e["currency"] in wanted and -2 * HOUR_MS <= e["time"] - now_ms <= 24 * HOUR_MS]
    big = [e for e in today if e["impact"] == "High"]
    utc_day = now_ms // DAY_MS
    holidays = [e for e in calendar or [] if e["impact"] == "Holiday" and e["currency"] in wanted and e["time"] // DAY_MS == utc_day]
    return {"blocking": next((e for e in big if abs(e["time"] - now_ms) <= NEWS_MS), None), "events": big, "holidays": holidays}


def range_used(h1: list[dict[str, Any]], offset_ms: int) -> float | None:
    """Today's range as a share of the average of the last 14 full days."""
    days: dict[int, list[float]] = {}
    for c in h1[-500:]:
        d = days.setdefault((c["timestamp"] + offset_ms) // DAY_MS, [c["high"], c["low"], 0])
        d[0], d[1], d[2] = max(d[0], c["high"]), min(d[1], c["low"]), d[2] + 1
    ordered = [days[k] for k in sorted(days)]
    full = [d[0] - d[1] for d in ordered[:-1] if d[2] >= 12][-14:]
    return (ordered[-1][0] - ordered[-1][1]) / (sum(full) / len(full)) if full and sum(full) > 0 else None


def _record(rows: list[tuple[int, float]], tests: int) -> dict[str, Any]:
    """Share of days the vote matched the session's move, with an interval widened for the number of tests."""
    n = len(rows)
    if n < 50:
        return {"days": n, "hit_rate": None, "low": None, "high": None, "verdict": "too few days"}
    p = sum(v * move > 0 for v, move in rows) / n
    z = 2.73 if tests >= 8 else 1.96
    centre, half = (p + z * z / (2 * n)) / (1 + z * z / n), z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    low, high = centre - half, centre + half
    return {"days": n, "hit_rate": p, "low": low, "high": high, "verdict": "helped" if low > 0.5 else "hurt" if high < 0.5 else "not proven"}


def evidence(symbol: str, candles: dict[str, list], macro: dict[str, Any], offset_ms: int = 0, pip: float = 0.0001, max_days: int = 750) -> dict[str, Any]:
    """Replay the bias at 07:00 UTC each past day and compare it with the move to 17:00."""
    stamps = {s: [c["timestamp"] for c in rows] for s, rows in candles.items()}
    times = stamps[symbol]
    index = {t: i for i, t in enumerate(times)}
    opens = [t for t in times if t % DAY_MS == 6 * HOUR_MS and index[t] >= 300 and t + 10 * HOUR_MS in index][-max_days:]
    records: dict[str, list] = {}
    for t in opens:
        # The candle stamped 06:00 closes at 07:00, so nothing later is visible.
        visible = {s: rows[max(0, (end := bisect.bisect_right(stamps[s], t)) - HISTORY):end] for s, rows in candles.items()}
        votes = factors(symbol, visible, macro, datetime.fromtimestamp(t / 1000, timezone.utc).date(), offset_ms, pip)
        move = candles[symbol][index[t + 10 * HOUR_MS]]["close"] - candles[symbol][index[t]]["close"]
        if move:
            for f in votes:
                records.setdefault(f["key"], [])
                if f["vote"]:
                    records[f["key"]].append((f["vote"], move))
            records.setdefault("overall", [])
            if side := decide(votes)["side"]:
                records["overall"].append((side, move))
    return {"symbol": symbol, "days": len(opens), "from": opens[0] if opens else None, "records": {k: _record(v, 8) for k, v in records.items()}}
