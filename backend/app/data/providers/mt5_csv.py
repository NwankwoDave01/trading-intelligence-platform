"""Forex/metals candles from CSV files exported by MetaTrader 5.

In MT5: View > Symbols > Bars > Request > Export Bars. Keep the symbol and
timeframe in the name (EURUSD_H1.csv) and put it in MT5_DATA_DIR.
Volume is the broker's TICK volume (number of price updates), not money traded.
"""
from __future__ import annotations

import csv
import io
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from backend.app.core.config import settings
from backend.app.data.providers.base import BaseMarketDataProvider
from backend.app.data.providers.exceptions import (
    ProviderError, ProviderInvalidParameterError, ProviderSymbolNotFoundError,
)

TIMEFRAMES = {"1m": "M1", "3m": "M3", "5m": "M5", "15m": "M15", "30m": "M30", "1h": "H1", "4h": "H4", "1d": "D1"}


def parse_mt5_csv(raw: bytes, utc_offset_hours: float = 0) -> List[Dict[str, Any]]:
    """Parse an MT5 bar export. Server time is shifted back to UTC."""
    text = raw.decode("utf-16") if raw[:2] in (b"\xff\xfe", b"\xfe\xff") else raw.decode("utf-8-sig")
    header = text.split("\n", 1)[0]
    delimiter = "\t" if "\t" in header else ";" if ";" in header else ","
    candles = []
    for line, row in enumerate(csv.DictReader(io.StringIO(text), delimiter=delimiter), start=2):
        try:
            r = {(k or "").strip().strip("<>").upper(): (v or "").strip() for k, v in row.items() if k}
            stamp = f"{r['DATE']} {r.get('TIME') or '00:00:00'}".replace("-", ".")
            fmt = "%Y.%m.%d %H:%M:%S" if stamp.count(":") == 2 else "%Y.%m.%d %H:%M"
            seconds = datetime.strptime(stamp, fmt).replace(tzinfo=timezone.utc).timestamp() - utc_offset_hours * 3600
            candles.append({"timestamp": int(seconds * 1000), "open": float(r["OPEN"]), "high": float(r["HIGH"]),
                            "low": float(r["LOW"]), "close": float(r["CLOSE"]), "volume": float(r["TICKVOL"])})
        except (KeyError, ValueError, AttributeError) as exc:
            raise ValueError(f"Line {line} is not a valid MT5 bar row: {exc}") from exc
    return candles


class MT5CsvMarketData(BaseMarketDataProvider):
    zone_atr_multiple = 0.5

    def __init__(self, data_dir: Optional[str] = None, timeout_ms: int = 15000, utc_offset_hours: Optional[float] = None):
        self.data_dir = Path(data_dir or settings.MT5_DATA_DIR)
        self.utc_offset_hours = settings.MT5_UTC_OFFSET_HOURS if utc_offset_hours is None else utc_offset_hours

    @property
    def name(self) -> str:
        return "MT5"

    @property
    def default_symbol(self) -> str:
        return "EUR/USD"

    @property
    def supported_timeframes(self) -> List[str]:
        return list(TIMEFRAMES)

    @property
    def max_candle_limit(self) -> int:
        return 1000

    def load_all(self, symbol: Optional[str] = None, timeframe: str = "1h") -> List[Dict[str, Any]]:
        """Every candle in the newest matching file."""
        target, frame = self.validate_symbol(symbol), self.validate_timeframe(timeframe)
        if not re.fullmatch(r"[A-Z0-9]+/[A-Z0-9]+", target):
            raise ProviderInvalidParameterError(f"Invalid symbol '{target}'.", exchange=self.name)
        # Allows broker suffixes (EURUSDm, EURUSD.pro) and MT5's date-range suffix.
        pattern = re.compile(rf"{target.replace('/', '')}[A-Z.#+-]*_{TIMEFRAMES[frame]}(_.*)?\.csv", re.IGNORECASE)
        files = [p for p in self.data_dir.glob("*") if pattern.fullmatch(p.name)] if self.data_dir.is_dir() else []
        if not files:
            raise ProviderSymbolNotFoundError(
                f"No MT5 export found for {target} {frame}. Expected a file like "
                f"{target.replace('/', '')}_{TIMEFRAMES[frame]}.csv in the MT5 data folder.", exchange=self.name)
        try:
            return parse_mt5_csv(max(files, key=lambda p: p.stat().st_mtime).read_bytes(), self.utc_offset_hours)
        except (OSError, ValueError) as exc:
            raise ProviderError(f"Could not read the MT5 export: {exc}", exchange=self.name) from exc

    def get_history(self, symbol: Optional[str] = None, timeframe: str = "1h", count: int = 25_000) -> List[Dict[str, Any]]:
        return self.load_all(symbol, timeframe)[-count:]

    def get_candles(self, symbol: Optional[str] = None, timeframe: str = "1h", limit: int = 100) -> List[Dict[str, Any]]:
        return self.load_all(symbol, timeframe)[-self.validate_limit(limit):]

    def get_ticker(self, symbol: Optional[str] = None) -> Dict[str, Any]:
        """Last exported close. Bid/ask are unknown because a file is not a live feed."""
        target = self.validate_symbol(symbol)
        for frame in TIMEFRAMES:
            try:
                candles = self.load_all(target, frame)
            except ProviderSymbolNotFoundError:
                continue
            if not candles:
                continue
            last = candles[-1]
            day = [c for c in candles if c["timestamp"] > last["timestamp"] - 86_400_000]
            return {"exchange": self.name, "symbol": target,
                    "timestamp": datetime.fromtimestamp(last["timestamp"] / 1000, timezone.utc).isoformat(),
                    "last_price": last["close"], "bid": None, "ask": None,
                    "high_24h": max(c["high"] for c in day), "low_24h": min(c["low"] for c in day),
                    "volume_24h": sum(c["volume"] for c in day),
                    "price_change_percentage": (last["close"] / day[0]["open"] - 1) * 100}
        raise ProviderSymbolNotFoundError(f"No MT5 export found for {target}.", exchange=self.name)
