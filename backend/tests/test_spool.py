"""Offline synthetic fixtures only. Temporary SQLite only."""

import json
import unittest
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from app.readonly import LOCAL, create_app
from app.spool import MAX_BYTES, PAIRS, PERIOD, SpoolReader
from app.market_data import MarketDataHub

NOW = 1800000000
HEADER = dict(version=1, utc=NOW, offset=120, generation=42)
ORIGIN = "https://fixture.vercel.app"
TOKEN = "x" * 43
PATH = "/v1/market/XAUUSD/H1"
ANALYZE = "/v1/analyze/XAUUSD/H1"
BACKTEST = "/v1/backtest/XAUUSD/H1/2.25/51"


def test_browser_preflight_and_bearer(tmp_path, isolated_db, caplog, capsys):
    caplog.set_level("DEBUG")
    preflight = {"Origin": ORIGIN, "Access-Control-Request-Method": "GET",
                 "Access-Control-Request-Headers": "authorization, Ngrok-Skip-Browser-Warning"}
    headers = {"Origin": ORIGIN, "ngrok-skip-browser-warning": "1"}
    wrong = "z" * 43
    with TestClient(create_app(tmp_path, ORIGIN, TOKEN)) as client:
        for path in (PATH, ANALYZE, BACKTEST):
            pre = client.options(path, headers=preflight)
            assert pre.status_code == 204 and not pre.content
            assert pre.headers["access-control-allow-origin"] == ORIGIN
            assert pre.headers["access-control-allow-methods"] == "GET"
            assert pre.headers["access-control-allow-headers"] == "Authorization, ngrok-skip-browser-warning"
            assert 0 < int(pre.headers["access-control-max-age"]) <= 600
            assert "access-control-allow-credentials" not in pre.headers
            for extra in ({}, {"Authorization": "Bearer " + wrong}):
                response = client.get(path, headers=headers | extra)
                assert response.status_code == 401 and not response.content
                assert response.headers["access-control-allow-origin"] == ORIGIN
                assert response.headers["cache-control"] == "no-store"
        auth = headers | {"Authorization": "Bearer " + TOKEN}
        assert client.get(PATH, headers=auth).status_code == 200
        with patch("app.readonly.time") as clock:
            clock.monotonic.return_value = 1e12
            assert client.get(PATH, headers=auth).status_code == 401
        for extra in ({"Origin": "https://other.vercel.app"}, {"Origin": ORIGIN + ".invalid"},
                      {"Access-Control-Request-Method": "POST"},
                      {"Access-Control-Request-Headers": "authorization, x-api-key"}):
            denied = client.options(PATH, headers=preflight | extra)
            assert denied.status_code == 403 and "access-control-allow-headers" not in denied.headers
        for path in ("/api/settings", PATH + "?x=1", "/v1/market/USDJPY/H1", "/v1/analyze/XAUUSD/M1",
                     "/v1/backtest/XAUUSD/H1/5.01/55", "/v1/backtest/XAUUSD/H1/2/91"):
            assert client.options(path, headers=preflight).status_code == 404
    with TestClient(create_app(tmp_path, LOCAL, TOKEN)) as client:
        assert client.options(PATH, headers=preflight | {"Origin": LOCAL}).status_code == 403
        local = client.options(PATH, headers={"Origin": LOCAL, "Access-Control-Request-Method": "GET",
                                              "Access-Control-Request-Headers": "authorization"})
        assert local.status_code == 204 and local.headers["access-control-allow-headers"] == "Authorization"
    output = capsys.readouterr()
    for secret in (TOKEN, wrong):
        assert secret not in caplog.text + output.out + output.err


