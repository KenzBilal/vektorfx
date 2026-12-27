import json
import time

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app import database, main
from app.market_data import MarketDataHub

READ = {"Authorization": "Bearer fixture-read"}
KEY = {"X-API-Key": "fixture-bridge"}
TICK = dict(symbol="XAUUSD", broker_symbol="GOLD#", bid=2100.111, ask=2100.222)
BAR = dict(open=2100, low=2099, high=2101, close=2100.111, tick_volume=3)
URL = "/api/mt5/ingest"


@pytest.fixture
def client(isolated_db, clean_auth_env, monkeypatch):
    monkeypatch.setenv("VEKTORFX_ADMIN_TOKEN", "fixture-admin")
    monkeypatch.setenv("VEKTORFX_READ_TOKEN", "fixture-read")
    monkeypatch.setenv("VEKTORFX_BRIDGE_KEY", "fixture-bridge")
    monkeypatch.setattr(main, "hub", MarketDataHub())
    main.hub.data_mode = "MT5"
    main.api_limiter.reset()
    main.ingest_limiter.reset()
    return TestClient(main.app)


@pytest.mark.parametrize("field", ["bars_sets", "bars"])
def test_contract(client, field):
    now = int(time.time())
    tick = dict(TICK, time=now + 7200)
    bar = dict(BAR, time=now + 3600)
    series = dict(symbol="XAUUSD", broker_symbol="GOLD#", timeframe="H1", bars=[bar, bar])
    body = {"ticks": [tick], field: [series], "server_utc_offset_sec": 7200,
            "account": "private", "client": "private", "broker": "private"}
    r = client.post(URL, json=body, headers=KEY)
    assert r.json() == {"ok": True, "ticks_ingested": 1, "bars_ingested": 1, "errors": []}
    status = client.get("/api/mt5/status", headers=READ)
    assert "private" not in status.text and "csv_loaded" not in status.text
    assert status.json()["pairs"]["XAUUSD"]["last_candle_at"]["H1"] == now - 3600
    # A later v1 UTC tick must not inherit a previous offset, or mutate the closed candle.
    assert client.post(URL, json=dict(TICK, time=now), headers=KEY).json()["ticks_ingested"] == 1
    rows, source, fresh = main.hub.get_bars_strict("XAUUSD", "H1")
    assert source == "MT5" and fresh["last_quote_at"] == now
    assert list(rows.volume) == [3] and list(rows.close) == [2100.111]


def test_reject_bad_and_forming_no_false_live(client):
    now = int(time.time())
    for payload in [{}, dict(TICK, extra=True), dict(TICK, symbol="USDJPY"), dict(TICK, bid=True),
                    dict(TICK, time=now * 1000), dict(TICK, time=now+60),
                    dict(symbol="XAUUSD", timeframe="H1", bars=[dict(BAR, time=now)])]:
        assert client.post(URL, headers=KEY, json=payload).status_code in (400, 422)
    for _ in range(2):
        assert client.post(URL, headers=KEY, json=dict(TICK, time=now-3600)).status_code == 200
    assert main.hub.get_quote("XAUUSD")["is_stale"]
    assert not main.hub.get_mt5_status()["connected"]


def test_workspace_and_csv(client):
    database.update_settings({"webhook_url": "private", "account_balance": 1234})
    assert database.get_settings("other")["webhook_url"] == ""
    assert database.get_settings("other")["account_balance"] != 1234
    for name in ["other", "d!efault", "DEFAULT", "a"*49]:
        headers = {"Authorization": "Bearer fixture-admin", "X-Workspace-Id": name}
        assert client.get("/api/settings", headers=headers).status_code in (400, 403)
    for path in ["analyze/XAUUSD?use_csv=true", "backtest/XAUUSD?use_csv=1", "settings", "alerts", "signals"]:
        assert client.get("/api/" + path, headers=READ).status_code == 401
    assert client.post(URL, headers=READ, json=TICK).status_code == 401


