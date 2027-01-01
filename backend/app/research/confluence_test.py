"""Does a confluence earn its place?

Takes the platform's own signals, trades each one with costs, then asks of every
filter: were the trades it KEPT better than the trades it REJECTED, by more than
a random filter of the same size would manage?

    python -m backend.app.research.confluence_test --symbol EUR/USD --timeframe 1h --cost-pips 1.2

The last 30% of the data is sealed. Add --holdout once, when you have finished
choosing. Every extra look makes it less trustworthy.
"""
from __future__ import annotations

import argparse
import random
from typing import Any, Callable

from backend.app.analysis.indicators import atr, ema
from backend.app.analysis.market_structure import calculate_market_structure
from backend.app.analysis.market_structure.service import timeframe_to_milliseconds
from backend.app.analysis.service import _extract_ohlcv, calculate_indicators
from backend.app.analysis.signals import generate_signal
from backend.app.analysis.volume_flow import estimated_delta, relative_volume, session_vwap, volume_profile
from backend.app.data.providers.mt5_csv import MT5CsvMarketData

WINDOW = 200
MIN_TRADES = 30


def simulate(candles, index: int, direction: int, stop_distance: float, cost: float, reward: float = 2.0, max_bars: int = 100):
    """Enter next open. Returns (result in R, exit index), or None if unresolved.

    If one candle touches both stop and target, the stop is assumed first.
    """
    if index + 1 >= len(candles) or stop_distance <= 0:
        return None
    entry = candles[index + 1]["open"]
    stop, target = entry - direction * stop_distance, entry + direction * reward * stop_distance
    for i in range(index + 1, min(len(candles), index + 1 + max_bars)):
        c = candles[i]
        exit_price = None
        if i > index + 1 and (c["open"] - stop) * direction <= 0:
            exit_price = c["open"]  # gapped through the stop
        elif (c["low"] <= stop) if direction > 0 else (c["high"] >= stop):
            exit_price = stop
        elif (c["high"] >= target) if direction > 0 else (c["low"] <= target):
            exit_price = target
        elif i == index + max_bars:
            exit_price = c["close"]
        if exit_price is not None:
            return ((exit_price - entry) * direction - cost) / stop_distance, i
    return None


def collect_trades(candles, timeframe: str, cost: float, signal_fn: Callable | None = None) -> list[dict[str, Any]]:
    """Non-overlapping trades, each tagged with what every filter said at signal time."""
    highs, lows, closes = ([c[k] for c in candles] for k in ("high", "low", "close"))
    atrs, slow = atr(highs, lows, closes, 14), ema(closes, 200)
    vwap, rvol, delta = session_vwap(candles), relative_volume(candles), estimated_delta(candles)
    duration = timeframe_to_milliseconds(timeframe)

    def platform_signal(i: int) -> int:
        window = candles[i - WINDOW + 1:i + 1]
        result = generate_signal(symbol="", timeframe=timeframe, candles=window, indicators=calculate_indicators(window),
                                 structure=calculate_market_structure(window, timeframe=timeframe),
                                 generated_at=window[-1]["timestamp"] + duration, zone_atr_multiple=MT5CsvMarketData.zone_atr_multiple)
        return {"BUY": 1, "SELL": -1}.get(result["signal"], 0)

    signal_fn = signal_fn or platform_signal
    trades, i = [], WINDOW
    while i < len(candles) - 1:
        direction = signal_fn(i)
        outcome = simulate(candles, i, direction, 1.5 * float(atrs[i]), cost) if direction else None
        if outcome is None:
            i += 1
            continue
        close, profile = closes[i], volume_profile(candles[i - WINDOW + 1:i + 1])
        edge = profile and (profile["value_area_high"] if direction > 0 else profile["value_area_low"])
        hour = (candles[i]["timestamp"] + duration) % 86_400_000 // 3_600_000
        trades.append({"index": i, "timestamp": candles[i]["timestamp"], "direction": direction, "r": outcome[0], "filters": {
            "vwap_side": vwap[i] is not None and (close - vwap[i]) * direction > 0,
            "high_rvol": rvol[i] is not None and rvol[i] >= 1.2,
            "delta_agrees": sum(delta[i - 2:i + 1]) * direction > 0,
            "outside_value_area": bool(edge) and (close - edge) * direction > 0,
            "london_ny_hours": 7 <= hour < 17,
            "ema200_trend": (close - float(slow[i])) * direction > 0,
        }})
        i = outcome[1] + 1
    return trades