class SpoolTests(unittest.TestCase):
    @pytest.fixture(autouse=True)
    def setup_spool(self, isolated_db, tmp_path, monkeypatch):
        self.root = tmp_path
        monkeypatch.setattr("app.spool.time.time", lambda: NOW)
        self.hub = MarketDataHub()
        self.hub.data_mode = "MT5"
        self.reader = SpoolReader(self.root, self.hub)
        self.pairs = {s: [s + ".m", 5, (NOW + 7200) * 1000, 1.1, 1.2, "open"] for s in PAIRS}
        self.pairs["XAUUSD"] = ["GOLD#", 3, (NOW + 7199) * 1000, 10.123, 10.234, "open"]

    def write(self, name, **fields):
        tmp = self.root / (name + ".json.tmp")
        tmp.write_text(json.dumps(HEADER | fields))
        tmp.replace(self.root / (name + ".json"))

    def quotes(self, **fields):
        self.write("quotes", **(dict(state="connected", pairs=self.pairs) | fields))

    def bars(self, sym="XAUUSD", tf="H1", **fields):
        start = NOW + 7200 - PERIOD[tf]
        doc = dict(symbol=sym, frame=tf, alias=self.pairs[sym][0], bars=[[start, 10, 11, 9, 10, 0]])
        self.write(f"{sym}-{tf}", **(doc | fields))

    def read(self, now=NOW):
        with patch("app.spool.time.time", return_value=now):
            self.reader.refresh()
        return self.reader.snapshots["XAUUSD", "H1"]

    def test_all_series_offset_and_alias(self):
        self.quotes()
        for s in PAIRS:
            for tf in PERIOD:
                self.bars(s, tf)
        self.reader.refresh()
        for s in PAIRS:
            for tf, seconds in PERIOD.items():
                data = self.reader.snapshots[s, tf]
                self.assertEqual(data["history"]["bars"][0]["time"], NOW - seconds)
                self.assertEqual(data["quotes"][s]["state"], "fresh")
        gold = self.read()["quotes"]["XAUUSD"]
        self.assertEqual(gold["alias"], "GOLD#")
        self.assertEqual(gold["utc_ms"], (NOW - 1) * 1000)

    def test_stale_tick_closed_session_and_dead_writer(self):
        self.pairs["AUDUSD"][2] -= 31000
        self.pairs["GBPUSD"][5] = "closed"
        self.quotes()
        quotes = self.read()["quotes"]
        self.assertEqual(quotes["AUDUSD"]["state"], "stale")
        self.assertEqual(quotes["GBPUSD"]["state"], "market closed")
        self.assertEqual(self.read(NOW + 13)["state"], "stale")
        self.quotes(state="disconnected", pairs={})
        self.assertEqual(self.read()["state"], "disconnected")
        self.quotes(state="clock_error", pairs={})
        self.assertEqual(self.read()["state"], "clock_error")

    def test_reconnect_isolates_history(self):
        self.quotes()
        self.bars(generation=1)
        self.assertFalse(self.read()["history"]["bars"])
        self.bars(alias="XAUUSD")
        self.assertFalse(self.read()["history"]["bars"])
        self.bars(bars=[[NOW - 31, 10, 11, 9, 10, 2]])
        self.assertEqual(self.read()["history"]["state"], "stale")
        self.bars()
        self.assertEqual(self.read()["history"]["state"], "available")

    def test_reject_forming_duplicate_bad_and_nonfinite_bars(self):
        self.quotes()
        row = [NOW + 3600, 10, 11, 9, 10, 0]
        for bars in ([row, row], [[NOW + 3601, *row[1:]]], [[NOW, 5, 1, 2, 2, 0]],
                     [[NOW, 10, float("inf"), 9, 10, 0]], [row] * 261):
            self.bars(bars=bars)
            self.assertEqual(self.read()["history"], {"state": "invalid", "bars": []})

    def test_clock_drift_never_promotes_a_forming_bar(self):
        self.quotes(utc=NOW+2)
        row = [NOW+3601, 10, 11, 9, 10, 1]
        self.bars(utc=NOW+2, bars=[row])
        assert self.read()["history"]["state"] == "invalid"
        assert self.read(NOW+1)["history"]["state"] == "available"
        self.bars(utc=NOW, bars=[row])
        assert self.read(NOW+1)["history"]["state"] == "invalid"

    def test_partial_missing_and_malformed(self):
        (self.root / "quotes.json.tmp").write_text("{")
        self.assertEqual(self.read()["state"], "waiting")
        self.quotes(pairs={"EURUSD": self.pairs["EURUSD"]})
        self.assertNotIn("XAUUSD", self.read()["quotes"])
        for content in ["{", "0" * (MAX_BYTES + 1), '{"utc":0,"utc":1}', '[]']:
            (self.root / "quotes.json").write_text(content)
            self.assertEqual(self.read()["state"], "invalid")
        self.quotes(utc=NOW+30)
        self.assertEqual(self.read()["state"], "invalid")
        self.pairs["EURUSD"][3] = 2
        self.quotes()
        self.assertEqual(self.read()["state"], "invalid")
        self.quotes(pairs={})
        self.assertEqual(self.read()["state"], "connected")

    def test_no_terminal_operations_in_exporter(self):
        src = (Path(__file__).parents[2] / "mt5_bridge/VektorFX_Spool.mq5").read_text()
        self.assertNotRegex(src, r"(?i)#import|AccountInfo|WebRequest|OrderSend|CTrade|PositionGet|SocketCreate")
        self.assertIn("ServerUtcMinutes = 9999", src)
        self.assertIn("VerifiedFromUtc = 0", src)
        self.assertEqual(src.count('input string '), 5)
        self.assertEqual(src.count(' = "";'), 5)
        self.assertIn("CopyRates(s,periods[t],1,260,rates)", src)
        self.assertIn("FileMove(tmp, FILE_COMMON, path, FILE_COMMON|FILE_REWRITE)", src)

    def test_remote_origin_and_token(self):
        for origin in ["*", "", "http://fixture.vercel.app", "https://fixture.vercel.app.evil", ORIGIN + "/x"]:
            with self.assertRaises(ValueError):
                create_app(self.root, origin, TOKEN)
        with self.assertRaises(ValueError):
            create_app(self.root, ORIGIN)
        app = create_app(self.root, ORIGIN, TOKEN)
        with TestClient(app) as client:
            headers = {"Origin": ORIGIN, "Authorization": "Bearer " + TOKEN}
            self.assertEqual(client.get(PATH).status_code, 403)
            self.assertEqual(client.get(PATH, headers={"Origin": ORIGIN}).status_code, 401)
            self.assertEqual(client.get(PATH, headers=headers | {"Authorization": "Bearer wrong"}).status_code, 401)
            self.assertEqual(client.get(PATH, headers=headers | {"Origin": LOCAL}).status_code, 403)
            pre = client.options(PATH, headers={"Origin": ORIGIN, "Access-Control-Request-Method": "GET"})
            self.assertEqual(pre.status_code, 204)
            self.assertEqual(pre.headers["access-control-allow-origin"], ORIGIN)
            self.assertFalse(pre.content)
            with patch("app.readonly.time") as clock:
                clock.monotonic.return_value = 1e12
                self.assertEqual(client.get(PATH, headers=headers).status_code, 401)

    def test_public_projection_and_route_isolation(self):
        self.quotes(account="private-field", key="private-field")
        self.bars(webhook="private-field")
        with TestClient(create_app(self.root, ORIGIN, TOKEN)) as client:
            headers = {"Origin": ORIGIN, "Authorization": "Bearer " + TOKEN}
            with patch("app.spool.time.time", return_value=NOW):
                response = client.get(PATH, headers=headers)
            self.assertEqual(response.json()["history"]["state"], "available")
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.headers["cache-control"], "no-store")
            self.assertNotIn("private-field", response.text)
            self.assertNotIn("account", response.text)
            for path in ["/api/settings", "/api/mt5/ingest", "/api/alerts/test-webhook", "/api/signals",
                         "/api/mt5/status", "/ws/stream", "/docs", "/openapi.json", PATH+"?token=x",
                         "/v1/market/USDJPY/H1", "/v1/market/EURUSD/M1"]:
                self.assertEqual(client.get(path, headers=headers).status_code, 404)
            for method in ["POST", "DELETE", "PATCH", "PUT", "HEAD"]:
                self.assertEqual(client.request(method, PATH, headers=headers).status_code, 405)

    def test_local_origin(self):
        with TestClient(create_app(self.root, LOCAL, TOKEN)) as client:
            self.assertEqual(client.get(PATH, headers={"Origin": ORIGIN}).status_code, 403)
            self.assertEqual(client.get(PATH, headers={"Origin": LOCAL, "Authorization": "Bearer " + TOKEN}).json()["state"], "waiting")

    def test_persistence_freshness_and_generation(self):
        self.quotes()
        self.bars()
        self.read()
        self.read()
        status = self.hub.get_mt5_status()
        assert status["bars_received"] == 1
        assert status["utc_offset_sec"] == 7200
        assert status["pairs"]["XAUUSD"]["last_update"] == NOW - 1
        assert self.hub.get_quote("XAUUSD")["bid"] == 10.123
        restored = MarketDataHub()
        restored.data_mode = "MT5"
        df, source, fresh = restored.get_bars_strict("XAUUSD", "H1", closed_only=True)
        assert source == "MT5" and fresh["is_stale"] and fresh["broker_symbol"] == "GOLD#"
        assert list(df.time) == [NOW - 3600]
        assert restored.get_quote("XAUUSD")["bid"] is None
        self.quotes(generation=43)
        assert self.read()["history"]["state"] == "invalid"
        self.quotes(state="disconnected", pairs={})
        assert self.read()["state"] == "disconnected"
        assert self.hub.get_quote("XAUUSD")["is_stale"]
        assert not self.hub.get_mt5_status()["connected"]

    def test_bad_units_alias_and_links(self):
        self.quotes(offset=None)
        assert self.read()["state"] == "invalid"
        self.pairs["GBPUSD"][0] = "GOLD#"
        self.quotes()
        assert self.read()["state"] == "invalid"
        self.pairs["GBPUSD"][0] = "GBPUSD"
        self.pairs["EURUSD"][2] //= 1000
        self.quotes()
        assert self.read()["state"] == "invalid"
        path = self.root / "quotes.json"
        path.rename(self.root / "other")
        path.symlink_to("other")
        assert self.read()["state"] == "invalid"

    def series(self, count=260, age=0, **fields):
        import math

        rows = []
        for i in range(count):
            price = round(2100 + 8 * math.sin(i / 4) + i / 10, 3)
            rows.append([NOW + 7200 - age - (count - i) * 3600, price, price + 2, price - 2,
                         price + 0.123, i + 10])
        self.bars(bars=rows, **fields)

    def test_analysis_auth_and_allowlist(self):
        headers = {"Origin": ORIGIN, "Authorization": "Bearer " + TOKEN}
        with TestClient(create_app(self.root, ORIGIN, TOKEN)) as client:
            for path in [ANALYZE, BACKTEST]:
                assert client.get(path, headers={"Origin": ORIGIN}).status_code == 401
                assert client.get(path, headers=headers | {"Origin": LOCAL}).status_code == 403
                assert client.get(path, headers=headers | {"Authorization": "Bearer wrong"}).status_code == 401
                for field, status in [("Authorization", 401), ("Origin", 403)]:
                    assert client.get(path, headers=[*headers.items(), (field, headers[field])]).status_code == status
                pre = client.options(path, headers={"Origin": ORIGIN, "Access-Control-Request-Method": "GET"})
                assert pre.status_code == 204 and pre.headers["access-control-allow-origin"] == ORIGIN
                assert client.post(path, headers=headers).status_code == 405
                assert client.get(path + "?use_csv=true", headers=headers).status_code == 404
                assert client.get(path, headers=headers).status_code == 503
                with patch("app.readonly.time.monotonic", return_value=1e12):
                    assert client.get(path, headers=headers).status_code == 401
            for path in ["/api/analyze/XAUUSD", "/api/backtest/XAUUSD", "/api/risk/calculate", "/api/alerts",
                         "/api/csv/upload", "/v1/analyze/USDJPY/H1", "/v1/backtest/XAUUSD/H1/5.1/55",
                         "/v1/backtest/XAUUSD/H1/2/44", "/v1/backtest/XAUUSD/H1/nan/55"]:
                assert client.get(path, headers=headers).status_code == 404

    def test_projection_requires_open_fresh_current_export(self):
        with TestClient(create_app(self.root, ORIGIN, TOKEN)) as client:
            client.headers.update({"Origin": ORIGIN, "Authorization": "Bearer " + TOKEN})

            def unavailable():
                client.app.state.reader.refresh()
                for path in [ANALYZE, BACKTEST]:
                    assert client.get(path).status_code == 503

            self.series()
            gold = self.pairs["XAUUSD"]
            for session in ["closed", "unknown"]:
                gold[5] = session
                self.quotes()
                unavailable()
            gold[5] = "open"
            gold[2] -= 31000
            self.quotes()
            unavailable()
            gold[2] += 31000
            self.quotes(utc=NOW - 13, pairs={})
            unavailable()
            self.quotes()
            self.series(generation=43)
            unavailable()
            self.series(age=65, utc=NOW - 65)
            unavailable()
            self.series(age=3631)
            unavailable()
            self.series(count=1)
            unavailable()
            self.series()
            client.app.state.reader.refresh()
            with patch("app.spool.time.time", return_value=NOW + 7):
                assert client.get(ANALYZE).status_code == 503
            self.quotes(state="disconnected", pairs={})
            unavailable()

    def test_projection_rejects_future_capture_and_unclosed_input(self):
        from copy import deepcopy
        from app.readonly import usable

        self.quotes()
        self.series()
        data = self.read()
        assert usable(data, 80)
        for key in ("exported_at", "history", "quotes", "bar"):
            changed = deepcopy(data)
            if key == "history":
                changed[key]["exported_at"] = NOW+1
            elif key == "quotes":
                changed[key]["XAUUSD"]["utc_ms"] = NOW*1000+1
            elif key == "bar":
                changed["history"]["bars"][-1]["time"] = NOW-3599
            else:
                changed[key] = NOW+1
            assert not usable(changed, 80)

    def test_current_window_and_real_predictor_contract(self):
        self.quotes(account="private-field")
        self.series(webhook="private-field")
        with TestClient(create_app(self.root, ORIGIN, TOKEN)) as client:
            client.headers.update({"Origin": ORIGIN, "Authorization": "Bearer " + TOKEN})
            snapshot = client.get(PATH).json()
            for path in [ANALYZE, BACKTEST]:
                response = client.get(path)
                assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
                assert all(s not in response.text for s in ["private-field", "account", "webhook", "journal", "alerts"])
                body = response.json()
                assert body["revision"] == snapshot["history"]["revision"]
                assert body["source"] == "MT5" and body["transport"] == "FILE_COMMON" and not body["is_synthetic"]
                assert body["freshness"]["last_closed_candle_at"] == NOW - 3600
                assert body["freshness"]["broker_symbol"] == "GOLD#" and body["freshness"]["is_live"]
                if path == ANALYZE:
                    assert not body["prediction"]["model"]["ready"] and not body["forecast_path"]
                    assert body["digits"] == 3 and body["trade_plan"] is None
                    assert body["prediction"]["side"] is body["prediction"]["probabilities"] is None
                    assert body["prediction"]["bias"] == "NEUTRAL"
                    assert not body["prediction"]["model"]["calibrated"]
                    assert any("No trade" in line for line in body["prediction"]["thesis"])
                    for bar, raw in zip(body["bars"], snapshot["history"]["bars"], strict=True):
                        assert raw.items() <= bar.items()
                else:
                    assert body["rr_target"] == 2.25 and body["min_confidence"] == 51
                    assert body["folds"] and "total_trades" in body["metrics"]

            # Correct the same timestamps, then shorten the export over the persisted tail.
            self.bars(bars=[[NOW + 7200 - i*3600, 2100, 2100, 2100, 2100, 0] for i in range(260, 0, -1)])
            client.app.state.reader.refresh()
            corrected = client.get(ANALYZE).json()
            assert corrected["revision"] != snapshot["history"]["revision"]
            assert not corrected["prediction"]["model"]["ready"] and not corrected["forecast_path"]
            self.series(count=90)
            client.app.state.reader.refresh()
            short = client.get(ANALYZE).json()
            assert len(short["bars"]) == 90 and short["prediction"]["probabilities"] is None
            assert client.get(BACKTEST).status_code == 503

    def test_discard_in_flight_result_on_generation_change(self):
        self.quotes()
        self.series()
        with TestClient(create_app(self.root, ORIGIN, TOKEN)) as client:
            def reconnect(*args, **kwargs):
                self.quotes(generation=43)
                self.series(generation=43)
                client.app.state.reader.refresh()
                return {}

            with patch("app.readonly.run_walk_forward_backtest", side_effect=reconnect) as run:
                headers = {"Origin": ORIGIN, "Authorization": "Bearer " + TOKEN}
                assert client.get(BACKTEST, headers=headers).status_code == 503
                run.assert_called_once()


