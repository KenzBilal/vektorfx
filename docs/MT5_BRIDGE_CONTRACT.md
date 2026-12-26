# MT5 Bridge Contract (v2.00)

This contract documents the read-only ingestion interface shared between:
- `mt5_bridge/VektorFX_Bridge.mq5` (Windows/Wine MQL5 Expert Advisor)
- `mt5_bridge/mt5_windows_connector.py` (Windows Python `MetaTrader5` SDK connector)
- External Arch/Wine MT5 bridge implementations (e.g., Haiwa's Arch bridge)

All additions in v2.00 are **strictly backward-compatible** with v1 payloads.

## Invariant

- **Read-only.** Ingestion endpoints only accept market quotes and historical OHLCV bars. No trade placement, modification, or closing endpoints exist.

## Authentication

- Header: `X-API-Key: <VEKTORFX_BRIDGE_KEY>` (also accepts `Authorization: Bearer <VEKTORFX_BRIDGE_KEY>`).
- Non-loopback requests fail closed (`401`/`403`) unless `VEKTORFX_BRIDGE_KEY` is configured.
- Local loopback development may opt in via `VEKTORFX_DEV_INSECURE=1` (never use behind a tunnel or reverse proxy).

## Endpoints

### `POST /api/mt5/ingest`
Accepts a single tick, a bar batch, or a combined batch:

```json
{
  "broker": "ExampleBroker",
  "account": "123456",
  "client": "arch-mt5-bridge",
  "server_utc_offset_sec": 7200,
  "ticks": [
    {
      "symbol": "XAUUSD",
      "broker_symbol": "XAUUSDm",
      "bid": 2650.10,
      "ask": 2650.28,
      "time": 1767225600,
      "server_utc_offset_sec": 7200
    }
  ],
  "bars": [
    {
      "symbol": "XAUUSD",
      "broker_symbol": "XAUUSDm",
      "timeframe": "H1",
      "server_utc_offset_sec": 7200,
      "bars": [
        { "time": 1767222000, "open": 2648.0, "high": 2651.5, "low": 2647.2, "close": 2650.1, "volume": 412 }
      ]
    }
  ]
}
```

### Optional Fields Added in v2.00
- `broker_symbol` (string, optional): Actual broker alias (e.g., `EURUSDm`, `XAUUSD.raw`). Defaults to canonical `symbol` when omitted.
- `server_utc_offset_sec` (integer, optional): Broker server clock offset relative to UTC in seconds (e.g., `7200` for UTC+2, `10800` for UTC+3). Backend normalizes bar/tick timestamps to UTC via `raw_ts - server_utc_offset_sec`. Defaults to `0` when omitted.

### Timestamp & Ordering Requirements
- `time` values must be Unix epoch **seconds** (UTC, or broker clock paired with `server_utc_offset_sec`).
- Backend deduplicates on timestamp (last value wins), sorts ascending, rejects invalid OHLC (`high < max(open, close)`, `low > min(open, close)`, non-positive/non-finite prices), and persists bars to SQLite `market_bars`.

### Health & Telemetry
- `GET /api/mt5/status` (read-authenticated): Returns `connected`, `last_seen`, `seconds_ago`, `stale_after_sec`, `market_closed`, `utc_offset_sec`, and per-pair `broker_symbol`, `last_candle_at`, `spread_pips`, `is_stale`.
- `GET /api/health` (public): Liveness check only; contains no secrets or account data.

## Sync Rule
Copies of `VektorFX_Bridge.mq5` and `mt5_windows_connector.py` in `frontend/public/mt5_bridge/` must remain byte-identical to `mt5_bridge/`. Enforced by `backend/tests/test_security_api.py::test_mt5_bridge_files_synced_byte_identically`.
