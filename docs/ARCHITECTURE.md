# VektorFX Architecture

VektorFX is a **read-only, simulation-only** market analysis platform covering five USD-quoted instruments (`AUDUSD`, `EURUSD`, `GBPUSD`, `NZDUSD`, `XAUUSD`). No live order execution exists anywhere in the backend, frontend, or MT5 bridge.

## Components

```
[MT5 Terminal (Windows/Wine)]        [Optional Yahoo Proxy (delayed)]      [User MT5 CSV Upload]
   VektorFX_Bridge.mq5 v2.00                  GC=F != spot XAUUSD
   mt5_windows_connector.py                   explicitly flagged
        | (X-API-Key, HTTPS)                        |                            |
        v                                           v                            v
+-------------------------------------------------------------------------------------+
| FastAPI Backend (backend/app/)                                                      |
| - security.py: Bearer/API-key auth, workspace isolation, rate limits, SSRF guard    |
| - market_data.py: Strict mode separation (MT5/MARKET/CSV/DEMO), validation, dedup   |
| - database.py: SQLite (WAL) for signals, alerts, workspace settings, market_bars    |
| - analysis.py: Indicators (RSI edge-safe, zero-ATR safe), SMC, UTC-aligned corr     |
| - predictor.py: Chart indicators and rule simulation only, no model fitting         |
| - risk.py: Broker contract/tick/volume floor-to-step + costs + FX conversion        |
+-------------------------------------------------------------------------------------+
        | (Read-only Bearer token / WS first-frame bearer, restricted CORS)
        v
[React + Vite + Lightweight Charts Frontend (frontend/src/)]
- Standalone browser mode (explicit SYNTHETIC DEMO + local CSV backtest) when unlinked
- Connected mode (reads live/persisted data from FastAPI; admin token for mutations)
- SessionClock: DST-aware IANA timezone windows (Sydney/Tokyo/London/New York)
```

## Data Mode Separation

- `MT5`: Broker ticks and closed bars from authenticated HTTP ingestion or the exclusive [Arch spool](../mt5_bridge/ARCH.md). Never falls back to `DEMO` or `MARKET`.
- `MARKET`: Delayed third-party feed (`yfinance`). Marks `XAUUSD` explicitly as `GC=F` COMEX futures proxy, not spot gold.
- `CSV`: User-uploaded MT5 or standard OHLCV CSV, persisted in SQLite `market_bars`. Strictly validated for timestamps, OHLC bounds, finiteness, duplicates, ordering, minimum rows, and timeframe cadence.
- `DEMO`: Clearly labeled synthetic simulation seeded with OS entropy (`secrets.randbits(32)` in backend; Web Crypto/fallback in browser). Never presented as real-market evidence.

## Prediction & Backtesting Integrity

- The backend keeps indicator strength separate from an executable decision. Requests return `NEUTRAL`, null side and trade plan, `model.ready = false`, `status = "UNAVAILABLE"`, null scores for ML, and empty importance and forecast arrays.
- The chart backtest is a rule simulation using an EMA structure proxy, next-open fills, five-bar expiry, configurable targets and assumed costs. It cannot qualify a model.
- [Offline research](RESEARCH.md) runs in a separate process and database. It validates individual broker-native series, trains and calibrates on purged chronological windows, and reserves a single-use final evaluation. No HTTP route can import history, train, load an artifact or enable a signal.
