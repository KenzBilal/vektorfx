"""Windows Python MetaTrader 5 -> VektorFX Live Bridge (Read-Only Signals Connector).

Requirements (on Windows with MetaTrader 5 terminal installed):
    pip install MetaTrader5 httpx

Usage (option A - reuse whichever account is already logged into MT5):
    python mt5_windows_connector.py --url http://127.0.0.1:8000

Usage (option B - explicitly log into a demo/investor account using env var for password):
    set MT5_PASSWORD=YOUR_INVESTOR_PASSWORD
    python mt5_windows_connector.py --url http://127.0.0.1:8000 --login 5060863702 --server MetaQuotes-Demo

Security note:
    Prefer the read-only Investor password and keep MT5_PASSWORD out of git/scripts.
    Never places or modifies trades: strictly streams quotes & OHLCV bars for the 5 tracked pairs.
"""

from __future__ import annotations

import argparse
import os
import sys
import time
from typing import Dict, List, Optional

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


def resolve_symbol(base: str, suffix: str) -> Optional[str]:
    candidates = [f"{base}{suffix}"] if suffix else [base, f"{base}m", f"{base}.r", f"{base}.a", f"{base}pro", f"{base}#"]
    for cand in candidates:
        if mt5.symbol_select(cand, True):
            return cand
    return None


def push_bars(
    client: httpx.Client,
    url: str,
    headers: Dict[str, str],
    symbol_map: Dict[str, str],
    count: int,
    meta: Dict[str, str],
) -> None:
    for sym, mt5_sym in symbol_map.items():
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
            try:
                r = client.post(f"{url}/api/mt5/ingest", json=payload, headers=headers, timeout=15.0)
                if r.status_code != 200:
                    print(f"[ERR] Bars push {sym}: HTTP {r.status_code} {r.text}")
                else:
                    print(f"[SYNC] {sym} ({mt5_sym}): {len(bars_sets)} timeframes synced")
            except Exception as exc:
                print(f"[ERR] Bars push {sym}: {exc}")


def push_ticks(
    client: httpx.Client,
    url: str,
    headers: Dict[str, str],
    symbol_map: Dict[str, str],
    meta: Dict[str, str],
) -> None:
    ticks = []
    for sym, mt5_sym in symbol_map.items():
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
        try:
            client.post(f"{url}/api/mt5/ingest", json=payload, headers=headers, timeout=5.0)
        except Exception as exc:
            print(f"[ERR] Tick push failed: {exc}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Stream live MT5 quotes & bars to VektorFX")
    parser.add_argument("--url", default="http://127.0.0.1:8000", help="VektorFX backend base URL")
    parser.add_argument("--suffix", default="", help="Optional broker symbol suffix (e.g. .m, pro)")
    parser.add_argument("--api-key", default="", help="Optional X-API-Key configured in VektorFX Settings")
    parser.add_argument("--login", type=int, default=int(os.environ.get("MT5_LOGIN", "0") or 0), help="Optional MT5 account login")
    parser.add_argument("--server", default=os.environ.get("MT5_SERVER", ""), help="Optional MT5 broker server name")
    parser.add_argument("--interval", type=float, default=1.5, help="Quote poll interval seconds")
    parser.add_argument("--bars-interval", type=float, default=25.0, help="OHLCV bar sync interval seconds")
    parser.add_argument("--count", type=int, default=280, help="Bars to send per timeframe")
    args = parser.parse_args()

    url = args.url.rstrip("/")
    headers = {"Content-Type": "application/json"}
    if args.api_key:
        headers["X-API-Key"] = args.api_key

    password = os.environ.get("MT5_PASSWORD", "")
    init_kwargs: Dict[str, object] = {}
    if args.login and args.server and password:
        init_kwargs = {"login": args.login, "server": args.server, "password": password}

    if not mt5.initialize(**init_kwargs):
        print(f"ERROR: mt5.initialize() failed: {mt5.last_error()}")
        print("Make sure MetaTrader 5 terminal is installed and open on this Windows machine.")
        sys.exit(1)

    if args.login and args.server and password and not mt5.login(args.login, password=password, server=args.server):
        print(f"ERROR: mt5.login() failed: {mt5.last_error()}")
        mt5.shutdown()
        sys.exit(1)

    acct = mt5.account_info()
    meta = {
        "client": "PYTHON_MT5",
        "broker": acct.company if acct else "",
        "account": str(acct.login) if acct else "",
    }

    symbol_map: Dict[str, str] = {}
    for sym in BASE_PAIRS:
        found = resolve_symbol(sym, args.suffix)
        if found:
            symbol_map[sym] = found
        else:
            print(f"[WARN] Symbol '{sym}' not found in MT5 Market Watch (try --suffix).")

    if not symbol_map:
        print("ERROR: None of the 5 tracked pairs could be selected in MT5.")
        mt5.shutdown()
        sys.exit(1)

    print(
        f"Connected to MT5 ({meta['broker']} / {meta['account']}). "
        f"Streaming {symbol_map} -> {url} (read-only)..."
    )

    last_bar_sync = 0.0
    try:
        with httpx.Client() as client:
            # Automatically switch backend to MT5 mode if open
            try:
                client.post(f"{url}/api/settings", json={"data_mode": "MT5"}, headers=headers, timeout=5.0)
            except Exception:
                pass
            while True:
                now = time.time()
                if now - last_bar_sync >= args.bars_interval:
                    push_bars(client, url, headers, symbol_map, args.count, meta)
                    last_bar_sync = now
                push_ticks(client, url, headers, symbol_map, meta)
                time.sleep(args.interval)
    except KeyboardInterrupt:
        print("\nStopped VektorFX MT5 bridge.")
    finally:
        mt5.shutdown()


if __name__ == "__main__":
    main()