def _mean(values):
    return sum(values) / len(values) if values else None


def evaluate(trades: list[dict[str, Any]], draws: int = 5000, seed: int = 7) -> dict[str, Any]:
    """Average R, bootstrap range, and a one-sided permutation p-value per filter."""
    rng = random.Random(seed)
    results = [t["r"] for t in trades]
    boot = sorted(_mean(rng.choices(results, k=len(results))) for _ in range(draws)) if results else []
    names = list(trades[0]["filters"]) if trades else []
    threshold = 0.05 / len(names) if names else None
    rows = []
    for name in names:
        kept = [t["r"] for t in trades if t["filters"][name]]
        rejected = [t["r"] for t in trades if not t["filters"][name]]
        p = None
        if min(len(kept), len(rejected)) >= MIN_TRADES:
            observed = _mean(kept)
            p = (1 + sum(_mean(rng.sample(results, len(kept))) >= observed - 1e-12 for _ in range(draws))) / (draws + 1)
        verdict = "TOO FEW TRADES" if p is None else "WORTH STUDYING" if p < threshold and _mean(kept) > 0 else "NOT PROVEN"
        rows.append({"filter": name, "kept": len(kept), "kept_r": _mean(kept), "rejected": len(rejected),
                     "rejected_r": _mean(rejected), "p": p, "verdict": verdict})
    return {"trades": len(results), "win_rate": _mean([r > 0 for r in results]), "average_r": _mean(results),
            "range_95": (boot[int(.025 * draws)], boot[int(.975 * draws)]) if boot else None,
            "threshold": threshold, "filters": rows}


def report(result: dict[str, Any], label: str) -> str:
    if not result["trades"]:
        return f"{label}: no completed trades."
    f = lambda v: "   -  " if v is None else f"{v:+.3f}"
    low, high = result["range_95"]
    lines = [f"{label}: {result['trades']} trades, {result['win_rate']:.0%} winners, average {result['average_r']:+.3f}R "
             f"after costs (95% range {low:+.3f}R to {high:+.3f}R)", "",
             f"{'confluence':<20}{'kept':>6}{'avg R':>9}{'rejected':>10}{'avg R':>9}{'p':>8}  verdict"]
    for r in result["filters"]:
        p = "-" if r["p"] is None else f"{r['p']:.3f}"
        lines.append(f"{r['filter']:<20}{r['kept']:>6}{f(r['kept_r']):>9}{r['rejected']:>10}{f(r['rejected_r']):>9}{p:>8}  {r['verdict']}")
    lines += ["", f"{len(result['filters'])} filters were tried, so p must be below {result['threshold']:.4f}, not 0.05."]
    return "\n".join(lines)


def pip_size(symbol: str) -> float:
    return 0.1 if symbol.startswith("XAU") else 0.01 if symbol.endswith("JPY") else 0.0001


def main() -> None:
    parser = argparse.ArgumentParser(description="Test whether each confluence improves the platform's signals.")
    parser.add_argument("--symbol", default="EUR/USD")
    parser.add_argument("--timeframe", default="1h")
    parser.add_argument("--cost-pips", type=float, required=True, help="Spread + commission + slippage, round trip")
    parser.add_argument("--data-dir")
    parser.add_argument("--holdout", action="store_true", help="Open the sealed last 30%%. Use once.")
    args = parser.parse_args()
    if args.cost_pips < 0:
        parser.error("--cost-pips cannot be negative")
    symbol = args.symbol.upper()
    candles = MT5CsvMarketData(data_dir=args.data_dir).load_all(symbol, args.timeframe)
    _extract_ohlcv(candles)
    split = int(len(candles) * 0.7)
    # The holdout keeps WINDOW earlier candles purely as indicator warm-up.
    part = candles[max(0, split - WINDOW):] if args.holdout else candles[:split]
    label = "HOLDOUT (last 30%)" if args.holdout else "DEVELOPMENT (first 70%)"
    print(report(evaluate(collect_trades(part, args.timeframe, args.cost_pips * pip_size(symbol))), f"{symbol} {args.timeframe} {label}"))


if __name__ == "__main__":
    main()
