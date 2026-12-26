from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import main
from app.security import validate_webhook_url


def test_unauthenticated_endpoints_fail_closed(isolated_db, clean_auth_env) -> None:
    main.api_limiter.reset()
    main.ingest_limiter.reset()
    client = TestClient(main.app)
    assert client.get("/api/health").status_code == 200
    assert client.get("/api/settings").status_code in (401, 403)
    assert client.get("/api/signals").status_code in (401, 403)
    assert client.get("/api/alerts").status_code in (401, 403)
    assert client.post("/api/mt5/ingest", json={"symbol": "EURUSD", "bid": 1.1, "ask": 1.1001}).status_code in (401, 403)
    assert client.get("/api/pairs").status_code in (401, 403)


def test_auth_tokens_masked_secrets_workspace_isolation(isolated_db, clean_auth_env, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VEKTORFX_ADMIN_TOKEN", "admin-secret-123")
    monkeypatch.setenv("VEKTORFX_READ_TOKEN", "read-secret-456")
    monkeypatch.setenv("VEKTORFX_BRIDGE_KEY", "bridge-secret-789")
    main.api_limiter.reset()
    main.ingest_limiter.reset()
    client = TestClient(main.app)

    # Read token accesses read-only route, blocked on admin route
    assert client.get("/api/pairs", headers={"Authorization": "Bearer read-secret-456"}).status_code == 200
    assert client.get("/api/settings", headers={"Authorization": "Bearer read-secret-456"}).status_code == 401

    # Admin token reads masked settings (never returns secrets)
    s = client.get("/api/settings", headers={"Authorization": "Bearer admin-secret-123"})
    assert s.status_code == 200
    body = s.json()
    assert "bridge_key" not in body or not body.get("bridge_key")
    assert body["bridge_key_configured"] is True

    # Invalid SignalStatus enum rejected
    sig_payload = {
        "symbol": "EURUSD",
        "timeframe": "H1",
        "bias": "BUY",
        "confidence": 65.0,
        "entry": 1.1000,
        "sl": 1.0950,
        "tp1": 1.1075,
        "tp2": 1.1100,
        "tp3": 1.1150,
        "rr": 2.0,
        "thesis": ["test"],
        "source": "CSV",
    }
    monkeypatch.setenv("VEKTORFX_WORKSPACE_ID", "ws-a")
    created = client.post(
        "/api/signals",
        json=sig_payload,
        headers={"Authorization": "Bearer admin-secret-123", "X-Workspace-Id": "ws-a"},
    )
    assert created.status_code == 200
    sig_id = created.json()["signal"]["id"]

    # Workspace isolation: ws-b cannot see or delete ws-a signal
    list_b = client.get(
        "/api/signals",
        headers={"Authorization": "Bearer admin-secret-123", "X-Workspace-Id": "ws-b"},
    )
    assert list_b.status_code == 403
    assert client.delete(
        f"/api/signals/{sig_id}",
        headers={"Authorization": "Bearer admin-secret-123", "X-Workspace-Id": "ws-b"},
    ).status_code == 403

    # Invalid status enum fails validation
    bad_status = client.patch(
        f"/api/signals/{sig_id}",
        json={"status": "HACKED"},
        headers={"Authorization": "Bearer admin-secret-123", "X-Workspace-Id": "ws-a"},
    )
    assert bad_status.status_code == 422

    # Gold risk regression via HTTP endpoint
    risk_res = client.post(
        "/api/risk/calculate",
        json={"symbol": "XAUUSD", "balance": 100.0, "risk_pct": 0.1, "stop_pips": 219.8},
        headers={"Authorization": "Bearer read-secret-456"},
    )
    assert risk_res.status_code == 200
    assert risk_res.json()["allowed"] is False
    assert risk_res.json()["recommended_lots"] == 0.0

    # Wrong bridge key rejected, correct accepted
    assert client.post(
        "/api/mt5/ingest",
        json={"symbol": "EURUSD", "bid": 1.1, "ask": 1.1001},
        headers={"X-API-Key": "wrong"},
    ).status_code == 401
    assert client.post(
        "/api/mt5/ingest",
        json={"symbol": "EURUSD", "bid": 1.1, "ask": 1.1001},
        headers={"X-API-Key": "bridge-secret-789"},
    ).status_code == 200


def test_webhook_ssrf_guard() -> None:
    for bad in (
        "http://discord.com/api/webhooks/1/a",
        "https://127.0.0.1/hook",
        "https://169.254.169.254/latest/meta-data/",
        "https://evil.example.com/webhook",
    ):
        with pytest.raises(ValueError):
            validate_webhook_url(bad)

    assert validate_webhook_url("https://discord.com/api/webhooks/123/abc") == "https://discord.com/api/webhooks/123/abc"


def test_rate_limiter_triggers_429(isolated_db, clean_auth_env, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VEKTORFX_READ_TOKEN", "r-tok")
    main.api_limiter.reset()
    client = TestClient(main.app)
    statuses = [client.get("/api/pairs", headers={"Authorization": "Bearer r-tok"}).status_code for _ in range(190)]
    assert 429 in statuses
    main.api_limiter.reset()


def test_mt5_bridge_files_synced_byte_identically() -> None:
    root = Path(__file__).resolve().parents[2]
    for name in ("VektorFX_Bridge.mq5", "mt5_windows_connector.py"):
        src = (root / "mt5_bridge" / name).read_bytes()
        pub = (root / "frontend" / "public" / "mt5_bridge" / name).read_bytes()
        assert src == pub, f"{name} is out of sync between mt5_bridge/ and frontend/public/mt5_bridge/"
