"""Save the checklist at entry time, add the result later, learn what works for you."""
from __future__ import annotations

import json
import os
import sqlite3
import time
from contextlib import closing
from pathlib import Path
from typing import Any


def _connect() -> sqlite3.Connection:
    path = Path(os.getenv("JOURNAL_DB", "var/journal.sqlite3"))
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path)
    db.row_factory = sqlite3.Row
    db.execute("CREATE TABLE IF NOT EXISTS setups (id INTEGER PRIMARY KEY, created_at INTEGER NOT NULL, symbol TEXT NOT NULL, "
               "side TEXT NOT NULL, price REAL NOT NULL, stop_pips REAL NOT NULL, items TEXT NOT NULL, note TEXT NOT NULL, result_r REAL)")
    return db


def _row(r: sqlite3.Row) -> dict[str, Any]:
    return {**dict(r), "items": json.loads(r["items"])}


def add(symbol: str, side: str, price: float, stop_pips: float, items: dict[str, str], note: str) -> dict[str, Any]:
    with closing(_connect()) as db, db:
        key = db.execute("INSERT INTO setups (created_at, symbol, side, price, stop_pips, items, note) VALUES (?,?,?,?,?,?,?)",
                         (time.time_ns() // 1_000_000, symbol, side, price, stop_pips, json.dumps(items), note)).lastrowid
        return _row(db.execute("SELECT * FROM setups WHERE id=?", (key,)).fetchone())


def set_result(setup_id: int, result_r: float) -> dict[str, Any] | None:
    with closing(_connect()) as db, db:
        db.execute("UPDATE setups SET result_r=? WHERE id=?", (result_r, setup_id))
        row = db.execute("SELECT * FROM setups WHERE id=?", (setup_id,)).fetchone()
        return _row(row) if row else None


def summary() -> dict[str, Any]:
    with closing(_connect()) as db:
        setups = [_row(r) for r in db.execute("SELECT * FROM setups ORDER BY id DESC")]
    done = [s for s in setups if s["result_r"] is not None]
    mean = lambda rows: sum(r["result_r"] for r in rows) / len(rows) if rows else None
    stats = []
    for key in dict.fromkeys(k for s in done for k in s["items"]):
        yes = [s for s in done if s["items"].get(key) == "supports"]
        no = [s for s in done if s["items"].get(key) != "supports"]
        stats.append({"key": key, "with_count": len(yes), "with_r": mean(yes), "without_count": len(no), "without_r": mean(no),
                      "enough": min(len(yes), len(no)) >= 30})
    return {"setups": setups[:50], "completed": len(done), "average_r": mean(done),
            "win_rate": sum(s["result_r"] > 0 for s in done) / len(done) if done else None, "by_confluence": stats}


def results() -> list[float]:
    """Every finished trade in R, oldest first."""
    with closing(_connect()) as db:
        return [r["result_r"] for r in db.execute("SELECT result_r FROM setups WHERE result_r IS NOT NULL ORDER BY id")]
