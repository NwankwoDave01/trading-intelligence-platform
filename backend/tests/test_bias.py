import json
from datetime import date, datetime, timezone

import numpy as np
import pytest
from fastapi.testclient import TestClient

from backend.app.analysis import bias
from backend.app.analysis.volume_map import volume_map
from backend.app.data.providers.factory import get_active_provider
from backend.app.data.providers.mt5_csv import MT5CsvMarketData
from backend.app.macro import sources
from backend.app.main import app
from backend.tests.test_volume_flow import walk

H = bias.HOUR_MS
T0 = 1_767_571_200_000  # Monday 2026-01-05 00:00 UTC


def hourly(n, seed=1, drift=0.0, start=T0):
    return [{**c, **{k: c[k] + drift * i for k in ("open", "high", "low", "close")}, "timestamp": start + i * H} for i, c in enumerate(walk(n, seed))]


def vote(key, v, group="today"):
    return {"key": key, "group": group, "vote": v}


@pytest.mark.parametrize("today,background,verdict,conviction", [
    ((1, 1, 1, 0), 1, "buy", "strong"), ((1, 1, 0, 0), 0, "buy", "moderate"), ((-1, -1, -1, 1), 1, "sell", "weak"),
    ((1, 1, -1, 0), 1, "mixed", None), ((1, 1, -1, -1), 1, "mixed", None), ((0, 0, 0, 0), 1, "mixed", None)])
def test_decision_rules(today, background, verdict, conviction):
    result = bias.decide([vote(str(i), v) for i, v in enumerate(today)] + [vote("b", background, "background")])
    assert (result["verdict"], result["conviction"]) == (verdict, conviction)


def test_dropped_factor_loses_its_vote():
    votes = [vote("a", 1), vote("b", 1)]
    assert bias.decide(votes)["verdict"] == "buy" and bias.decide(votes, {"a"})["verdict"] == "mixed"


def test_dollar_strength_excludes_the_pair_itself_and_flips_by_quote():
    candles = {s: hourly(400, i, 0.0004 * bias.usd_sign(s)) for i, s in enumerate(bias.MAJORS)}
    get = lambda s, c: next(f for f in bias.factors(s, c, {}, date(2026, 1, 20)) if f["key"] == "dollar")
    assert get("EUR/USD", candles)["vote"] == -1 and get("USD/JPY", candles)["vote"] == 1
    changed = {**candles, "EUR/USD": hourly(400, 9, 0.002)}
    assert get("EUR/USD", changed) == get("EUR/USD", candles)


def test_macro_votes_respect_release_delay():
    days = [f"2026-01-{d:02d}" for d in range(1, 31)]
    us, eu = [[d, 4.0] for d in days], [[d, 2.0 + 0.01 * i] for i, d in enumerate(days)]
    assert bias.rate_vote("EUR/USD", date(2026, 2, 1), us, eu)[0] == 1
    jump = us[:-1] + [[days[-1], 9.0]]
    assert bias.rate_vote("USD/JPY", date(2026, 1, 31), jump, eu)[0] == 0  # the 30th isn't published yet
    assert bias.rate_vote("USD/JPY", date(2026, 2, 1), jump, eu)[0] == 1
    cot = {"JPY": [["2026-01-01", 0.0], ["2026-01-29", 0.10]]}
    assert bias.cot_vote("USD/JPY", date(2026, 2, 1), cot)[0] == 0
    assert bias.cot_vote("USD/JPY", date(2026, 2, 2), cot)[0] == -1  # funds buying yen pushes USD/JPY down


def test_news_window_and_currency():
    event = {"time": T0, "currency": "USD", "impact": "High", "title": "CPI"}
    assert bias.news_for("EUR/USD", [event], T0 - 30 * 60_000)["blocking"] == event
    assert bias.news_for("EUR/USD", [event], T0 - 31 * 60_000)["blocking"] is None
    assert bias.news_for("EUR/USD", [{**event, "currency": "JPY"}], T0)["blocking"] is None
    assert bias.news_for("EUR/USD", [{**event, "impact": "Low"}], T0)["blocking"] is None


def test_sessions_follow_daylight_saving():
    at = lambda m, h: bias.session_open(datetime(2026, m, 7, h, 30, tzinfo=timezone.utc))
    assert at(1, 7) is None and at(1, 8) == "London" and at(7, 7) == "London"
    assert at(1, 14) == "London and New York" and at(1, 20) == "New York" and at(1, 23) is None
    assert bias.session_open(datetime(2026, 1, 10, 12, tzinfo=timezone.utc)) is None


def test_evidence_sees_no_future_and_noise_is_not_proven(monkeypatch):
    candles = {s: hourly(24 * 130, i) for i, s in enumerate(bias.MAJORS)}
    original, latest = bias.factors, []

    def spy(symbol, visible, macro, day, *rest):
        latest.append((day, max(rows[-1]["timestamp"] for rows in visible.values())))
        return original(symbol, visible, macro, day, *rest)
    monkeypatch.setattr(bias, "factors", spy)
    full = bias.evidence("EUR/USD", candles, {})
    assert full["days"] > 100 and all(r["verdict"] in ("not proven", "too few days") for r in full["records"].values())
    for day, seen in latest:
        assert datetime.fromtimestamp(seen / 1000, timezone.utc) == datetime(day.year, day.month, day.day, 6, tzinfo=timezone.utc)


