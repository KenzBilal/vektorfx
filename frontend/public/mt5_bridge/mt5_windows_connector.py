"""Windows Python MetaTrader 5 -> VektorFX Live Bridge (Read-Only Signals Connector).

Requirements (on Windows with MetaTrader 5 terminal installed):
    pip install MetaTrader5 httpx

Usage (read-only Investor password strongly recommended):
    set VEKTORFX_BRIDGE_KEY=YOUR_STRONG_SECRET
    python mt5_windows_connector.py --url http://127.0.0.1:8000

Optional explicit login via environment variables (never put passwords in scripts/git):
    set MT5_PASSWORD=YOUR_INVESTOR_PASSWORD
    python mt5_windows_connector.py --url http://127.0.0.1:8000 --login 123456 --server Broker-Demo

Strictly read-only: NEVER places, modifies, or closes orders.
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
    print("Install on Windows with: pip install MetaTrader5 httpx")
    sys.exit(1)

BASE_PAIRS: List[str] = ["AUDUSD", "EURUSD", "GBPUSD", "NZDUSD", "XAUUSD"]
DEFAULT_SUFFIXES: List[str] = ["", "m", ".m", ".r", ".a", "pro", ".pro", "#", ".i", "micro", "_i"]

TF_MAP: Dict[str, int] = {
    "M5": mt5.TIMEFRAME_M5,
    "M15": mt5.TIMEFRAME_M15,
    "H1": mt5.TIMEFRAME_H1,
    "H4": mt5.TIMEFRAME_H4,
    "D1": mt5.TIMEFRAME_D1,
}


def resolve_symbol(base: str, suffix: str, gold_symbol: str = "") -> Optional[str]:
    if base == "XAUUSD" and gold_symbol:
        return gold_symbol if mt5.symbol_select(gold_symbol, True) else None
    candidates = [f"{base}{suffix}"] if suffix else [f"{base}{s}" for s in DEFAULT_SUFFIXES]
    for cand in candidates:
        if mt5.symbol_select(cand, True):
            return cand
    return None


PERIOD_SECONDS = {"M5": 300, "M15": 900, "H1": 3600, "H4": 14400, "D1": 86400}


def push_bars(
    client: httpx.Client,
    url: str,
    headers: Dict[str, str],
    symbol_map: Dict[str, str],
    count: int,
    meta: Dict[str, object],
    utc_offset: int,
    verified_from: int,
) -> bool:
    ok_all = True
    for sym, mt5_sym in symbol_map.items():
        bars_sets = []
        for tf_name, tf_enum in TF_MAP.items():
            rates = mt5.copy_rates_from_pos(mt5_sym, tf_enum, 1, count)
            if rates is None or len(rates) < 30:
                continue
            latest_open = int(time.time()) - PERIOD_SECONDS[tf_name]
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
                if verified_from <= int(r["time"]) - utc_offset <= latest_open
            ]
            if not bars:
                continue
            bars_sets.append(
                {
                    "symbol": sym,
                    "broker_symbol": mt5_sym,
                    "timeframe": tf_name,
                    "server_utc_offset_sec": utc_offset,
                    "bars": bars,
                }
            )
        if bars_sets:
            payload = {**meta, "server_utc_offset_sec": utc_offset, "bars_sets": bars_sets}
            try:
                r = client.post(f"{url}/api/mt5/ingest", json=payload, headers=headers, timeout=15.0)
                if r.status_code != 200:
                    ok_all = False
                    print(f"[ERR] Bars push {sym}: HTTP {r.status_code} {r.text}")
                else:
                    print(f"[SYNC] {sym} ({mt5_sym}): {len(bars_sets)} timeframes synced")
            except Exception as exc:
                ok_all = False
                print(f"[ERR] Bars push {sym}: {exc}")
    return ok_all


def push_ticks(
    client: httpx.Client,
    url: str,
    headers: Dict[str, str],
    symbol_map: Dict[str, str],
    meta: Dict[str, object],
    utc_offset: int,
) -> bool:
    ticks = []
    for sym, mt5_sym in symbol_map.items():
        t = mt5.symbol_info_tick(mt5_sym)
        if t is None or t.bid <= 0 or t.ask <= 0:
            continue
        info = mt5.symbol_info(mt5_sym)
        if info is None:
            continue
        ticks.append(
            {
                "symbol": sym,
                "broker_symbol": mt5_sym,
                "digits": int(info.digits),
                "bid": float(t.bid),
                "ask": float(t.ask),
                "time": int(t.time),
                "volume": int(getattr(t, "volume", 1) or 1),
                "server_utc_offset_sec": utc_offset,
            }
        )
    if not ticks:
        return True
    payload = {**meta, "server_utc_offset_sec": utc_offset, "ticks": ticks}
    try:
        r = client.post(f"{url}/api/mt5/ingest", json=payload, headers=headers, timeout=5.0)
        if r.status_code != 200:
            print(f"[ERR] Tick push HTTP {r.status_code}: {r.text}")
            return False
        return True
    except Exception as exc:
        print(f"[ERR] Tick push failed: {exc}")
        return False


def main() -> None:
    parser = argparse.ArgumentParser(description="Stream live MT5 quotes & bars to VektorFX (read-only)")
    parser.add_argument("--url", default="http://127.0.0.1:8000", help="VektorFX backend base URL")
    parser.add_argument("--gold-symbol", default="", help="Exact verified spot XAUUSD alias, e.g. GOLD#")
    parser.add_argument("--suffix", default="", help="Optional broker symbol suffix (e.g. .m, pro)")
    parser.add_argument(
        "--api-key",
        default=os.environ.get("VEKTORFX_BRIDGE_KEY", ""),
        help="Bridge X-API-Key (defaults to VEKTORFX_BRIDGE_KEY env var)",
    )
    parser.add_argument("--login", type=int, default=int(os.environ.get("MT5_LOGIN", "0") or 0), help="Optional MT5 login")
    parser.add_argument("--server", default=os.environ.get("MT5_SERVER", ""), help="Optional MT5 server name")
    parser.add_argument("--utc-offset", type=int, default=0, help="Explicit seconds to subtract from non-UTC timestamps")
    parser.add_argument("--verified-from", type=int, default=0, help="Earliest verified Unix UTC second for that offset")
    parser.add_argument("--interval", type=float, default=2.0, help="Quote poll interval seconds")
    parser.add_argument("--bars-interval", type=float, default=30.0, help="OHLCV bar sync interval seconds")
    parser.add_argument("--count", type=int, default=350, help="Bars per timeframe (>=260 recommended)")
    args = parser.parse_args()

    if abs(args.utc_offset) > 50400 or (args.utc_offset and not 1_000_000_000 < args.verified_from <= time.time()):
        parser.error("Non-UTC timestamps require a verified offset within 14h and --verified-from")
    url = args.url.rstrip("/")
    headers = {"Content-Type": "application/json"}
    if args.api_key:
        headers["X-API-Key"] = args.api_key
    elif not ("127.0.0.1" in url or "localhost" in url):
        print("ERROR: --api-key (or VEKTORFX_BRIDGE_KEY) is required when streaming to a non-local backend.")
        sys.exit(1)

    password = os.environ.get("MT5_PASSWORD", "")
    init_kwargs: Dict[str, object] = {}
    if args.login and args.server and password:
        init_kwargs = {"login": args.login, "server": args.server, "password": password}

    if not mt5.initialize(**init_kwargs):
        print(f"ERROR: mt5.initialize() failed: {mt5.last_error()}")
        sys.exit(1)

    if args.login and args.server and password and not mt5.login(args.login, password=password, server=args.server):
        print(f"ERROR: mt5.login() failed: {mt5.last_error()}")
        mt5.shutdown()
        sys.exit(1)

    acct = mt5.account_info()
    meta: Dict[str, object] = {
        "client": "PYTHON_MT5",
        "broker": acct.company if acct else "",
        "account": str(acct.login) if acct else "",
    }

    symbol_map: Dict[str, str] = {}
    for sym in BASE_PAIRS:
        found = resolve_symbol(sym, args.suffix, args.gold_symbol)
        if found:
            symbol_map[sym] = found
        else:
            print(f"[WARN] Symbol '{sym}' not found in MT5 Market Watch (try --suffix).")

    if not symbol_map:
        print("ERROR: None of the 5 tracked pairs could be selected in MT5.")
        mt5.shutdown()
        sys.exit(1)

    # Native UTC timestamps pass through. An idle tick cannot establish an
    # offset, and a current offset cannot establish historical DST boundaries.
    utc_offset = args.utc_offset
    print(
        f"Connected to MT5 ({meta['broker']} / {meta['account']}). "
        f"Mapped {symbol_map} (UTC offset={utc_offset}s) -> {url} (read-only)..."
    )

    last_bar_sync = 0.0
    fail_streak = 0
    try:
        with httpx.Client() as client:
            while True:
                now = time.time()
                ok = True
                if now - last_bar_sync >= args.bars_interval:
                    ok = push_bars(client, url, headers, symbol_map, args.count, meta, utc_offset, args.verified_from) and ok
                    if ok:
                        last_bar_sync = now
                ok = push_ticks(client, url, headers, symbol_map, meta, utc_offset) and ok
                if ok:
                    fail_streak = 0
                    time.sleep(args.interval)
                else:
                    fail_streak = min(fail_streak + 1, 6)
                    backoff = min(30.0, args.interval * (2 ** fail_streak))
                    print(f"[RETRY] Backing off {backoff:.1f}s (streak={fail_streak})")
                    time.sleep(backoff)
    except KeyboardInterrupt:
        print("\nStopped VektorFX MT5 bridge.")
    finally:
        mt5.shutdown()


if __name__ == "__main__":
    main()
