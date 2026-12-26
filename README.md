# VektorFX — Live MT5 Forex Chart Analyzer & Predictor

A clean, institutional-grade **signals-only** web application built exclusively for:
**`AUDUSD` · `EURUSD` · `GBPUSD` · `NZDUSD` · `XAUUSD`**

## Architecture

- **`backend/`** — FastAPI + WebSocket real-time hub + Technical/SMC engine + Hybrid ML Ensemble (`RandomForest` + `GradientBoosting` soft-voting) + Walk-Forward Backtester + SQLite Signal Journal & Alerts.
- **`frontend/`** — React + TypeScript + Vite + Tailwind CSS v4 + TradingView `lightweight-charts` v5 (dark Obsidian & crisp Light themes).
- **`mt5_bridge/`** — Read-only MetaTrader 5 connectors (never places trades):
  - `VektorFX_Bridge.mq5` — Drag-and-drop MQL5 Expert Advisor streaming all 5 pairs over `WebRequest`.
  - `mt5_windows_connector.py` — Windows Python connector using the official `MetaTrader5` SDK.

## Quick Start

### 1. Backend
```bash
cd backend
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

### 2. Frontend
```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173`.

## Connecting Live MetaTrader 5

Because MetaTrader 5 and the official `MetaTrader5` Python package run natively on **Windows**, VektorFX uses a clean read-only bridge:

1. Open the **MT5 Bridge** tab inside VektorFX.
2. Switch Data Mode to **Live MetaTrader 5 Bridge**.
3. Either:
   - **Option A (Recommended):** Copy `mt5_bridge/VektorFX_Bridge.mq5` to `MQL5/Experts/`, compile in MetaEditor, whitelist your server URL under *Tools → Options → Expert Advisors → Allow WebRequest*, and attach to any single chart.
   - **Option B:** On your Windows MT5 PC, run:
     ```bash
     pip install MetaTrader5 httpx
     python mt5_bridge/mt5_windows_connector.py --url http://<YOUR-SERVER>:8000
     ```
4. You can also upload exported MT5 OHLCV CSV files directly in the **Backtest** tab.

## Disclaimer
VektorFX is strictly an analytical and educational tool (**signals-only**, no automated trade execution). All predictions are probabilistic estimates and not financial advice.
