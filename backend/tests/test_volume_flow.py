import random

import pytest
from fastapi.testclient import TestClient

from backend.app.analysis.signals import generate_signal
from backend.app.analysis.volume_flow import (
    analyze_volume, estimated_delta, order_flow_from_trades, relative_volume, session_vwap, volume_profile,
)
from backend.app.data.providers.exceptions import ProviderSymbolNotFoundError
from backend.app.data.providers.factory import get_active_provider
from backend.app.data.providers.kraken import KrakenMarketData
from backend.app.data.providers.mt5_csv import MT5CsvMarketData, parse_mt5_csv
from backend.app.main import app
from backend.app.research.confluence_test import collect_trades, evaluate, simulate
from backend.tests.test_trading_engines import context

H = 3_600_000
MT5 = "<DATE>\t<TIME>\t<OPEN>\t<HIGH>\t<LOW>\t<CLOSE>\t<TICKVOL>\t<VOL>\t<SPREAD>\n"


def bar(i, o, h, l, c, v=100.0):
    return {"timestamp": i * H, "open": o, "high": h, "low": l, "close": c, "volume": v}


def walk(n, seed=1):
    rng, price, out = random.Random(seed), 1.1, []
    for i in range(n):
        points = [price]
        for _ in range(8):
            points.append(points[-1] + rng.gauss(0, 0.0004))
        out.append(bar(i, price, max(points), min(points), points[-1], rng.uniform(50, 150)))
        price = points[-1]
    return out


def test_vwap_weights_by_volume_and_resets_daily():
    values = session_vwap([bar(0, 10, 10, 10, 10, 1), bar(1, 20, 20, 20, 20, 3), bar(24, 50, 50, 50, 50, 2)])
    assert values == [10, 17.5, 50]


def test_relative_volume_uses_same_hour_and_no_future():
    candles = [bar(i, 1, 2, 1, 1, 1000 if i % 24 == 8 else 10) for i in range(24 * 7)]
    values = relative_volume(candles)
    assert values[8] is None
    assert values[24 * 6 + 8] == 1  # a busy hour that is always busy is not unusual
    candles[-1]["volume"] = 1e9
    assert relative_volume(candles)[:-1] == values[:-1]


def test_estimated_delta_extremes():
    assert estimated_delta([bar(0, 1, 2, 1, 2), bar(1, 2, 2, 1, 1), bar(2, 1, 2, 1, 1.5), bar(3, 1, 1, 1, 1)]) == [100, -100, 0, 0]


def test_profile_conserves_volume_and_finds_poc():
    candles = [bar(0, 1, 11, 1, 5, 100), bar(1, 7.2, 7.4, 7.1, 7.3, 900)]
    p = volume_profile(candles, bins=10)
    assert sum(b["volume"] for b in p["bins"]) == pytest.approx(1000)
    assert p["poc"] == pytest.approx(7.5)
    assert p["value_area_low"] <= p["poc"] <= p["value_area_high"]
    assert volume_profile([bar(0, 1, 2, 1, 1, 0)]) is None


def test_absorption_is_flagged():
    candles = [bar(i, 1, 2, 1, 1.5) for i in range(24 * 6)] + [bar(24 * 6, 1.5, 1.6, 1.4, 1.5, 500)]
    assert "POSSIBLE_ABSORPTION" in analyze_volume(candles)["observations"]


@pytest.mark.parametrize("side,prices,reading", [
    ("buy", (100, 101), "BUYERS_IN_CONTROL"), ("sell", (101, 100), "SELLERS_IN_CONTROL"),
    ("buy", (101, 100), "BUYING_ABSORBED"), ("sell", (100, 101), "SELLING_ABSORBED")])
def test_order_flow_readings(side, prices, reading):
    r = order_flow_from_trades([{"timestamp": i, "price": p, "amount": 2, "side": side} for i, p in enumerate(prices)])
    assert r["reading"] == reading
    assert r["series"][-1]["cvd"] == r["delta"] == (4 if side == "buy" else -4)


def test_order_flow_rejects_unknown_side():
    with pytest.raises(ValueError):
        order_flow_from_trades([{"timestamp": 1, "price": 1, "amount": 1, "side": None}])


def test_mt5_parsing_offset_and_utf16():
    text = MT5 + "2026.01.05\t02:00:00\t1.1\t1.2\t1.0\t1.15\t500\t0\t8\n"
    assert parse_mt5_csv(text.encode())[0]["volume"] == 500
    shifted = parse_mt5_csv(text.encode("utf-16"), 2)[0]["timestamp"]
    assert parse_mt5_csv(text.encode())[0]["timestamp"] - shifted == 2 * H
    with pytest.raises(ValueError, match="Line 2"):
        parse_mt5_csv((MT5 + "bad\trow\n").encode())


