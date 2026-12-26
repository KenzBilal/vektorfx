# VektorFX — Read-Only MT5 Market Analysis Platform

A **signals-only, simulation-only** market analysis platform covering five USD-quoted instruments:
**`AUDUSD` · `EURUSD` · `GBPUSD` · `NZDUSD` · `XAUUSD`**

No live order execution exists anywhere in the backend, frontend, or MT5 bridge.

## Key Guarantees

- **Strict Data Mode Separation:** `MT5` (live broker bridge), `MARKET` (delayed third-party proxy — `GC=F` gold futures is explicitly flagged as *not* spot `XAUUSD`), `CSV` (validated MT5/OHLCV imports persisted in SQLite), and `DEMO` (explicitly labeled synthetic simulation). Live modes never silently fall back to synthetic `DEMO`.
- **Prediction & Backtesting Integrity:** Indicator confluence is separated from trained ML probabilities. When history is short, flat, or single-class, ML reports `UNAVAILABLE` with no invented accuracy or probabilities. Walk-forward backtests use purged chronological splits, next-bar `open` entries, full round-trip spread/slippage/commission, gap-aware fills, and conservative SL-before-TP tie-breaking.
- **Broker-Accurate Risk Sizing:** Floors down to `volume_step`, accounts for contract/tick size, FX conversion, spread, slippage, and commission, refuses trades when `volume_min` exceeds risk budget, and never generates a trade plan on `NEUTRAL` signals.
- **Fail-Closed Security:** Non-loopback backend requests require `VEKTORFX_READ_TOKEN`, `VEKTORFX_ADMIN_TOKEN`, or `VEKTORFX_BRIDGE_KEY`. Secrets are masked in `GET /api/settings`, webhooks are SSRF-guarded to HTTPS allowlisted hosts, and CORS requires explicit origins.

## Documentation

- [Architecture](./docs/ARCHITECTURE.md)
- [MT5 Bridge Contract (v2.00)](./docs/MT5_BRIDGE_CONTRACT.md)
- [Deployment & Security](./docs/DEPLOYMENT.md)
- [Migration & Integration Plan](./docs/MIGRATION_PLAN.md)
- [Environment Template](./.env.example)

## Local Development

### 1. Backend
```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.lock
VEKTORFX_DEV_INSECURE=1 uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

Run tests:
```bash
cd backend
.venv/bin/pytest -v
```

### 2. Frontend
```bash
cd frontend
npm ci
npm run dev
```

Verify lint, types, tests, and production build:
```bash
cd frontend
npm run lint && npm run typecheck && npm test && npm run build
```

## Disclaimer
VektorFX is strictly an analytical and simulation tool (**read-only**, no automated trade execution). Synthetic demo metrics are not real-market evidence and outputs are not financial advice.
