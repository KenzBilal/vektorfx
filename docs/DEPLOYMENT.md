# Deployment & Security Guide

## Required Environment Variables

Copy `.env.example` to your server environment (never commit `.env` files):

| Variable | Purpose |
|---|---|
| `VEKTORFX_ADMIN_TOKEN` | Bearer token for mutations (`/api/signals`, `/api/alerts`, `/api/settings`, `/api/csv/upload`). |
| `VEKTORFX_READ_TOKEN` | Read-only bearer token for Vercel frontend (`/api/pairs`, `/api/overview`, `/api/analyze/*`, `/api/mtf/*`, `/api/backtest/*`, `/api/risk/calculate`, `/api/mt5/status`, `/ws/stream`). |
| `VEKTORFX_BRIDGE_KEY` | API key required by `/api/mt5/ingest` (`X-API-Key` header). |
| `VEKTORFX_ALLOWED_ORIGINS` | Comma-separated explicit CORS origins (no `*` wildcards). |
| `VEKTORFX_PUBLIC_READ_ONLY` | Optional `0`/`1` opt-in for public read-only market endpoints. Defaults to `0` (fail closed). |
| `VEKTORFX_DEV_INSECURE` | Loopback-only dev bypass (`127.0.0.1` / `::1`). **Never enable behind a proxy or tunnel.** |
| `VEKTORFX_DB_PATH` | SQLite database path (default `data/vektorfx.db`). |
| `VEKTORFX_STALE_QUOTE_SEC` | Quote age threshold in seconds (default 45, capped at 30 for the file spool). |
| `VEKTORFX_WORKSPACE_ID` | Single workspace authorized for admin requests and alerts (default `default`). The optional header must match exactly. |
| `VEKTORFX_SPOOL_DIR` | Optional exclusive Arch input directory for the private app. See the [Arch runbook](../mt5_bridge/ARCH.md). |

## Security Rules

For remote MT5, follow the [dedicated Arch reader runbook](../mt5_bridge/ARCH.md#remote-reader-over-authenticated-https). Its `/#mt5` entry uses only the independent memory-only session token. The API environment variables and Connections instructions here apply to the separate standard workspace. Never route remote reader sessions to the full API. Private API CSV analysis and backtest require admin authorization. Browser WebSockets send `Bearer <read token>` in the first text frame within five seconds, before any snapshot. Header authentication also works. Query strings are rejected. Disable query logging at ingress for obsolete clients. Workspace alert details stay off the market stream. Use distinct tokens and a separate DB per private instance. The dev bypass requires all tokens to be unset.


1. **Never expose an unauthenticated backend via `cloudflared` or port forwarding.** `mt5_bridge/start_vektorfx_mt5.bat` now binds `127.0.0.1:8000` only and disables automatic public tunnels.
2. **Terminate TLS at the reverse proxy** (Caddy, nginx, Railway, Render, Fly.io, or authenticated Cloudflare Access/Tunnel) before connecting a remote Vercel frontend or MT5 bridge.
3. **Separate read and admin tokens.** Give the Vercel frontend only the `READ` token when displaying read-only market data. Tokens entered in the Bridge UI are stored in `sessionStorage` only (cleared on tab close).
4. **Webhooks are SSRF-guarded.** Only HTTPS URLs targeting allowlisted hosts (`discord.com`, `discordapp.com`, `canary.discord.com`, `ptb.discord.com`, `api.telegram.org`) resolving to public IPs are accepted. Redirects are disabled (`follow_redirects=False`).
5. **Secrets are masked.** `GET /api/settings` returns `bridge_key_configured` and `webhook_url_configured` booleans, never raw secret values.

## Backend Startup (Production Example)

```bash
cd backend
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.lock
uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1
```

Use `--workers 1` with SQLite WAL mode because `MarketDataHub` holds live quote state in-process. For multi-worker deployments, move live ticks/bars to Redis/Postgres.

## Frontend (Vercel)

- Root directory: `frontend`
- Build command: `npm run build`
- Output directory: `dist`
- Optional env: `VITE_API_BASE=https://your-authenticated-backend.example.com`
- Without `VITE_API_BASE`, the UI runs transparently in standalone browser mode (synthetic demo stream + local CSV upload/backtesting).
