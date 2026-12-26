"""Windows Python MetaTrader 5 -> VektorFX Live Bridge (Read-Only Signals Connector).

Requirements (on Windows with MetaTrader 5 terminal installed & logged in):
    pip install MetaTrader5 httpx

Usage:
    python mt5_windows_connector.py --url http://127.0.0.1:8000 --suffix "" --api-key ""

Never places trades: strictly streams quotes & OHLCV bars for the 5 tracked pairs.
"""

from __future__ import annotations

import argparse
import sys
import time
from typing import Dict, List

import httpx

try:
    import MetaTrader5 as mt5  # type: ignore
except ImportError:
    print("ERROR: The official 'MetaTrader5' Python package is Windows-only.")
    print("Install it on your Windows MT5 machine with: pip install MetaTrader5 httpx")
    sys.exit(1)

BASE_PAIRS: List[str] = ["AUDUSD", "EURUSD", "GBPUSD", "NZDUSD", "XAUUSD"]

TF_MAP: Dict[str, int] = {
    "M5": mt5.TIMEFRAME_M5,
    "M15": mt5.TIMEFRAME_M15,
    "H1": mt5.TIMEFRAME_H1,
    "H4": mt5.TIMEFRAME_H4,
    "D1": mt5.TIMEFRAME_D1,
}


def push_bars(client: httpx.Client, url: str, headers: Dict[str, str], suffix: str, count: int, meta: Dict[str, str]) -> None:
    for sym in BASE_PAIRS:
        mt5_sym = f"{sym}{suffix}"
        if not mt5.symbol_select(mt5_sym, True):
            print(f"[WARN] Could not select symbol '{mt5_sym}' in MT5 Market Watch.")
            continue
        bars_sets = []
        for tf_name, tf_enum in TF_MAP.items():
            rates = mt5.copy_rates_from_pos(mt5_sym, tf_enum, 0, count)
            if rates is None or len(rates) < 30:
                continue
            bars = [
                {
                    "time": int(r["time"]),
                    "open": float(r["open"]),
                    "high": float(r["high"]),
                    "low": float(r["low"]),
                    "close": float(r["close"]),
                    "volume": int(r["tick_volume"]),
                }
                for r in rates
            ]
            bars_sets.append({"symbol": sym, "timeframe": tf_name, "bars": bars})
        if bars_sets:
            payload = {**meta, "bars_sets": bars_sets}
            r = client.post(f"{url}/api/mt5/ingest", json=payload, headers=headers, timeout=15.0)
            if r.status_code != 200:
                print(f"[ERR] Bars push {sym}: HTTP {r.status_code} {r.text}")


def push_ticks(client: httpx.Client, url: str, headers: Dict[str, str], suffix: str, meta: Dict[str, str]) -> None:
    ticks = []
    for sym in BASE_PAIRS:
        mt5_sym = f"{sym}{suffix}"
        t = mt5.symbol_info_tick(mt5_sym)
        if t is None:
            continue
        ticks.append(
            {
                "symbol": sym,
                "bid": float(t.bid),
                "ask": float(t.ask),
                "time": int(t.time),
                "volume": int(getattr(t, "volume", 1) or 1),
            }
        )
    if ticks:
        payload = {**meta, "ticks": ticks}
        client.post(f"{url}/api/mt5/ingest", json=payload, headers=headers, timeout=5.0)


def main() -> None:
    parser = argparse.ArgumentParser(description="Stream live MT5 quotes & bars to VektorFX")
    parser.add_argument("--url", default="http://127.0.0.1:8000", help="VektorFX backend base URL")
    parser.add_argument("--suffix", default="", help="Optional broker symbol suffix (e.g. .m, pro)")
    parser.add_argument("--api-key", default="", help="Optional X-API-Key configured in VektorFX Settings")
    parser.add_argument("--interval", type=float, default=1.5, help="Quote poll interval seconds")
    parser.add_argument("--bars-interval", type=float, default=25.0, help="OHLCV bar sync interval seconds")
    parser.add_argument("--count", type=int, default=280, help="Bars to send per timeframe")
    args = parser.parse_args()

    url = args.url.rstrip("/")
    headers = {"Content-Type": "application/json"}
    if args.api_key:
        headers["X-API-Key"] = args.api_key

    if not mt5.initialize():
        print(f"ERROR: mt5.initialize() failed: {mt5.last_error()}")
        sys.exit(1)

    acct = mt5.account_info()
    meta = {
        "client": "PYTHON_MT5",
        "broker": acct.company if acct else "",
        "account": str(acct.login) if acct else "",
    }
    print(f"Connected to MT5 ({meta['broker']} / {meta['account']}). Streaming {', '.join(BASE_PAIRS)} to {url} ...")

    last_bar_sync = 0.0
    try:
        with httpx.Client() as client:
            while True:
                now = time.time()
                if now - last_bar_sync >= args.bars_interval:
                    push_bars(client, url, headers, args.suffix, args.count, meta)
                    last_bar_sync = now
                push_ticks(client, url, headers, args.suffix, meta)
                time.sleep(args.interval)
    except KeyboardInterrupt:
        print("\nStopped VektorFX MT5 bridge.")
    finally:
        mt5.shutdown()


if __name__ == "__main__":
    main()
