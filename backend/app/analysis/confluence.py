"""Multi-timeframe confluence: what is true now, and a plan for what may come next.

"Reactive" is the checklist. "Predictive" is the if/then plan plus base rates:
how often price travelled this far from this time of day in past data. Nothing
here forecasts direction, and the checklist count is not a win probability.
"""
from __future__ import annotations

from typing import Any

import numpy as np

from backend.app.analysis.indicators import atr
from backend.app.analysis.market_structure import calculate_market_structure
from backend.app.analysis.volume_flow import estimated_delta, relative_volume, session_vwap, volume_profile

DAY_MS, M15 = 86_400_000, 900_000
HORIZON = 16  # four hours of 15M candles
MIN_DAYS = 30


def reach_rates(history: list[dict[str, Any]], bar_ms: int = M15, horizon: int = HORIZON) -> dict[str, Any] | None:
    """Past forward moves, in ATRs, from the same time of day as the last candle."""
    if len(history) < 40:
        return None
    ts = np.array([c["timestamp"] for c in history], dtype=np.int64)
    high, low, close = (np.array([c[k] for c in history], dtype=float) for k in ("high", "low", "close"))
    ranges = atr(high, low, close, 14)
    last = len(history) - 1
    start = np.arange(14, last - horizon + 1)
    # Same clock time, and no weekend or data gap inside the window.
    start = start[(ts[start] % DAY_MS == ts[last] % DAY_MS) & (ts[start + horizon] - ts[start] == horizon * bar_ms)]
    start = start[np.isfinite(ranges[start]) & (ranges[start] > 0)]
    if len(start) < MIN_DAYS or not np.isfinite(ranges[last]) or ranges[last] <= 0:
        return None
    path = start[:, None] + np.arange(1, horizon + 1)
    scale = ranges[start][:, None]
    return {"days": len(start), "atr": float(ranges[last]),
            "up": (high[path] - close[start][:, None]) / scale, "down": (close[start][:, None] - low[path]) / scale}


def chance_of_reaching(rates: dict[str, Any] | None, distance: float) -> float | None:
    """Share of past days that moved at least ``distance`` (signed) within the horizon."""
    if rates is None:
        return None
    moves = rates["up"] if distance >= 0 else rates["down"]
    return float((moves.max(axis=1) >= abs(distance) / rates["atr"]).mean())


def target_before_stop(rates: dict[str, Any] | None, direction: int, stop: float, reward: float) -> float | None:
    """Base rate for a blind entry: target hit before stop inside the horizon."""
    if rates is None:
        return None
    gain, loss = (rates["up"], rates["down"]) if direction > 0 else (rates["down"], rates["up"])
    never = gain.shape[1]
    hit, out = gain >= stop * reward / rates["atr"], loss >= stop / rates["atr"]
    first_hit = np.where(hit.any(axis=1), hit.argmax(axis=1), never)
    first_out = np.where(out.any(axis=1), out.argmax(axis=1), never)
    return float((first_hit < first_out).mean())  # same candle counts as a stop


def session_name(timestamp: int) -> str:
    hour = timestamp % DAY_MS // 3_600_000
    return ("London / New York overlap" if 12 <= hour < 16 else "London" if 7 <= hour < 12
            else "New York" if 16 <= hour < 21 else "Asia" if hour < 7 or hour >= 23 else "Quiet hours")


def double_levels(swings: list[dict[str, Any]], candles: list[dict[str, Any]], tolerance: float) -> list[tuple[str, float]]:
    """Two nearby swing highs (or lows) that no later candle has closed beyond."""
    found = []
    for kind, sign, label in (("high", 1, "Double high"), ("low", -1, "Double low")):
        points = [s for s in swings if s["swing_type"] == kind][-8:]
        for older, newer in reversed(list(zip(points, points[1:]))):
            level = max(older["price"], newer["price"]) if sign > 0 else min(older["price"], newer["price"])
            broken = any((c["close"] - level) * sign > 0 for c in candles if c["timestamp"] > older["timestamp"])
            if abs(older["price"] - newer["price"]) <= tolerance and not broken:
                found.append((label, level))
                break
    return found