def test_mt5_file_matching(tmp_path):
    row = "2026.01.05\t02:00\t1\t2\t1\t{}\t5\t0\t8\n"
    (tmp_path / "EURUSDm_M15_2025_2026.csv").write_text(MT5 + row.format(1.5))
    provider = MT5CsvMarketData(str(tmp_path), utc_offset_hours=0)
    assert provider.get_candles("eur/usd", "15m", 10)[0]["close"] == 1.5
    with pytest.raises(ProviderSymbolNotFoundError):
        provider.get_candles("EUR/USD", "1m", 10)
    assert provider.get_ticker("EUR/USD")["last_price"] == 1.5


@pytest.fixture
def client():
    yield TestClient(app)
    app.dependency_overrides.clear()


def test_endpoints(client, tmp_path):
    class Exchange:
        def fetch_ohlcv(self, *a, **k): return [[c[x] for x in ("timestamp", "open", "high", "low", "close", "volume")] for c in walk(200)]
        def fetch_trades(self, *a, **k): return [{"timestamp": i, "price": 100 + i, "amount": 1, "side": "buy"} for i in range(60)]
    app.dependency_overrides[get_active_provider] = lambda: KrakenMarketData(exchange=Exchange())
    volume = client.get("/api/v1/analysis/volume").json()
    assert volume["delta_type"] == "estimated_from_candles" and volume["candle_count"] == 200
    assert client.get("/api/v1/analysis/order-flow").json()["reading"] == "BUYERS_IN_CONTROL"
    assert client.get("/api/v1/analysis/volume?timeframe=7h").status_code == 400
    app.dependency_overrides[get_active_provider] = lambda: MT5CsvMarketData(str(tmp_path))
    assert client.get("/api/v1/analysis/order-flow").status_code == 400
    assert client.get("/api/v1/analysis/volume").status_code == 404


def test_bearish_macd_reason_matches_direction():
    for args, expected in (((-2, -1, -1), "MACD_CONFIRMS"), ((2, 1, 1), "MACD_CONFLICT")):
        candles, indicators, structure = context("bearish", 90, 100, 85, 40, *args)
        result = generate_signal(symbol="X", timeframe="1h", candles=candles, indicators=indicators, structure=structure, generated_at=1)
        assert expected in result["reason_codes"]


def test_simulation_costs_stop_first_and_gap():
    flat = bar(0, 100, 100, 100, 100)
    assert simulate([flat, bar(1, 100, 103, 100, 102)], 0, 1, 1, 0.1) == (pytest.approx(1.9), 1)
    assert simulate([flat, bar(1, 100, 103, 98, 102)], 0, 1, 1, 0)[0] == -1
    assert simulate([flat, bar(1, 100, 100.5, 99.5, 100), bar(2, 97, 98, 96, 97)], 0, 1, 1, 0)[0] == -3
    assert simulate([flat, bar(1, 100, 100.5, 97, 98)], 0, -1, 1, 0)[0] == 2
    assert simulate([flat, bar(1, 100, 100.5, 99.5, 100)], 0, 1, 1, 0) is None


def test_signals_do_not_see_the_future():
    candles = walk(1200)
    full = collect_trades(candles, "1h", 0)
    cut = collect_trades(candles[:1000], "1h", 0)
    assert cut and full[:len(cut)] == cut


def test_evaluator_finds_planted_edge_and_ignores_noise():
    rng = random.Random(3)
    trades = []
    for _ in range(400):
        good = rng.random() < 0.5
        trades.append({"r": 2 if rng.random() < (0.55 if good else 0.25) else -1,
                       "filters": {"edge": good, "noise": rng.random() < 0.5}})
    rows = {r["filter"]: r["verdict"] for r in evaluate(trades, draws=1000)["filters"]}
    assert rows == {"edge": "WORTH STUDYING", "noise": "NOT PROVEN"}


def test_zone_distance_can_scale_with_volatility():
    candles, indicators, structure = context(close=1.1000, ema20=1.0990, ema50=1.0980)
    indicators["latest"]["atr_14"] = 0.0010
    structure["zones"] = [{"zone_type": "resistance", "lower_bound": 1.1060, "upper_bound": 1.1060}]
    args = dict(symbol="EUR/USD", timeframe="1h", candles=candles, indicators=indicators, structure=structure, generated_at=1)
    assert generate_signal(**args)["signal"] == "WAIT"  # 60 pips away, yet inside 1%
    assert generate_signal(**args, zone_atr_multiple=0.5)["signal"] == "BUY"
