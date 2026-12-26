@echo off
setlocal
title VektorFX MT5 Live Launcher

echo ========================================================
echo   VektorFX - Live MetaTrader 5 Bridge Launcher (Windows)
echo   Read-only stream for AUDUSD, EURUSD, GBPUSD, NZDUSD, XAUUSD
echo ========================================================
echo.

cd /d "%~dp0\.."

if not exist "backend\.venv\Scripts\python.exe" (
    echo [1/4] Creating Python virtual environment...
    python -m venv backend\.venv
    backend\.venv\Scripts\pip install --upgrade pip
    backend\.venv\Scripts\pip install -r backend\requirements.txt MetaTrader5
) else (
    echo [1/4] Virtual environment found.
)

echo [2/4] Starting VektorFX FastAPI backend on port 8000...
start "VektorFX Backend" cmd /k "cd /d %cd%\backend && .venv\Scripts\uvicorn app.main:app --host 0.0.0.0 --port 8000"
timeout /t 3 /nobreak >nul

echo [3/4] Starting MetaTrader 5 read-only connector...
echo       (Uses whichever account is currently logged into MT5 terminal.)
start "VektorFX MT5 Connector" cmd /k "cd /d %cd% && backend\.venv\Scripts\python mt5_bridge\mt5_windows_connector.py --url http://127.0.0.1:8000"

echo [4/4] Checking for Cloudflare Tunnel (cloudflared)...
where cloudflared >nul 2>nul
if %errorlevel%==0 (
    echo Starting free HTTPS tunnel for https://vektorfx.vercel.app ...
    echo Copy the https://*.trycloudflare.com URL printed below into MT5 Bridge tab on Vercel!
    cloudflared tunnel --url http://127.0.0.1:8000
) else (
    echo.
    echo cloudflared is not installed yet. Run this once in PowerShell:
    echo   winget install Cloudflare.cloudflared
    echo Then run:
    echo   cloudflared tunnel --url http://127.0.0.1:8000
    echo Copy the https://*.trycloudflare.com URL into https://vektorfx.vercel.app ^> MT5 Bridge!
    echo.
    pause
)
