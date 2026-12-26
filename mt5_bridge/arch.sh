#!/usr/bin/env bash
# Run each component in its own terminal. Never initialize a prefix or log in.
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")/.."
export WINEPREFIX="$HOME/.local/share/vektorfx-mt5"
common="$WINEPREFIX/drive_c/users/$(id -un)/AppData/Roaming/MetaQuotes/Terminal/Common/Files"
spool="${VEKTORFX_COMMON_FILES:-$common}/VektorFX"
python=python3
if [[ -n ${VIRTUAL_ENV:-} ]]; then
    python="$VIRTUAL_ENV/bin/python"
elif [[ -x backend/.venv/bin/python ]]; then
    python="$PWD/backend/.venv/bin/python"
fi
export VEKTORFX_DB_PATH="${VEKTORFX_READER_DB:-$PWD/data/arch-market.db}"

case ${1:-help} in
  terminal)
    terminal="$WINEPREFIX/drive_c/Program Files/MetaTrader 5/terminal64.exe"
    [[ -f "$terminal" && -f "$WINEPREFIX/system.reg" ]] || {
      echo 'Dedicated terminal missing. See mt5_bridge/ARCH.md.' >&2
      exit 1
    }
    cd -- "$(dirname -- "$terminal")"
    exec wine "$terminal" /portable
    ;;
  reader)
    echo "Reading $spool on http://127.0.0.1:8767"
    cd backend
    exec "$python" -Bs -m app.readonly "$spool"
    ;;
  remote-reader)
    [[ $# == 2 ]] || { echo 'Specify exactly one HTTPS Vercel origin.' >&2; exit 2; }
    cd backend
    exec "$python" -Bs -m app.readonly "$spool" --vercel-origin "$2"
    ;;
  ui)
    cd frontend
    [[ -x node_modules/.bin/vite ]] || { echo 'Existing frontend dependencies required.' >&2; exit 1; }
    echo 'Open http://127.0.0.1:5173/#mt5'
    exec node_modules/.bin/vite --host 127.0.0.1 --port 5173 --strictPort
    ;;
  *)
    echo 'Usage: mt5_bridge/arch.sh terminal | reader | ui | remote-reader https://your-app.vercel.app'
    ;;
esac
