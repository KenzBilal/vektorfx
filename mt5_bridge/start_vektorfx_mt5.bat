@echo off
setlocal
title VektorFX MT5 Local Read-Only Launcher

echo ========================================================
echo   VektorFX - Local MetaTrader 5 Bridge Launcher (Windows)
echo   Read-only stream for AUDUSD, EURUSD, GBPUSD, NZDUSD, XAUUSD
echo ========================================================
echo.

cd /d "%~dp0\.."

if "%VEKTORFX_BRIDGE_KEY%"=="" (
    echo [SECURITY] VEKTORFX_BRIDGE_KEY is not set.
    echo Localhost-only dev mode will be used ^(127.0.0.1:8000^).
    echo NEVER expose this port through a tunnel without setting:
    echo   VEKTORFX_BRIDGE_KEY, VEKTORFX_ADMIN_TOKEN, VEKTORFX_READ_TOKEN
    set VEKTORFX_DEV_INSECURE=1
    echo.
)

if not exist "backend\.venv\Scripts\python.exe" (
    echo [1/3] Creating Python virtual environment...
    python -m venv backend\.venv
    backend\.venv\Scripts\pip install --upgrade pip
    backend\.venv\Scripts\pip install -r backend\requirements.txt MetaTrader5
) else (
    echo [1/3] Virtual environment found.
)

echo [2/3] Starting VektorFX FastAPI backend on 127.0.0.1:8000 (loopback only)...
start "VektorFX Backend" cmd /k "cd /d %cd%\backend && .venv\Scripts\uvicorn app.main:app --host 127.0.0.1 --port 8000"
timeout /t 3 /nobreak >nul

echo [3/3] Starting MetaTrader 5 read-only connector...
echo       (Uses whichever account is already logged into MT5 terminal.)
start "VektorFX MT5 Connector" cmd /k "cd /d %cd% && backend\.venv\Scripts\python mt5_bridge\mt5_windows_connector.py --url http://127.0.0.1:8000"

echo.
echo Running locally at http://127.0.0.1:8000 (UI dev server: http://127.0.0.1:5173).
echo To connect a remote frontend, configure HTTPS + auth tokens per docs\DEPLOYMENT.md.
echo Automatic unauthenticated cloudflared tunneling is intentionally disabled.
pause
