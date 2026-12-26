# MT5 Bridge Contract (v2.00)

This contract documents the read-only ingestion interface shared between:
- `mt5_bridge/VektorFX_Bridge.mq5` (Windows/Wine MQL5 Expert Advisor)
- `mt5_bridge/mt5_windows_connector.py` (Windows Python `MetaTrader5` SDK connector)
- [Arch/Wine file exporter and reader](../mt5_bridge/ARCH.md) via the same market hub

HTTP supports v1 UTC timestamps and v2 explicit offsets. Submit closed bars only. The local file transport below is separate from HTTP authentication.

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

The batch field `bars_sets` is also accepted in place of `bars`. A single tick or a single symbol/timeframe bar set may be sent directly. Empty or unknown payloads fail. A batch with per-item errors returns HTTP 400 and counts of accepted items. Valid items may already have been persisted.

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

## Arch FILE_COMMON transport

The EA publishes ASCII JSON with atomic replacement under `Files/VektorFX`. Each file carries integer version 1, generation, UTC export seconds and a required signed offset in minutes. `quotes.json` contains a state and canonical pair keys with arrays of exact alias, digits, **server milliseconds**, bid, ask and quote session. Each `PAIR-FRAME.json` identifies symbol, alias and frame, and carries ascending closed rows of **server seconds**, O/H/L/C and tick volume. History must match the quote generation, alias and offset. The adapter passes server seconds and offset seconds to the hub, which subtracts the offset once. Only normalized MT5 bars persist. Restored history alone cannot establish live status.

The [isolated reader](../mt5_bridge/ARCH.md) accepts only these GET paths and corresponding CORS preflights, with no query string.

| Path | Output |
|---|---|
| `/v1/market/{symbol}/{frame}` | Validated snapshot with quote/session and history states. The opaque history revision changes on a new generation or corrected candles. |
| `/v1/analyze/{symbol}/{frame}` | Existing predictor, including the chart at broker precision, conditional forecast and setup. Requires at least 80 bars. |
| `/v1/backtest/{symbol}/{frame}/{rr}/{confidence}` | Existing walk-forward simulation on at least 200 bars. Target R:R is 1–5 with up to two decimals and minimum confluence is an integer from 45 to 90. |

Both computations use only the current export (maximum 260 bars), recheck freshness and revision before returning, and return 503 for unavailable inputs, including closed or unknown sessions. Results carry the history revision, snapshot time, transport and hub freshness. No private API routes, CSV selection, account inputs or WebSockets are mounted.

Both local and remote sessions require an exact origin and independent ephemeral bearer. Snapshots label source `MT5`, transport `FILE_COMMON`, quote time `utc_ms` and candle open `time` in UTC seconds. A stale or missing export, clock error or disconnected terminal cannot cause a source switch. Quotes time out after at most 30 seconds, writer heartbeat after 12 seconds and history export after 60 seconds. History also ages by the last bar open plus two frame periods and 30 seconds.
