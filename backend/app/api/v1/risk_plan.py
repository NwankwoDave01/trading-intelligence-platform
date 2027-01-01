"""Bad-month planner endpoint."""
from typing import Optional

from fastapi import APIRouter, Depends, Query

from backend.app.data.providers.base import BaseMarketDataProvider
from backend.app.data.providers.factory import get_active_provider
from backend.app.journal import service as journal
from backend.app.research.confluence_test import pip_size
from backend.app.risk import planner

router = APIRouter(tags=["Risk"])


@router.get("/risk/plan", summary="Lot size and what a bad month could cost")
def risk_plan(symbol: Optional[str] = None, balance: Optional[float] = Query(default=None, gt=0, le=1e9, allow_inf_nan=False),
              risk_percent: float = Query(default=1, ge=0.05, le=20), stop_pips: float = Query(default=10, ge=1, le=500),
              reward: float = Query(default=3, ge=0.5, le=20), win_rate: float = Query(default=0.3, ge=0.01, le=0.95),
              trades: int = Query(default=20, ge=1, le=300), cost_pips: float = Query(default=1, ge=0, le=50),
              max_month_loss: float = Query(default=6, ge=1, le=50), provider: BaseMarketDataProvider = Depends(get_active_provider)):
    target = provider.validate_symbol(symbol)
    contract, note = None, None
    try:
        if hasattr(provider, "get_contract"):
            contract = provider.get_contract(target, pip_size(target))
    except Exception as exc:  # planning must still work while MT5 is closed
        note = str(exc)
    if contract is None:
        try:
            price = provider.get_ticker(target)["last_price"]
        except Exception:
            price = None
        contract = planner.standard_contract(target, price, pip_size(target))
    result = planner.plan(balance=balance or (contract or {}).get("balance") or 1000, risk_percent=risk_percent, stop_pips=stop_pips, reward=reward,
                          win_rate=win_rate, trades=trades, cost_pips=cost_pips, max_month_loss=max_month_loss, contract=contract, journal=journal.results())
    return {"symbol": target, "contract_note": note, **result}
