import copy
from types import SimpleNamespace as NS

import pytest
from fastapi.testclient import TestClient

from backend.app.analysis.confluence import build_confluence, chance_of_reaching, double_levels, reach_rates, target_before_stop
from backend.app.data.providers.exceptions import ProviderUnavailableError
from backend.app.data.providers.factory import get_active_provider
from backend.app.data.providers.kraken import KrakenMarketData
from backend.app.data.providers.mt5_live import MT5LiveMarketData
from backend.app.main import app
from backend.tests.test_volume_flow import walk

START = 1_600_041_600  # a UTC midnight


def frames(n=5000, step=900, seed=1):
    return [{**c, "timestamp": (START + i * step) * 1000} for i, c in enumerate(walk(n, seed))]


def build(**changes):
    m15 = frames()
    args = dict(h1=frames(200, 3600, 2), m15=m15[-200:], m3=frames(200, 180, 3), history=m15, price=m15[-1]["close"], pip=0.0001, stop_pips=10)
    return build_confluence(**{**args, **changes})


def test_reach_rates_use_only_same_time_and_completed_windows():
    history = frames(96 * 40)
    rates = reach_rates(history)
    assert rates["days"] == 39
    changed = copy.deepcopy(history)
    changed[-1]["high"] += 1  # today's candle must not leak into the past windows
    assert (reach_rates(changed)["up"] == rates["up"]).all()
    assert reach_rates(history[:96 * 20]) is None
    assert chance_of_reaching(rates, 0) == 1
    assert chance_of_reaching(rates, 0.001) >= chance_of_reaching(rates, 0.002) >= chance_of_reaching(rates, 0.05) == 0


def test_blind_entry_base_rate_is_near_break_even_or_below():
    rates = reach_rates(frames(96 * 400))
    for direction in (1, -1):
        assert 0.1 < target_before_stop(rates, direction, 0.0008, 3) < 0.32


def test_double_level_must_be_close_and_unbroken():
    swings = [{"swing_type": "high", "price": 1.1, "timestamp": 1}, {"swing_type": "high", "price": 1.1001, "timestamp": 3}]
    candles = [{"timestamp": t, "close": 1.09} for t in range(6)]
    assert double_levels(swings, candles, 0.0002) == [("Double high", 1.1001)]
    assert double_levels(swings, candles, 0.00001) == []
    candles[5]["close"] = 1.11
    assert double_levels(swings, candles, 0.0002) == []


def test_build_has_both_sides_and_mirrors_direction():
    r = build()
    for side in ("buy", "sell"):
        assert r[side]["total"] == 7 and r[side]["supports"] + r[side]["against"] <= 7
    flip = {"supports": "against", "against": "supports", "neutral": "neutral"}
    status = lambda side, key: next(i["status"] for i in r[side]["items"] if i["key"] == key)
    for key in ("direction", "break", "trigger", "location"):
        assert status("sell", key) == flip[status("buy", key)]
    assert r["break_even_win_rate"] == 0.25
    assert build(spread_pips=2)["break_even_win_rate"] == pytest.approx(0.3)


def test_missing_3m_is_neutral():
    trigger = next(i for i in build(m3=[])["buy"]["items"] if i["key"] == "trigger")
    assert trigger["status"] == "neutral"


class Terminal:
    TIMEFRAME_M3, TIMEFRAME_M15, TIMEFRAME_H1 = 3, 15, 60

    def __init__(self, now, offset=2, held=5000, connected=True):
        self.now, self.offset, self.held, self.connected = now, offset, held, connected
    def terminal_info(self): return object() if self.connected else None
    def initialize(self): return self.connected
    def symbols_get(self): return [NS(name="EURUSDm.raw"), NS(name="EURUSDm"), NS(name="GBPUSDm")]
    def symbol_select(self, *a): return True
    def symbol_info_tick(self, name):
        assert name == "EURUSDm"
        return NS(time=self.now + self.offset * 3600, bid=1.1, ask=1.1001)
    def copy_rates_from_pos(self, name, minutes, start, count):
        if count > self.held: return None
        last = (self.now // (minutes * 60)) * minutes * 60
        return [{"time": last - (count - 1 - i) * minutes * 60 + self.offset * 3600, "tick_volume": c["volume"],
                 **{k: c[k] for k in ("open", "high", "low", "close")}} for i, c in enumerate(walk(count, minutes))]


def test_live_provider_detects_offset_suffix_and_history_limit():
    now = START + 12345
    provider = MT5LiveMarketData(Terminal(now), clock=lambda: now)
    candles = provider.get_history("EUR/USD", "15m")
    assert provider.utc_offset_hours == 2
    assert candles[-1]["timestamp"] <= now * 1000 < candles[-1]["timestamp"] + 900_000
    assert 1000 < len(candles) <= 5000
    assert provider.get_ticker()["ask"] == 1.1001


def test_live_provider_ignores_stale_tick_and_reports_closed_terminal():
    now = START + 12345
    provider = MT5LiveMarketData(Terminal(now), clock=lambda: now + 30 * 3600)
    provider.get_candles("EUR/USD", "1h", 50)
    assert provider.utc_offset_hours == 0
    with pytest.raises(ProviderUnavailableError, match="Open the terminal"):
        MT5LiveMarketData(Terminal(now, connected=False)).get_candles()


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("JOURNAL_DB", str(tmp_path / "j.sqlite3"))
    yield TestClient(app)
    app.dependency_overrides.clear()


def test_confluence_endpoint(client):
    now = START + 12345
    app.dependency_overrides[get_active_provider] = lambda: MT5LiveMarketData(Terminal(now), clock=lambda: now)
    body = client.get("/api/v1/confluence?stop_pips=8").json()
    assert body["spread_pips"] == pytest.approx(1) and body["history_days"] >= 20
    assert len(body["candles"]["3m"]) == 160
    app.dependency_overrides[get_active_provider] = lambda: KrakenMarketData(exchange=object())
    assert client.get("/api/v1/confluence").status_code == 400


def test_journal_compares_trades_with_and_without_each_confluence(client):
    base = {"symbol": "EUR/USD", "side": "buy", "price": 1.1, "stop_pips": 10}
    for status, result in (("supports", 3), ("supports", -1), ("against", -1)):
        key = client.post("/api/v1/journal", json={**base, "items": {"volume": status}}).json()["id"]
        assert client.post(f"/api/v1/journal/{key}/result", json={"result_r": result}).status_code == 200
    body = client.get("/api/v1/journal").json()
    assert body["completed"] == 3
    assert body["by_confluence"] == [{"key": "volume", "with_count": 2, "with_r": 1, "without_count": 1, "without_r": -1, "enough": False}]
    assert client.post("/api/v1/journal/99/result", json={"result_r": 1}).status_code == 404
