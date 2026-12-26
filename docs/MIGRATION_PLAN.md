# Migration & Integration Plan

This branch (`feat/production-hardening`) is **not yet merged or deployed**. Follow this plan to reconcile with Haiwa's separate Arch MT5 bridge and validate against a real broker session before merging to `main`.

## 1. Reconciling with Haiwa's Arch MT5 Bridge

The isolated Arch integration uses [the verification runbook](../mt5_bridge/ARCH.md). The spool is a local input to the same strict market hub. It uses no HTTP bridge key. The separately authenticated market reader exposes only approved market snapshots and their read-only analysis and backtests. For direct HTTP exporters, keep the bridge authentication checks below.

1. Compare the Arch bridge payload against [MT5_BRIDGE_CONTRACT.md](./MT5_BRIDGE_CONTRACT.md).
2. Confirm any HTTP exporter sends `X-API-Key: <VEKTORFX_BRIDGE_KEY>` (or `Authorization: Bearer ...`).
3. Add `broker_symbol` (exact broker alias such as `XAUUSDm`) and `server_utc_offset_sec` (broker UTC offset in seconds) if the broker server clock is not UTC. Both fields are optional and backward-compatible.
4. Verify the Arch bridge emits **closed bar timestamps in epoch seconds** (not milliseconds) and never includes order-execution logic.
5. Run a live read-only smoke test against staging and confirm:
   - `GET /api/mt5/status` shows `connected: true`, accurate `seconds_ago`, `broker_symbol`, and non-stale `last_candle_at`.
   - Spot `XAUUSD` prices match MT5 terminal Bid/Ask (not `GC=F` futures).
   - Disconnecting the bridge flips the UI badge from `MT5 LIVE` to `MT5 STALE` without silently falling back to `DEMO`.

## 2. Database Migration Notes

- Schema updates in `backend/app/database.py` are **additive** (`CREATE TABLE IF NOT EXISTS` for `market_bars` and `workspace_settings`, plus guarded `ALTER TABLE ... ADD COLUMN workspace_id`).
- Existing `signals` and `alerts` rows receive `workspace_id = 'default'`.
- Back up `data/vektorfx.db` before starting the updated backend:
  ```bash
  cp data/vektorfx.db data/vektorfx.db.bak
  ```
- SQLite runs in `WAL` mode with `busy_timeout = 5000`.

## 3. Rollout & Verification Checklist

- [ ] Set `VEKTORFX_ADMIN_TOKEN`, `VEKTORFX_READ_TOKEN`, `VEKTORFX_BRIDGE_KEY`, and explicit `VEKTORFX_ALLOWED_ORIGINS`.
- [ ] Run backend tests (`cd backend && pytest -v`).
- [ ] Run frontend checks (`cd frontend && npm run lint && npm run typecheck && npm test && npm run build`).
- [ ] Verify desktop (`1440px`) and mobile (`320px`, `390px`, `430px`) viewports in a real browser with zero horizontal overflow.
- [ ] Run 24-hour soak test with live MT5 bridge covering market close/reopen, reconnect backoff, DST check, and closed-candle alignment.
- [ ] Independently verify risk calculator outputs against MT5 `OrderCalcProfit` / broker contract specifications for each of the 5 symbols.

## 4. Rollback Plan

1. Stop `uvicorn` and restore `vektorfx.db.bak`.
2. Redeploy previous `main` commit (`b8a3193`).
3. Keep `VEKTORFX_BRIDGE_KEY` rotated if exposed during testing.
