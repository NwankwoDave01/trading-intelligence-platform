"""Volume at each price inside every candle, built from one-minute candles."""
from __future__ import annotations

import math
from typing import Any

from backend.app.analysis.volume_flow import volume_profile

STEPS = (0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200)
MAX_ROWS = 42  # for the whole window, so every candle fits on one screen


def volume_map(m1: list[dict[str, Any]], candle_ms: int, pip: float, count: int = 12, offset_ms: int = 0) -> dict[str, Any]:
    groups: dict[int, list] = {}
    for c in m1:
        groups.setdefault((c["timestamp"] + offset_ms) // candle_ms, []).append(c)
    keys = sorted(groups)
    if len(keys) > count:
        keys = keys[-count:]
    elif len(keys) > 1:
        keys = keys[1:]  # the oldest candle is probably cut off
    if not keys:
        raise ValueError("No one-minute candles to build from.")
    window = [c for k in keys for c in groups[k]]
    height = (max(c["high"] for c in window) - min(c["low"] for c in window)) / pip
    step = pip * next((s for s in STEPS if height / s <= MAX_ROWS), STEPS[-1])
    out = []
    for k in keys:
        bars, rows = groups[k], {}
        for c in bars:
            first, last = math.floor(c["low"] / step + 1e-6), math.floor(c["high"] / step + 1e-6)
            span = c["high"] - c["low"]
            for row in range(first, last + 1):
                part = 1.0 if first == last else max(0.0, min(c["high"], (row + 1) * step) - max(c["low"], row * step)) / span
                rows[row] = rows.get(row, 0.0) + c["volume"] * part
        rows = {r: v for r, v in rows.items() if v > 0}
        if not rows:
            continue
        busiest = max(rows, key=rows.__getitem__)
        out.append({"timestamp": k * candle_ms - offset_ms, "open": bars[0]["open"], "close": bars[-1]["close"],
                    "high": max(c["high"] for c in bars), "low": min(c["low"] for c in bars), "total": sum(rows.values()),
                    "poc": (busiest + 0.5) * step, "rows": [{"price": (r + 0.5) * step, "volume": rows[r]} for r in sorted(rows, reverse=True)]})
    for i, candle in enumerate(out):
        later = out[i + 1:]
        # A busy price nobody has traded at since often draws attention when price returns.
        candle["untested"] = bool(later) and not any(c["low"] <= candle["poc"] <= c["high"] for c in later)
    return {"step": step, "candles": out, "price": m1[-1]["close"]}
