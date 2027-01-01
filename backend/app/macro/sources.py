"""Free, keyless macro data with a disk cache.

Each source is asked rarely and failures are remembered for a while, because the
calendar feed blocks repeat requests. Old data is still returned, with its age.
"""
from __future__ import annotations

import csv
import io
import json
import os
import threading
import time
import urllib.parse
import urllib.request
from datetime import datetime
from pathlib import Path
from typing import Any, Callable

HOUR = 3600
RETRY_AFTER = 10 * 60
_lock = threading.Lock()
_failed: dict[str, tuple[float, str]] = {}

CALENDAR_URL = "https://nfs.faireconomy.media/ff_calendar_thisweek.json"
US2Y_URL = "https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS2&cosd=2021-01-01"
EU2Y_URL = "https://data-api.ecb.europa.eu/service/data/YC/B.U2.EUR.4F.G_N_A.SV_C_YM.SR_2Y?format=csvdata&detail=dataonly&startPeriod=2021-01-01"
COT_CODES = {"099741": "EUR", "096742": "GBP", "097741": "JPY", "092741": "CHF", "090741": "CAD", "232741": "AUD", "112741": "NZD"}
COT_URL = "https://publicreporting.cftc.gov/resource/gpe5-46if.json?" + urllib.parse.urlencode({
    "$select": "report_date_as_yyyy_mm_dd,cftc_contract_market_code,open_interest_all,lev_money_positions_long,lev_money_positions_short",
    "$where": "cftc_contract_market_code in(" + ",".join(f"'{c}'" for c in COT_CODES) + ") and report_date_as_yyyy_mm_dd >= '2021-01-01'",
    "$order": "report_date_as_yyyy_mm_dd", "$limit": "5000"})


def parse_calendar(text: str) -> list[dict[str, Any]]:
    return sorted(({"time": int(datetime.fromisoformat(e["date"]).timestamp() * 1000), "currency": e["country"], "title": e["title"],
                    "impact": e["impact"], "forecast": e.get("forecast") or "", "previous": e.get("previous") or ""} for e in json.loads(text)),
                  key=lambda e: e["time"])


def parse_series(date_column: str | None, value_column: str) -> Callable[[str], list]:
    def parse(text: str) -> list[list]:
        rows = []
        for row in csv.DictReader(io.StringIO(text)):
            day = row.get(date_column) if date_column else next(iter(row.values()))
            try:
                rows.append([day, float(row[value_column])])
            except ValueError:
                continue  # holidays are blank or "."
        if not rows:
            raise ValueError("no usable rows")
        return sorted(rows)
    return parse


def parse_cot(text: str) -> dict[str, list]:
    """Leveraged funds' net position as a share of open interest, per currency."""
    out: dict[str, list] = {}
    for r in json.loads(text):
        interest = float(r["open_interest_all"])
        if interest > 0:
            net = (float(r["lev_money_positions_long"]) - float(r["lev_money_positions_short"])) / interest
            out.setdefault(COT_CODES[r["cftc_contract_market_code"]], []).append([r["report_date_as_yyyy_mm_dd"][:10], net])
    if not out:
        raise ValueError("no usable rows")
    return {k: sorted(v) for k, v in out.items()}


SOURCES: dict[str, tuple[str, Callable, float]] = {
    "calendar": (CALENDAR_URL, parse_calendar, 4 * HOUR),
    "us2y": (US2Y_URL, parse_series(None, "DGS2"), 12 * HOUR),
    "eu2y": (EU2Y_URL, parse_series("TIME_PERIOD", "OBS_VALUE"), 12 * HOUR),
    "cot": (COT_URL, parse_cot, 12 * HOUR),
}


def download(url: str) -> str:
    request = urllib.request.Request(url, headers={"User-Agent": "trading-intelligence-platform/1.0 (personal use)"})
    with urllib.request.urlopen(request, timeout=15) as response:
        return response.read().decode("utf-8-sig")


def load(name: str, now: float | None = None) -> dict[str, Any]:
    """{'data', 'age_hours', 'error'}; data is None only if it was never downloaded."""
    now = time.time() if now is None else now
    url, parse, max_age = SOURCES[name]
    path = Path(os.getenv("MACRO_CACHE", "var/macro")) / f"{name}.json"
    with _lock:
        cached = None
        try:
            cached = json.loads(path.read_text("utf-8"))
        except (OSError, ValueError):
            pass
        error = None
        if cached is None or now - cached["at"] > max_age:
            failed_at, message = _failed.get(name, (0.0, ""))
            if now - failed_at < RETRY_AFTER:
                error = message
            else:
                try:
                    cached = {"at": now, "data": parse(download(url))}
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_text(json.dumps(cached), "utf-8")
                    _failed.pop(name, None)
                except Exception as exc:  # any source may be down; the page must still load
                    error = f"{type(exc).__name__}: {exc}"[:200]
                    _failed[name] = (now, error)
    return {"data": cached["data"] if cached else None, "age_hours": (now - cached["at"]) / HOUR if cached else None, "error": error}
