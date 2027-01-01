from types import SimpleNamespace as NS

import numpy as np
import pytest
from fastapi.testclient import TestClient

from backend.app.data.providers.factory import get_active_provider
from backend.app.data.providers.mt5_live import MT5LiveMarketData
from backend.app.journal import service as journal
from backend.app.main import app
from backend.app.risk.planner import draw_months, largest_risk, longest_streaks, month_outcomes, position_size, standard_contract
from backend.tests.test_confluence import START, Terminal

USD = {"pip_value": 10, "volume_min": 0.01, "volume_step": 0.01, "volume_max": 100}


def test_position_size_rounds_down_and_reports_too_small():
    size = position_size(1000, 1, 7, USD)  # $10 over 7 pips is 0.1428 lots
    assert size["lots"] == 0.14 and size["money_at_risk"] == pytest.approx(9.8)
    assert position_size(1000, 1, 10, USD)["lots"] == 0.1  # no float rounding loss
    tiny = position_size(50, 1, 10, USD)
    assert not tiny["fits"] and tiny["lots"] == 0 and tiny["minimum_lot_risk_percent"] == pytest.approx(2)


def test_standard_contract_by_quote_currency():
    assert standard_contract("EUR/USD", None, 0.0001)["pip_value"] == pytest.approx(10)
    assert standard_contract("XAU/USD", None, 0.1)["pip_value"] == pytest.approx(10)
    assert standard_contract("USD/JPY", 150, 0.01)["pip_value"] == pytest.approx(1000 / 150)
    assert standard_contract("EUR/GBP", 0.85, 0.0001) is None


def test_month_maths_by_hand():
    out = month_outcomes(np.array([[3.0, -1.0, -1.0]] * 5), 10)
    assert out["typical"] == pytest.approx(1.3 * 0.9 * 0.9 - 1)
    assert out["bad_dip"] == pytest.approx(0.19)
    assert list(longest_streaks(np.array([[-1, -1, 3, -1], [3, 3, 3, 3]]))) == [2, 0]


def test_simulation_matches_its_inputs_and_limit():
    results = draw_months(20, 0.3, 3, 0.1)
    assert results.mean() == pytest.approx(0.1, abs=0.02)
    best = largest_risk(results, 6)
    assert month_outcomes(results, best)["bad_month"] >= -0.06 > month_outcomes(results, best + 0.1)["bad_month"]


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("JOURNAL_DB", str(tmp_path / "j.sqlite3"))
    now = START + 12345
    terminal = Terminal(now)
    terminal.symbol_info = lambda name: NS(trade_tick_value=1.0, trade_tick_size=0.00001, volume_min=0.01, volume_step=0.01, volume_max=50)
    terminal.account_info = lambda: NS(currency="USD", balance=5000.0)
    app.dependency_overrides[get_active_provider] = lambda: MT5LiveMarketData(terminal, clock=lambda: now)
    yield TestClient(app)
    app.dependency_overrides.clear()


def test_endpoint_uses_broker_account_then_journal(client):
    body = client.get("/api/v1/risk/plan").json()
    assert body["balance"] == 5000 and body["contract"]["pip_value"] == pytest.approx(10) and body["size"]["lots"] == 0.5
    assert body["source"] == "assumed"
    for i in range(30):
        row = journal.add("EUR/USD", "buy", 1.1, 10, {}, "")
        journal.set_result(row["id"], -1)
    body = client.get("/api/v1/risk/plan?balance=1000").json()
    assert body["source"] == "journal" and body["balance"] == 1000
    assert body["expected_r"] == pytest.approx(-1.1) and body["largest_risk"] is None


def test_endpoint_still_plans_when_terminal_is_closed(client):
    app.dependency_overrides[get_active_provider] = lambda: MT5LiveMarketData(Terminal(START, connected=False))
    body = client.get("/api/v1/risk/plan").json()
    assert body["contract"]["source"] == "standard" and "Open the terminal" in body["contract_note"]