def test_websocket_no_url_secrets(client):
    with pytest.raises(WebSocketDisconnect), client.websocket_connect("/ws/stream?token=fixture-read"):
        pass
    with client.websocket_connect("/ws/stream") as ws:
        ws.send_text("Bearer wrong")
        with pytest.raises(WebSocketDisconnect):
            ws.receive_json()
    with client.websocket_connect("/ws/stream") as ws:
        ws.send_text("Bearer fixture-read")
        assert ws.receive_json()["type"] == "snapshot"


def test_private_spool_entry(client, monkeypatch, tmp_path):
    now = int(time.time())
    doc = dict(version=1, generation=1, offset=-60, utc=now, state="connected",
               pairs={"XAUUSD": ["GOLD#", 3, (now - 3600)*1000, 2000, 2001, "open"]})
    (tmp_path / "quotes.json").write_text(json.dumps(doc))
    monkeypatch.setenv("VEKTORFX_SPOOL_DIR", str(tmp_path))
    with client:
        status = client.get("/api/mt5/status", headers=READ).json()
        assert status["connected"] and status["pairs"]["XAUUSD"]["last_update"] == now
        assert client.post(URL, headers=KEY, json=TICK).status_code == 403


def test_alerts_are_private_in_stream(client, monkeypatch):
    async def private_alerts(_):
        return [{"message": "workspace-private", "workspace_id": "other"}]

    monkeypatch.setattr(main, "_check_alerts", private_alerts)
    with client, client.websocket_connect("/ws/stream", headers=READ) as ws:
        assert ws.receive_json()["type"] == "snapshot"
        tick = ws.receive_json()
        assert tick["type"] == "tick"
        assert "alerts_triggered" not in tick and "workspace-private" not in json.dumps(tick)


def test_shared_role_tokens_and_dev_bypasses(client, monkeypatch):
    monkeypatch.setenv("VEKTORFX_ADMIN_TOKEN", "fixture-read")
    monkeypatch.setenv("VEKTORFX_BRIDGE_KEY", "fixture-read")
    assert client.get("/api/settings", headers=READ).status_code == 403
    assert client.post(URL, json=TICK, headers=READ).status_code == 403
    monkeypatch.delenv("VEKTORFX_ADMIN_TOKEN")
    monkeypatch.delenv("VEKTORFX_BRIDGE_KEY")
    monkeypatch.setenv("VEKTORFX_DEV_INSECURE", "1")
    assert client.get("/api/settings", headers=READ).status_code == 403
    assert client.post(URL, json=TICK, headers=READ).status_code == 403


def test_shared_credentials_fail_closed_for_reads_and_stream(client, monkeypatch):
    for var in ("VEKTORFX_ADMIN_TOKEN", "VEKTORFX_BRIDGE_KEY"):
        with monkeypatch.context() as env:
            env.setenv(var, "fixture-read")
            assert client.get("/api/pairs", headers=READ).status_code == 403
            with pytest.raises(WebSocketDisconnect), client.websocket_connect("/ws/stream", headers=READ):
                pass


def test_three_digit_tick_and_closed_bar(client):
    now = int(time.time())
    assert client.post(URL, headers=KEY, json=dict(TICK, time=now, digits=3)).status_code == 200
    assert client.post(URL, headers=KEY, json=dict(TICK, time=now, digits=9)).status_code == 422
    series = dict(symbol="XAUUSD", broker_symbol="GOLD#", timeframe="H1",
                  bars=[dict(BAR, time=now-3600)])
    assert client.post(URL, headers=KEY, json=series).status_code == 200
    res = client.get("/api/analyze/XAUUSD", headers=READ).json()
    assert res["digits"] == 3 and res["price"] == 2100.111
    assert res["quote"]["mid"] == round((TICK["bid"] + TICK["ask"]) / 2, 3)
