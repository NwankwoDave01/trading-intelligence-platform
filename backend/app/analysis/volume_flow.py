"""Volume and order-flow calculations. Pure functions, no look-ahead.

Two quality levels are kept apart on purpose:
* ``order_flow_from_trades`` uses real trades with a known aggressor side.
* ``estimated_delta`` guesses buying/selling from where a candle closed. On spot
  forex the volume itself is broker tick volume, so this is a proxy of a proxy.
"""
from __future__ import annotations

import math
from collections import defaultdict, deque
from statistics import median
from typing import Any

DAY_MS = 86_400_000


def session_vwap(candles: list[dict[str, Any]]) -> list[float | None]:
    """VWAP of typical price, restarting each UTC day."""
    out: list[float | None] = []
    day, pv, vol = None, 0.0, 0.0
    for c in candles:
        current = int(c["timestamp"]) // DAY_MS
        if current != day:
            day, pv, vol = current, 0.0, 0.0
        pv += (c["high"] + c["low"] + c["close"]) / 3 * c["volume"]
        vol += c["volume"]
        out.append(pv / vol if vol > 0 else None)
    return out


def relative_volume(candles: list[dict[str, Any]], lookback: int = 20, minimum: int = 5) -> list[float | None]:
    """Volume divided by its average at the SAME time of day on earlier days.

    Comparing with the previous N bars would flag every London open as unusual.
    """
    history: dict[int, deque] = defaultdict(lambda: deque(maxlen=lookback))
    out: list[float | None] = []
    for c in candles:
        past = history[int(c["timestamp"]) % DAY_MS]
        mean = sum(past) / len(past) if len(past) >= minimum else 0
        out.append(c["volume"] / mean if mean > 0 else None)
        past.append(c["volume"])
    return out


def estimated_delta(candles: list[dict[str, Any]]) -> list[float]:
    """Close-location estimate: close at the high = +volume, at the low = -volume."""
    out = []
    for c in candles:
        span = c["high"] - c["low"]
        out.append(c["volume"] * ((c["close"] - c["low"]) - (c["high"] - c["close"])) / span if span > 0 else 0.0)
    return out


def volume_profile(candles: list[dict[str, Any]], bins: int = 40, value_area: float = 0.70) -> dict[str, Any] | None:
    """Volume by price. Each candle's volume is spread evenly across its range."""
    if bins < 2 or not 0 < value_area <= 1:
        raise ValueError("bins must be >= 2 and value_area must be in (0, 1].")
    total = sum(c["volume"] for c in candles)
    if not candles or total <= 0:
        return None
    low, high = min(c["low"] for c in candles), max(c["high"] for c in candles)
    if high <= low:
        return None
    width = (high - low) / bins
    histogram = [0.0] * bins
    for c in candles:
        span = c["high"] - c["low"]
        first = min(bins - 1, int((c["low"] - low) / width))
        last = min(bins - 1, int((c["high"] - low) / width))
        if span <= 0 or first == last:
            histogram[first] += c["volume"]
            continue
        for i in range(first, last + 1):
            overlap = min(c["high"], low + (i + 1) * width) - max(c["low"], low + i * width)
            histogram[i] += c["volume"] * max(0.0, overlap) / span
    poc = max(range(bins), key=histogram.__getitem__)
    left = right = poc
    covered = histogram[poc]
    while covered < value_area * total * (1 - 1e-9) and (left > 0 or right < bins - 1):
        below = histogram[left - 1] if left > 0 else -1
        above = histogram[right + 1] if right < bins - 1 else -1
        if above >= below:
            right += 1
            covered += above
        else:
            left -= 1
            covered += below
    return {
        "poc": low + (poc + 0.5) * width,
        "value_area_low": low + left * width,
        "value_area_high": low + (right + 1) * width,
        "bins": [{"price": low + (i + 0.5) * width, "volume": v} for i, v in enumerate(histogram)],
    }


def analyze_volume(candles: list[dict[str, Any]], bins: int = 40) -> dict[str, Any]:
    """Latest-candle volume context, described in words. Not a trade signal."""
    if len(candles) < 2:
        raise ValueError("At least 2 candles are required.")
    vwap, rvol, delta = session_vwap(candles), relative_volume(candles), estimated_delta(candles)
    profile = volume_profile(candles, bins)
    last, notes = candles[-1], []
    ranges = [c["high"] - c["low"] for c in candles[-21:-1]]
    if vwap[-1] is not None:
        notes.append("ABOVE_VWAP" if last["close"] > vwap[-1] else "BELOW_VWAP" if last["close"] < vwap[-1] else "AT_VWAP")
    if profile:
        notes.append("ABOVE_VALUE_AREA" if last["close"] > profile["value_area_high"]
                     else "BELOW_VALUE_AREA" if last["close"] < profile["value_area_low"] else "INSIDE_VALUE_AREA")
    if rvol[-1] is not None:
        notes.append("HIGH_VOLUME" if rvol[-1] >= 1.5 else "LOW_VOLUME" if rvol[-1] <= 0.7 else "NORMAL_VOLUME")
        # Heavy effort with little movement: someone may be absorbing the flow.
        if rvol[-1] >= 1.5 and last["high"] - last["low"] <= 0.7 * median(ranges):
            notes.append("POSSIBLE_ABSORPTION")
    cumulative, series = 0.0, []
    for i, c in enumerate(candles):
        cumulative += delta[i]
        series.append({"timestamp": c["timestamp"], "close": c["close"], "volume": c["volume"], "vwap": vwap[i],
                       "relative_volume": rvol[i], "estimated_delta": delta[i], "estimated_cvd": cumulative})
    return {"candle_count": len(candles), "latest": series[-1], "profile": profile, "observations": notes, "series": series}


def order_flow_from_trades(trades: list[dict[str, Any]], buckets: int = 20) -> dict[str, Any]:
    """True delta and CVD from trades whose ``side`` is the aggressor (taker)."""
    if buckets < 1:
        raise ValueError("buckets must be >= 1.")
    clean = []
    for t in trades:
        price, amount = float(t["price"]), float(t["amount"])
        if t.get("side") in ("buy", "sell") and math.isfinite(price) and math.isfinite(amount) and price > 0 and amount > 0:
            clean.append((int(t["timestamp"]), price, amount, t["side"]))
    if not clean:
        raise ValueError("No usable trades with a known aggressor side.")
    clean.sort(key=lambda t: t[0])
    buy = sum(a for _, _, a, s in clean if s == "buy")
    sell = sum(a for _, _, a, s in clean if s == "sell")
    size, cvd, series = math.ceil(len(clean) / buckets), 0.0, []
    for start in range(0, len(clean), size):
        part = clean[start:start + size]
        delta = sum(a if s == "buy" else -a for _, _, a, s in part)
        cvd += delta
        series.append({"timestamp": part[-1][0], "price": part[-1][1], "delta": delta, "cvd": cvd})
    move = clean[-1][1] - clean[0][1]
    net = buy - sell
    imbalance = net / (buy + sell)
    if abs(imbalance) < 0.1:
        reading = "BALANCED"
    elif move * net > 0:
        reading = "BUYERS_IN_CONTROL" if net > 0 else "SELLERS_IN_CONTROL"
    else:
        reading = "BUYING_ABSORBED" if net > 0 else "SELLING_ABSORBED"
    return {"trade_count": len(clean), "from_timestamp": clean[0][0], "to_timestamp": clean[-1][0],
            "buy_volume": buy, "sell_volume": sell, "delta": net, "imbalance": imbalance,
            "price_change": move, "reading": reading, "series": series}
