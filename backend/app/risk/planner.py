"""How much could I lose in a bad month, and is this size sensible?

Simulates many months of independent trades. It answers "if my win rate is right,
what does luck alone do to my account?". It can't say whether the win rate is right.
"""
from __future__ import annotations

import math
from typing import Any

import numpy as np

MONTHS = 10_000
MIN_JOURNAL = 30
LADDER = (0.25, 0.5, 1.0, 2.0, 3.0, 5.0)


def draw_months(trades: int, win_rate: float, reward: float, cost_r: float, journal: list[float] | None = None, seed: int = 7) -> np.ndarray:
    """One row per simulated month, each value a trade result in R after costs."""
    rng = np.random.default_rng(seed)
    if journal:
        return rng.choice(np.asarray(journal, dtype=float), size=(MONTHS, trades)) - cost_r
    return np.where(rng.random((MONTHS, trades)) < win_rate, reward, -1.0) - cost_r


def month_outcomes(results: np.ndarray, risk_percent: float) -> dict[str, float]:
    """Risk is a share of the CURRENT balance, so losses shrink the next trade."""
    equity = np.cumprod(np.maximum(0, 1 + results * risk_percent / 100), axis=1)
    path = np.hstack([np.ones((len(equity), 1)), equity])
    dips = (1 - path / np.maximum.accumulate(path, axis=1)).max(axis=1)
    final = equity[:, -1] - 1
    return {"risk_percent": risk_percent, "typical": float(np.median(final)), "bad_month": float(np.quantile(final, 0.05)),
            "good_month": float(np.quantile(final, 0.95)), "losing_chance": float((final < 0).mean()), "bad_dip": float(np.quantile(dips, 0.95))}


def longest_streaks(results: np.ndarray) -> np.ndarray:
    run = best = np.zeros(len(results), dtype=int)
    for column in results.T:
        run = np.where(column < 0, run + 1, 0)
        best = np.maximum(best, run)
    return best


def largest_risk(results: np.ndarray, max_month_loss: float) -> float | None:
    """Biggest risk (0.1% steps, 5% cap) whose 1-in-20 bad month stays inside the limit."""
    best = None
    for tenth in range(1, 51):
        if month_outcomes(results, tenth / 10)["bad_month"] < -max_month_loss / 100:
            break
        best = tenth / 10
    return best


def position_size(balance: float, risk_percent: float, stop_pips: float, contract: dict[str, Any]) -> dict[str, Any]:
    """Lots, always rounded DOWN so the stop never costs more than planned."""
    budget = balance * risk_percent / 100
    per_lot = stop_pips * contract["pip_value"]
    steps = math.floor(budget / per_lot / contract["volume_step"] + 1e-9)
    lots = min(round(steps * contract["volume_step"], 8), contract["volume_max"])
    smallest = contract["volume_min"]
    fits = lots >= smallest
    return {"budget": budget, "lots": lots if fits else 0.0, "money_at_risk": lots * per_lot if fits else 0.0, "fits": fits,
            "minimum_lot": smallest, "minimum_lot_risk_percent": smallest * per_lot / balance * 100}


def standard_contract(symbol: str, price: float | None, pip: float) -> dict[str, Any] | None:
    """Typical broker terms for a USD account, used only when MT5 can't be asked."""
    base, _, quote = symbol.partition("/")
    value = (100 if base == "XAU" else 100_000) * pip
    if quote != "USD":
        if base != "USD" or not price:
            return None
        value /= price
    return {"pip_value": value, "volume_min": 0.01, "volume_step": 0.01, "volume_max": 100.0, "currency": "USD", "balance": None, "source": "standard"}


def plan(*, balance: float, risk_percent: float, stop_pips: float, reward: float, win_rate: float, trades: int, cost_pips: float,
         max_month_loss: float, contract: dict[str, Any] | None, journal: list[float]) -> dict[str, Any]:
    use_journal = len(journal) >= MIN_JOURNAL
    cost_r = cost_pips / stop_pips
    results = draw_months(trades, win_rate, reward, cost_r, journal if use_journal else None)
    expected = (sum(journal) / len(journal) if use_journal else win_rate * (reward + 1) - 1) - cost_r
    streaks = longest_streaks(results)
    return {
        "balance": balance, "stop_pips": stop_pips, "trades": trades, "reward": reward, "cost_r": cost_r,
        "size": position_size(balance, risk_percent, stop_pips, contract) if contract else None,
        "contract": contract, "expected_r": expected, "break_even_win_rate": (1 + cost_r) / (1 + reward),
        "source": "journal" if use_journal else "assumed", "journal_count": len(journal), "journal_needed": MIN_JOURNAL,
        "chosen": month_outcomes(results, risk_percent), "ladder": [month_outcomes(results, r) for r in LADDER],
        "streak_typical": int(np.median(streaks)), "streak_bad": int(np.quantile(streaks, 0.95)),
        "max_month_loss": max_month_loss, "largest_risk": largest_risk(results, max_month_loss) if expected > 0 else None,
    }