def build_levels(m15, swings, day_offset_ms: int, tolerance: float, vwap, profile) -> list[tuple[str, float]]:
    days: dict[int, list] = {}
    for c in m15:
        days.setdefault((c["timestamp"] + day_offset_ms) // DAY_MS, []).append(c)
    today = max(days)
    levels: list[tuple[str, float]] = []
    previous = [d for d in sorted(days) if d < today and len(days[d]) >= 24]  # skip stub Sundays
    if previous:
        bars = days[previous[-1]]
        levels += [("Previous day high", max(c["high"] for c in bars)), ("Previous day low", min(c["low"] for c in bars))]
    utc_day = m15[-1]["timestamp"] // DAY_MS
    asia = [c for c in m15 if c["timestamp"] // DAY_MS == utc_day and c["timestamp"] % DAY_MS < 7 * 3_600_000]
    if asia and m15[-1]["timestamp"] % DAY_MS >= 7 * 3_600_000:
        levels += [("Asian high", max(c["high"] for c in asia)), ("Asian low", min(c["low"] for c in asia))]
    for kind in ("high", "low"):
        points = [s for s in swings if s["swing_type"] == kind]
        if points:
            levels.append((f"Last 15M swing {kind}", points[-1]["price"]))
    levels += double_levels(swings, m15, tolerance)
    if vwap is not None:
        levels.append(("Day VWAP", vwap))
    if profile:
        levels += [("Busiest price (POC)", profile["poc"]), ("Value area high", profile["value_area_high"]),
                   ("Value area low", profile["value_area_low"])]
    return levels


def _item(key, title, status, detail):
    return {"key": key, "title": title, "status": status, "detail": detail}


def build_confluence(*, h1, m15, m3, history, price: float, pip: float, stop_pips: float, reward: float = 3.0,
                     spread_pips: float | None = None, day_offset_ms: int = 0) -> dict[str, Any]:
    """All candle lists must contain closed candles only."""
    if len(h1) < 50 or len(m15) < 50:
        raise ValueError("Need at least 50 closed 1H and 15M candles.")
    big, mid = calculate_market_structure(h1, "1h"), calculate_market_structure(m15, "15m")
    small = calculate_market_structure(m3, "3m") if m3 and len(m3) >= 50 else None
    atr15 = float(atr([c["high"] for c in m15], [c["low"] for c in m15], [c["close"] for c in m15], 14)[-1])
    vwap, rvol, delta = session_vwap(m15)[-1], relative_volume(history), estimated_delta(m15)
    rvol_at = {c["timestamp"]: v for c, v in zip(history, rvol)}
    profile, rates = volume_profile(m15), reach_rates(history)
    as_of = m15[-1]["timestamp"] + M15
    levels = build_levels(m15, mid["confirmed_swings"], day_offset_ms, 0.25 * atr15, vwap, profile)

    swing = {k: next((s["price"] for s in reversed(mid["confirmed_swings"]) if s["swing_type"] == k), None) for k in ("high", "low")}
    top, bottom = swing["high"], swing["low"]
    position = (price - bottom) / (top - bottom) if top and bottom and top > bottom else None
    last_break = mid["break_events"][-1] if mid["break_events"] else None
    break_age = (as_of - last_break["available_at"]) // M15 if last_break else None
    fresh = last_break is not None and break_age <= 24
    session = session_name(as_of)
    stop = stop_pips * pip

    def checklist(direction: int) -> dict[str, Any]:
        side, want = ("buy", "bullish") if direction > 0 else ("sell", "bearish")
        items = []

        def structural(key, title, state, frame):
            status = "neutral" if state not in ("bullish", "bearish") else "supports" if state == want else "against"
            items.append(_item(key, title, status, f"{frame} structure is {state}."))

        structural("direction", "1H bias", big["trend"]["classification"], "1H")
        if fresh:
            status = "supports" if last_break["direction"] == want else "against"
            items.append(_item("break", "15M break", status,
                               f"{last_break['direction'].capitalize()} {last_break['event_type']} at {last_break['broken_level']:.5f}, {break_age} candles ago."))
            strength = rvol_at.get(last_break["confirmation_candle_timestamp"])
            if strength is None:
                items.append(_item("volume", "Volume on the break", "neutral", "Not enough past days to compare."))
            else:
                matches = last_break["direction"] == want
                items.append(_item("volume", "Volume on the break", "supports" if matches and strength >= 1.2 else "against" if matches and strength < 0.8 else "neutral",
                                   f"{strength:.1f}x normal for that time of day" + ("." if matches else ", but the break went the other way.")))
        else:
            items.append(_item("break", "15M break", "neutral", "No confirmed 15M break in the last 6 hours."))
            items.append(_item("volume", "Volume on the break", "neutral", "No recent break to measure."))
        if small:
            structural("trigger", "3M trigger", small["trend"]["classification"], "3M")
        else:
            items.append(_item("trigger", "3M trigger", "neutral", "No 3M data available."))
        if position is None:
            items.append(_item("location", "Pullback location", "neutral", "No clear 15M range yet."))
        elif not 0 <= position <= 1:
            items.append(_item("location", "Pullback location", "neutral", f"Price is {'above' if position > 1 else 'below'} the last 15M range."))
        else:
            good = position < 0.5 if direction > 0 else position > 0.5
            items.append(_item("location", "Pullback location", "supports" if good else "against",
                               f"Price is {position:.0%} up the last 15M range. {'Lower' if direction > 0 else 'Upper'} half is better for a {side}."))
        active = session in ("London", "New York", "London / New York overlap")
        items.append(_item("session", "Session", "supports" if active else "against", f"{session}."))
        # Only bigger levels count as walls. The last 15M swing is the trigger of the
        # strategy itself, so counting it would fail almost every setup.
        walls = [(name, (value - price) * direction) for name, value in levels if name.startswith(("Previous day", "Asian", "Double"))]
        ahead = sorted((w for w in walls if w[1] > 0.1 * atr15), key=lambda w: w[1])
        if not ahead:
            items.append(_item("room", f"Room to 1:{reward:g}", "supports", "No marked level in the way."))
        else:
            name, distance = ahead[0]
            clear = distance >= reward * stop
            items.append(_item("room", f"Room to 1:{reward:g}", "supports" if clear else "against",
                               f"{name} is {distance / pip:.0f} pips away; you need {reward * stop_pips:.0f}."))
        return {"side": side, "supports": sum(i["status"] == "supports" for i in items),
                "against": sum(i["status"] == "against" for i in items), "total": len(items), "items": items,
                "base_rate": target_before_stop(rates, direction, stop, reward)}

    def scenario(direction: int) -> dict[str, Any] | None:
        trigger, invalid = (top, bottom) if direction > 0 else (bottom, top)
        if position is None:
            return None
        beyond = sorted({round(v, 6): n for n, v in levels if (v - trigger) * direction > 0.1 * atr15}.items(), key=lambda p: p[0] * direction)
        trend, want = big["trend"]["classification"], "bullish" if direction > 0 else "bearish"
        already = (price - trigger) * direction > 0
        return {"side": "buy" if direction > 0 else "sell", "trigger": trigger, "already_beyond": already,
                "pullback_to": (top + bottom) / 2, "invalid": invalid,
                "next_level": {"name": beyond[0][1], "price": beyond[0][0]} if beyond else None,
                "chance_of_trigger": None if already else chance_of_reaching(rates, trigger - price),
                "with_bias": None if trend not in ("bullish", "bearish") else trend == want}

    cost_r = spread_pips / stop_pips if spread_pips is not None else None
    return {
        "as_of": as_of, "price": price, "pip": pip, "spread_pips": spread_pips, "session": session, "atr_pips": atr15 / pip,
        "stop_pips": stop_pips, "reward": reward, "break_even_win_rate": (1 + (cost_r or 0)) / (1 + reward), "cost_in_r": cost_r,
        "history_days": rates["days"] if rates else 0, "horizon_hours": HORIZON / 4,
        "trends": {"1h": big["trend"]["classification"], "15m": mid["trend"]["classification"],
                   "3m": small["trend"]["classification"] if small else None},
        "latest_volume": {"relative": rvol_at.get(m15[-1]["timestamp"]), "estimated_delta": sum(delta[-3:])},
        "buy": checklist(1), "sell": checklist(-1),
        "scenarios": [s for s in (scenario(1), scenario(-1)) if s],
        "levels": [{"name": n, "price": v, "pips": (v - price) / pip, "near": abs(v - price) <= 0.5 * atr15,
                    "chance": chance_of_reaching(rates, v - price)} for n, v in sorted(levels, key=lambda x: -x[1])],
    }
