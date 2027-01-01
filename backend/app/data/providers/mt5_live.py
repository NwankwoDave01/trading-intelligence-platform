"""Live candles from a MetaTrader 5 terminal running on the same Windows PC.

Read-only by design: this module never calls an order function.
Needs ``pip install MetaTrader5`` and an open, logged-in terminal.
"""
from __future__ import annotations

import threading
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from backend.app.core.config import settings
from backend.app.data.providers.base import BaseMarketDataProvider
from backend.app.data.providers.exceptions import ProviderSymbolNotFoundError, ProviderUnavailableError
from backend.app.data.providers.mt5_csv import TIMEFRAMES


class MT5LiveMarketData(BaseMarketDataProvider):
    zone_atr_multiple = 0.5

    def __init__(self, terminal: Any = None, timeout_ms: int = 15000, clock=time.time):
        self._mt5, self._clock, self._lock = terminal, clock, threading.RLock()
        self._names: Dict[str, str] = {}
        self._offset: Optional[float] = None

    @property
    def name(self) -> str:
        return "MT5 Live"

    @property
    def default_symbol(self) -> str:
        return "EUR/USD"

    @property
    def supported_timeframes(self) -> List[str]:
        return list(TIMEFRAMES)

    @property
    def max_candle_limit(self) -> int:
        return 1000

    @property
    def utc_offset_hours(self) -> float:
        return settings.MT5_UTC_OFFSET_HOURS if self._offset is None else self._offset

    def _terminal(self) -> Any:
        if self._mt5 is None:
            try:
                import MetaTrader5
            except ImportError as exc:
                raise ProviderUnavailableError("The MetaTrader5 package is missing. On Windows run: pip install MetaTrader5", exchange=self.name) from exc
            self._mt5 = MetaTrader5
        if self._mt5.terminal_info() is None and not self._mt5.initialize():
            raise ProviderUnavailableError("Could not reach MetaTrader 5. Open the terminal, log in, and try again.", exchange=self.name)
        return self._mt5

    def _broker_name(self, mt5: Any, symbol: Optional[str]) -> str:
        target = self.validate_symbol(symbol)
        if target not in self._names:
            wanted = target.replace("/", "")
            # Brokers rename symbols (EURUSDm, EURUSD.pro); the shortest match is the standard one.
            matches = [s.name for s in (mt5.symbols_get() or []) if s.name.upper().startswith(wanted)]
            if not matches:
                raise ProviderSymbolNotFoundError(f"Your MT5 broker does not list {target}.", exchange=self.name)
            self._names[target] = min(matches, key=len)
        name = self._names[target]
        mt5.symbol_select(name, True)
        return name

    def _learn_offset(self, tick: Any) -> None:
        """A fresh tick shows broker time minus UTC. Stale ticks (weekends) are ignored."""
        hours = (tick.time - self._clock()) / 3600
        if abs(hours) <= 14 and abs(hours - round(hours)) < 1 / 30:
            self._offset = float(round(hours))

    def get_history(self, symbol: Optional[str] = None, timeframe: str = "1h", count: int = 25_000) -> List[Dict[str, Any]]:
        frame = TIMEFRAMES[self.validate_timeframe(timeframe)]
        with self._lock:
            mt5 = self._terminal()
            name = self._broker_name(mt5, symbol)
            tick = mt5.symbol_info_tick(name)
            if tick is not None:
                self._learn_offset(tick)
            constant = getattr(mt5, f"TIMEFRAME_{frame}")
            rates = None
            # MT5 refuses more bars than the terminal holds, so ask for fewer.
            while rates is None or len(rates) == 0:
                rates = mt5.copy_rates_from_pos(name, constant, 0, count)
                if (rates is None or len(rates) == 0) and count <= 100:
                    raise ProviderUnavailableError(f"MT5 returned no {timeframe} candles for {name}. Open that chart once so it downloads history.", exchange=self.name)
                count //= 2
            shift = int(self.utc_offset_hours * 3600)
        return [{"timestamp": (int(r["time"]) - shift) * 1000, "open": float(r["open"]), "high": float(r["high"]), "low": float(r["low"]),
                 "close": float(r["close"]), "volume": float(r["tick_volume"])} for r in rates]

    def get_candles(self, symbol: Optional[str] = None, timeframe: str = "1h", limit: int = 100) -> List[Dict[str, Any]]:
        limit = self.validate_limit(limit)
        return self.get_history(symbol, timeframe, limit)[-limit:]

    def get_ticker(self, symbol: Optional[str] = None) -> Dict[str, Any]:
        day = self.get_candles(symbol, "15m", 96)
        with self._lock:
            mt5 = self._terminal()
            tick = mt5.symbol_info_tick(self._broker_name(mt5, symbol))
        if tick is None:
            raise ProviderUnavailableError("MT5 has no price for this symbol yet.", exchange=self.name)
        stamp = datetime.fromtimestamp(tick.time - self.utc_offset_hours * 3600, timezone.utc).isoformat()
        return {"exchange": self.name, "symbol": self.validate_symbol(symbol), "timestamp": stamp, "last_price": tick.bid,
                "bid": tick.bid, "ask": tick.ask, "high_24h": max(c["high"] for c in day), "low_24h": min(c["low"] for c in day),
                "volume_24h": sum(c["volume"] for c in day), "price_change_percentage": (tick.bid / day[0]["open"] - 1) * 100}

    def get_contract(self, symbol: Optional[str], pip: float) -> Dict[str, Any]:
        """Your broker's real lot rules, plus the account balance. Read-only."""
        with self._lock:
            mt5 = self._terminal()
            info, account = mt5.symbol_info(self._broker_name(mt5, symbol)), mt5.account_info()
        if info is None or account is None or info.trade_tick_size <= 0 or info.trade_tick_value <= 0 or info.volume_step <= 0:
            raise ProviderUnavailableError("MT5 did not return lot details for this symbol.", exchange=self.name)
        return {"pip_value": info.trade_tick_value / info.trade_tick_size * pip, "volume_min": info.volume_min, "volume_step": info.volume_step,
                "volume_max": info.volume_max, "currency": account.currency, "balance": account.balance, "source": "mt5"}