def test_session_file_private_no_clobber_and_cleanup(tmp_path, capsys, caplog):
    from app.readonly import session_file

    directory = tmp_path / "vektorfx"
    target = directory / "session.json"
    tmp_path.chmod(0o700)
    with pytest.raises(RuntimeError):
        with session_file(tmp_path, ORIGIN, TOKEN, NOW + 28800):
            assert target.stat().st_mode & 0o777 == 0o600
            assert directory.stat().st_mode & 0o777 == 0o700
            assert json.loads(target.read_text()) == dict(token=TOKEN, origin=ORIGIN, expires_at=NOW + 28800)
            with pytest.raises(FileExistsError), session_file(tmp_path, LOCAL, "z"*43, NOW):
                pass
            assert json.loads(target.read_text())["token"] == TOKEN
            raise RuntimeError("simulated shutdown")
    assert not list(directory.iterdir())
    directory.chmod(0o755)
    with pytest.raises(PermissionError), session_file(tmp_path, LOCAL, TOKEN, NOW):
        pass
    directory.rmdir()
    directory.symlink_to(tmp_path)
    with pytest.raises(PermissionError), session_file(tmp_path, LOCAL, TOKEN, NOW):
        pass
    output = capsys.readouterr()
    assert TOKEN not in output.out + output.err + caplog.text