def test_record_flags_real_edge_and_real_harm():
    assert bias._record([(1, 1.0)] * 70 + [(1, -1.0)] * 30, 8)["verdict"] == "helped"
    assert bias._record([(1, 1.0)] * 30 + [(1, -1.0)] * 70, 8)["verdict"] == "hurt"
    assert bias._record([(1, 1.0)] * 55 + [(1, -1.0)] * 45, 8)["verdict"] == "not proven"


def test_volume_map_keeps_all_volume_and_marks_untested_price():
    bars = [{"timestamp": T0 + i * 60_000, "open": p, "high": p + 0.0004, "low": p, "close": p + 0.0002, "volume": 10.0}
            for i, p in enumerate([1.10] * 60 + [1.11] * 60 + [1.12] * 60)]
    result = volume_map(bars, H, 0.0001, 3)
    assert [round(c["total"]) for c in result["candles"]] == [600, 600, 600][:len(result["candles"])]
    assert result["candles"][0]["untested"] and not result["candles"][-1]["untested"]
    assert 1.11 <= result["candles"][-2]["poc"] <= 1.1104


def test_sources_cache_failures_and_serve_old_data(tmp_path, monkeypatch):
    monkeypatch.setenv("MACRO_CACHE", str(tmp_path))
    sources._failed.clear()
    calls = []
    feed = json.dumps([{"title": "FOMC", "country": "USD", "date": "2026-12-30T14:00:00-05:00", "impact": "High", "forecast": "", "previous": ""}])
    monkeypatch.setattr(sources, "download", lambda url: calls.append(url) or feed)
    first = sources.load("calendar", now=1000)
    assert first["data"][0]["time"] == int(datetime(2026, 12, 30, 19, tzinfo=timezone.utc).timestamp() * 1000)
    sources.load("calendar", now=2000)
    assert len(calls) == 1

    def broken(url):
        calls.append(url)
        raise OSError("429")
    monkeypatch.setattr(sources, "download", broken)
    later = 1000 + 5 * 3600
    assert sources.load("calendar", now=later)["data"] and "429" in sources.load("calendar", now=later + 5)["error"]
    assert len(calls) == 2
    sources._failed.clear()


def test_parsers():
    assert sources.SOURCES["us2y"][1]("observation_date,DGS2\n2026-12-21,4.86\n2026-12-25,\n2026-12-22,4.85\n") == [["2026-12-21", 4.86], ["2026-12-22", 4.85]]
    assert sources.SOURCES["eu2y"][1]("KEY,FREQ,TIME_PERIOD,OBS_VALUE\nYC,B,2026-12-21,2.5\n") == [["2026-12-21", 2.5]]
    row = {"report_date_as_yyyy_mm_dd": "2026-12-28T00:00:00.000", "cftc_contract_market_code": "099741", "open_interest_all": "1000", "lev_money_positions_long": "100", "lev_money_positions_short": "300"}
    assert sources.parse_cot(json.dumps([row])) == {"EUR": [["2026-12-28", -0.2]]}


def test_endpoints_work_without_internet(tmp_path, monkeypatch):
    monkeypatch.setenv("MACRO_CACHE", str(tmp_path / "macro"))
    sources._failed.clear()
    monkeypatch.setattr(sources, "download", lambda url: (_ for _ in ()).throw(OSError("offline")))
    for i, s in enumerate(bias.MAJORS[:5]):
        for frame, n in (("H1", 400), ("M1", 400)):
            rows = [f"{datetime.fromtimestamp(c['timestamp'] / 1000, timezone.utc):%Y.%m.%d\t%H:%M:%S}\t{c['open']:.5f}\t{c['high']:.5f}\t{c['low']:.5f}\t{c['close']:.5f}\t{int(c['volume'])}\t0\t8"
                    for c in ({**c, "timestamp": T0 + j * (H if frame == 'H1' else 60_000)} for j, c in enumerate(walk(n, i)))]
            (tmp_path / f"{s.replace('/', '')}_{frame}.csv").write_text("<DATE>\t<TIME>\t<OPEN>\t<HIGH>\t<LOW>\t<CLOSE>\t<TICKVOL>\t<VOL>\t<SPREAD>\n" + "\n".join(rows) + "\n")
    app.dependency_overrides[get_active_provider] = lambda: MT5CsvMarketData(str(tmp_path), utc_offset_hours=0)
    try:
        client = TestClient(app)
        body = client.get("/api/v1/bias").json()
        assert len(body["pairs"]) == 5 and body["missing"] == ["AUD/USD", "NZD/USD"] and not body["calendar_ok"]
        assert not any(p["suggested"] for p in body["pairs"]) and "Market closed" in body["pairs"][0]["blocks"]
        assert client.get("/api/v1/bias/record").json()["records"]["overall"]["verdict"] == "too few days"
        assert client.get("/api/v1/bias/record?symbol=EUR/GBP").status_code == 400
        assert client.get("/api/v1/volume-map?timeframe=15m").json()["candles"]
    finally:
        app.dependency_overrides.clear()
        sources._failed.clear()