def test_headless_cli_shares_reader_identity(tmp_path, monkeypatch, capsys):
    from app import readonly
    from contextlib import contextmanager
    import os

    @contextmanager
    def disposable(runtime, *args):
        assert runtime == Path("/run/user") / str(os.getuid())
        with original(tmp_path, *args):
            yield

    def serve(app, **kwargs):
        with TestClient(app) as client:
            data = json.loads((tmp_path / "vektorfx/session.json").read_text())
            assert data["expires_at"] == NOW + 28800 and data["origin"] == ORIGIN
            assert not kwargs["access_log"] and kwargs["host"] == "127.0.0.1"
            headers = {"Origin": ORIGIN, "Authorization": "Bearer " + data["token"]}
            assert client.get(PATH, headers=headers).status_code == 200
            assert client.get(PATH, headers=headers | {"Origin": LOCAL}).status_code == 403

    original = readonly.session_file
    monkeypatch.setattr("sys.argv", ["reader", str(tmp_path), "--vercel-origin", ORIGIN, "--session-file"])
    monkeypatch.setattr(readonly.time, "time", lambda: NOW)
    monkeypatch.setattr(readonly, "session_file", disposable)
    monkeypatch.setattr(readonly.uvicorn, "run", serve)
    readonly.main()
    assert not (tmp_path / "vektorfx/session.json").exists()
    assert not capsys.readouterr().out
