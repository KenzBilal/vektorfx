"""Unified market data hub with strict source separation, validation, UTC normalization, and persistence.

Guarantees:
- Never silently falls back to synthetic DEMO bars when data_mode is MT5 or MARKET.
- Explicit freshness telemetry: is_live, is_stale, market_closed, last_quote_at, last_candle_at.
- Safe epoch conversion on pandas 2.x and 3.x (never assumes datetime64[ns]).
- Validates OHLC consistency, finite values, positive prices, duplicates, and ordering.
- Persists MT5 & CSV bars to SQLite so restarts do not wipe synced history.
"""

from __future__ import annotations

import datetime as dt_mod
import io
import logging
import math
import random
import secrets
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import pandas as pd

from . import config
from .config import PAIRS, PAIR_SPECS, TIMEFRAMES, TIMEFRAME_SECONDS, YAHOO_TIMEFRAME_MAP
from .database import delete_persisted_bars, load_persisted_bars, persist_bars

logger = logging.getLogger("vektorfx.market_data")

EPOCH_UTC = pd.Timestamp("1970-01-01T00:00:00Z")


def to_unix_seconds(series: pd.Series) -> pd.Series:
    """Convert any UTC pandas datetime Series safely to int64 Unix seconds (pandas 2.x & 3.x safe)."""
    dt_utc = pd.to_datetime(series, utc=True, errors="coerce")
    # Subtract epoch timestamp explicitly so [s], [ms], [us], and [ns] dtypes all yield exact seconds.
    secs = (dt_utc - EPOCH_UTC).dt.total_seconds()
    return secs


def is_fx_market_closed_utc(ts: Optional[float] = None) -> bool:
    """Approximate standard FX/Gold weekend closure (Fri 22:00 UTC to Sun 22:00 UTC)."""
    now = dt_mod.datetime.fromtimestamp(ts if ts is not None else time.time(), tz=dt_mod.timezone.utc)
    wd = now.weekday()  # Mon=0 .. Sun=6
    hour = now.hour + now.minute / 60.0
    if wd == 5:  # Saturday
        return True
    if wd == 4 and hour >= 22.0:  # Friday after NY close
        return True
    if wd == 6 and hour < 22.0:  # Sunday before Sydney open
        return True
    return False


def validate_ohlcv_rows(
    df: pd.DataFrame, symbol: str, min_rows: int = 1
) -> Tuple[pd.DataFrame, Dict[str, int]]:
    """Validates OHLCV rows, drops invalid/duplicate rows, sorts chronologically."""
    spec = PAIR_SPECS[symbol]
    stats = {
        "input_rows": int(len(df)),
        "dropped_invalid": 0,
        "dropped_duplicates": 0,
    }
    if df.empty:
        if min_rows > 0:
            raise ValueError("No OHLCV rows found.")
        return df, stats

    work = df.copy()
    for col in ("time", "open", "high", "low", "close", "volume"):
        work[col] = pd.to_numeric(work[col], errors="coerce")

    finite_mask = np.isfinite(work[["time", "open", "high", "low", "close", "volume"]]).all(axis=1)
    positive_mask = (
        (work["time"] > 1_000_000_000)  # reject 1970 / corrupted epochs (post-Sep 2001)
        & (work["time"] < 4_102_444_800)  # before year 2100
        & (work["open"] > 0)
        & (work["high"] > 0)
        & (work["low"] > 0)
        & (work["close"] > 0)
        & (work["volume"] >= 0)
    )
    ohlc_mask = (
        (work["high"] >= work["low"])
        & (work["high"] >= np.maximum(work["open"], work["close"]) - spec.point_size * 0.5)
        & (work["low"] <= np.minimum(work["open"], work["close"]) + spec.point_size * 0.5)
    )

    valid_mask = finite_mask & positive_mask & ohlc_mask
    stats["dropped_invalid"] = int((~valid_mask).sum())
    work = work.loc[valid_mask].copy()

    # Clamp micro rounding tolerance so high >= max(o,c) and low <= min(o,c) strictly
    work["high"] = np.maximum.reduce([work["high"], work["open"], work["close"]]).round(spec.digits)
    work["low"] = np.minimum.reduce([work["low"], work["open"], work["close"]]).round(spec.digits)
    work["open"] = work["open"].round(spec.digits)
    work["close"] = work["close"].round(spec.digits)
    work["time"] = work["time"].astype("int64")
    work["volume"] = work["volume"].astype("int64")

    before_dedup = len(work)
    work = work.drop_duplicates(subset=["time"], keep="last").sort_values("time").reset_index(drop=True)
    stats["dropped_duplicates"] = int(before_dedup - len(work))

    if len(work) < min_rows:
        raise ValueError(
            f"Only {len(work)} valid OHLCV rows after validation (minimum {min_rows} required; "
            f"dropped {stats['dropped_invalid']} invalid, {stats['dropped_duplicates']} duplicate)."
        )
    return work[["time", "open", "high", "low", "close", "volume"]], stats


def check_timeframe_cadence(df: pd.DataFrame, timeframe: str) -> Dict[str, Any]:
    """Reports median bar spacing vs expected timeframe duration (catches wrong TF CSV uploads)."""
    if len(df) < 3:
        return {"expected_sec": TIMEFRAME_SECONDS[timeframe], "median_gap_sec": None, "mismatch": False}
    diffs = np.diff(df["time"].astype("int64").values)
    diffs = diffs[diffs > 0]
    if len(diffs) == 0:
        return {"expected_sec": TIMEFRAME_SECONDS[timeframe], "median_gap_sec": None, "mismatch": False}
    med = float(np.median(diffs))
    expected = float(TIMEFRAME_SECONDS[timeframe])
    ratio = med / expected
    mismatch = ratio < 0.5 or ratio > 2.2
    return {
        "expected_sec": int(expected),
        "median_gap_sec": round(med, 1),
        "mismatch": bool(mismatch),
    }


def is_bar_closed(bar_time: int, timeframe: str, now_ts: Optional[float] = None) -> bool:
    now = now_ts if now_ts is not None else time.time()
    return (int(bar_time) + TIMEFRAME_SECONDS[timeframe]) <= now


class MarketDataHub:
    """Thread-safe OHLCV + tick store strictly scoped to the 5 requested pairs."""

    def __init__(self, demo_seed: Optional[int] = None, restore_from_db: bool = True) -> None:
        self._lock = threading.RLock()
        self.data_mode: str = "DEMO"  # "DEMO" | "MARKET" | "MT5"

        self._demo_bars: Dict[str, Dict[str, pd.DataFrame]] = {}
        self._market_bars: Dict[str, Dict[str, pd.DataFrame]] = {}
        self._market_fetched_at: Dict[Tuple[str, str], float] = {}
        self._market_errors: Dict[Tuple[str, str], str] = {}
        self._mt5_bars: Dict[str, Dict[str, pd.DataFrame]] = {}
        self._mt5_broker_symbols: Dict[str, str] = {}
        self._csv_bars: Dict[str, Dict[str, pd.DataFrame]] = {}
        self._csv_meta: Dict[Tuple[str, str], Dict[str, Any]] = {}

        self._quotes: Dict[str, Dict[str, Any]] = {}
        self._mt5_quotes: Dict[str, Dict[str, Any]] = {}
        self._mt5_last_seen: Optional[float] = None
        self._mt5_tick_count: int = 0
        self._mt5_bar_count: int = 0
        self._mt5_account_label: str = ""
        self._mt5_broker: str = ""
        self._mt5_source_client: str = ""
        self._mt5_utc_offset_sec: int = 0

        # Non-identical entropy seed per instance unless explicitly provided (for deterministic tests)
        self._demo_seed = demo_seed if demo_seed is not None else secrets.randbits(32)
        self._rng = random.Random(self._demo_seed)
        self._trend_bias: Dict[str, float] = {
            sym: self._rng.uniform(-1, 1) * PAIR_SPECS[sym].base_volatility_h1 * 0.12
            for sym in PAIRS
        }
        self._regime_counter: int = 0

        self._init_demo_universe()
        if restore_from_db:
            self._restore_persisted()

    def _restore_persisted(self) -> None:
        try:
            grouped: Dict[Tuple[str, str, str], List[Dict[str, Any]]] = {}
            broker_syms: Dict[str, str] = {}
            for row in load_persisted_bars():
                key = (row["source"], row["symbol"], row["timeframe"])
                grouped.setdefault(key, []).append(row)
                if row["source"] == "MT5" and row.get("broker_symbol"):
                    broker_syms[row["symbol"]] = row["broker_symbol"]
            with self._lock:
                for (src, sym, tf), rows in grouped.items():
                    if sym not in PAIR_SPECS or tf not in TIMEFRAMES:
                        continue
                    df = pd.DataFrame(rows)[["time", "open", "high", "low", "close", "volume"]]
                    if src == "MT5":
                        self._mt5_bars.setdefault(sym, {})[tf] = df.sort_values("time").reset_index(drop=True)
                        if sym in broker_syms:
                            self._mt5_broker_symbols[sym] = broker_syms[sym]
                    elif src == "CSV":
                        self._csv_bars.setdefault(sym, {})[tf] = df.sort_values("time").reset_index(drop=True)
                        self._csv_meta[(sym, tf)] = {
                            "rows": int(len(df)),
                            "last_time": int(df.iloc[-1]["time"]),
                            "restored": True,
                        }
        except Exception as exc:
            logger.warning("Could not restore persisted bars from SQLite: %s", exc)

    # ------------------------------------------------------------------
    # Synthetic DEMO simulation (clearly labeled; never substituted for live)
    # ------------------------------------------------------------------
    def _init_demo_universe(self) -> None:
        now = int(time.time())
        base_rng = np.random.default_rng(self._demo_seed)
        for sym in PAIRS:
            spec = PAIR_SPECS[sym]
            self._demo_bars[sym] = {}
            for tf in TIMEFRAMES:
                sym_seed = int(base_rng.integers(0, 2**31 - 1))
                df = self._generate_synthetic_series(sym, tf, count=340, end_ts=now, seed=sym_seed)
                self._demo_bars[sym][tf] = df

            anchor = float(self._demo_bars[sym]["M5"].iloc[-1]["close"])
            for tf in ["M15", "H1", "H4", "D1"]:
                df = self._demo_bars[sym][tf]
                ratio = anchor / max(float(df.iloc[-1]["close"]), 1e-9)
                for col in ("open", "high", "low", "close"):
                    df[col] = (df[col] * ratio).round(spec.digits)
                self._demo_bars[sym][tf] = df

            half_spread = (spec.base_spread_pips * spec.pip_size) / 2.0
            prev_day_close = float(self._demo_bars[sym]["D1"].iloc[-2]["close"])
            change_pct = ((anchor - prev_day_close) / max(prev_day_close, 1e-9)) * 100.0
            self._quotes[sym] = {
                "symbol": sym,
                "bid": round(anchor - half_spread, spec.digits),
                "ask": round(anchor + half_spread, spec.digits),
                "mid": round(anchor, spec.digits),
                "spread_pips": round(spec.base_spread_pips, 1),
                "change_pct": round(change_pct, 3),
                "high_24h": round(float(self._demo_bars[sym]["H1"].tail(24)["high"].max()), spec.digits),
                "low_24h": round(float(self._demo_bars[sym]["H1"].tail(24)["low"].min()), spec.digits),
                "updated_at": now,
                "source": "DEMO",
                "is_synthetic": True,
                "is_stale": False,
                "market_closed": is_fx_market_closed_utc(now),
            }

    def _generate_synthetic_series(
        self, symbol: str, tf: str, count: int, end_ts: int, seed: int
    ) -> pd.DataFrame:
        spec = PAIR_SPECS[symbol]
        tf_sec = TIMEFRAME_SECONDS[tf]
        aligned_end = (end_ts // tf_sec) * tf_sec
        start_ts = aligned_end - (count - 1) * tf_sec
        sigma = spec.base_volatility_h1 * math.sqrt(tf_sec / 3600.0)
        rng = np.random.default_rng(seed)

        prices = [spec.base_price * (1.0 + rng.normal(0, sigma * 4.5))]
        drift = 0.0
        for i in range(1, count):
            if i % 38 == 0:
                drift = float(rng.choice([-1.0, 0.0, 1.0])) * sigma * float(rng.uniform(0.18, 0.45))
            shock = float(rng.normal(0, sigma))
            if rng.random() < 0.045:
                shock *= float(rng.uniform(1.8, 2.7))
            next_p = prices[-1] * math.exp(drift + shock)
            pull = math.log(spec.base_price / max(next_p, 1e-9)) * 0.012
            prices.append(next_p * math.exp(pull))

        rows = []
        for i in range(count):
            ts = start_ts + i * tf_sec
            o = prices[i - 1] if i > 0 else prices[0] * (1.0 + float(rng.normal(0, sigma * 0.35)))
            c = prices[i]
            body = abs(c - o)
            w_up = abs(float(rng.normal(0, sigma * 0.42))) * c + body * float(rng.uniform(0.05, 0.45))
            w_dn = abs(float(rng.normal(0, sigma * 0.42))) * c + body * float(rng.uniform(0.05, 0.45))
            h = max(o, c) + w_up
            l = min(o, c) - w_dn
            hour = (ts % 86400) // 3600
            sess_mult = 1.65 if 12 <= hour <= 16 else (1.25 if 7 <= hour <= 20 else 0.7)
            vol = int(max(40, (float(rng.gamma(3.0, 45.0)) * (1.0 + body / max(c * sigma, 1e-9))) * sess_mult))
            rows.append(
                {
                    "time": int(ts),
                    "open": round(float(o), spec.digits),
                    "high": round(float(h), spec.digits),
                    "low": round(float(l), spec.digits),
                    "close": round(float(c), spec.digits),
                    "volume": vol,
                }
            )
        return pd.DataFrame(rows)

    def advance_demo_tick(self) -> Dict[str, Dict[str, Any]]:
        now = int(time.time())
        updates: Dict[str, Dict[str, Any]] = {}
        with self._lock:
            self._regime_counter += 1
            if self._regime_counter % 45 == 0:
                for sym in PAIRS:
                    spec = PAIR_SPECS[sym]
                    self._trend_bias[sym] = self._rng.uniform(-1, 1) * spec.base_volatility_h1 * 0.08

            usd_factor = self._rng.gauss(0, 1.0) * 0.55
            for sym in PAIRS:
                spec = PAIR_SPECS[sym]
                q = self._quotes[sym]
                last_mid = float(q["mid"])
                idio = self._rng.gauss(0, 1.0) * 0.85
                step_sigma = spec.base_volatility_h1 * 0.085
                drift = self._trend_bias[sym] * 0.14
                corr = 0.60 if sym != "XAUUSD" else 0.35
                ret = drift + (usd_factor * corr + idio * (1 - corr * 0.4)) * step_sigma
                new_mid = max(spec.pip_size * 10, last_mid * math.exp(ret))
                dev = (new_mid - spec.base_price) / spec.base_price
                if abs(dev) > 0.12:
                    new_mid *= math.exp(-dev * 0.02)

                spread_pips = max(0.3, round(spec.base_spread_pips + self._rng.uniform(-0.15, 0.25), 1))
                half_spread = (spread_pips * spec.pip_size) / 2.0

                for tf in TIMEFRAMES:
                    df = self._demo_bars[sym][tf]
                    tf_sec = TIMEFRAME_SECONDS[tf]
                    bucket = (now // tf_sec) * tf_sec
                    last_time = int(df.iloc[-1]["time"])
                    if bucket > last_time:
                        new_row = pd.DataFrame(
                            [
                                {
                                    "time": bucket,
                                    "open": round(last_mid, spec.digits),
                                    "high": round(max(last_mid, new_mid), spec.digits),
                                    "low": round(min(last_mid, new_mid), spec.digits),
                                    "close": round(new_mid, spec.digits),
                                    "volume": self._rng.randint(8, 30),
                                }
                            ]
                        )
                        self._demo_bars[sym][tf] = pd.concat([df, new_row], ignore_index=True).tail(450).reset_index(drop=True)
                    else:
                        idx = df.index[-1]
                        df.at[idx, "close"] = round(new_mid, spec.digits)
                        if new_mid > float(df.at[idx, "high"]):
                            df.at[idx, "high"] = round(new_mid, spec.digits)
                        if new_mid < float(df.at[idx, "low"]):
                            df.at[idx, "low"] = round(new_mid, spec.digits)
                        df.at[idx, "volume"] = int(df.at[idx, "volume"]) + self._rng.randint(1, 5)

                prev_day_close = float(self._demo_bars[sym]["D1"].iloc[-2]["close"])
                quote = {
                    "symbol": sym,
                    "bid": round(new_mid - half_spread, spec.digits),
                    "ask": round(new_mid + half_spread, spec.digits),
                    "mid": round(new_mid, spec.digits),
                    "spread_pips": spread_pips,
                    "change_pct": round(((new_mid - prev_day_close) / max(prev_day_close, 1e-9)) * 100.0, 3),
                    "high_24h": round(float(self._demo_bars[sym]["H1"].tail(24)["high"].max()), spec.digits),
                    "low_24h": round(float(self._demo_bars[sym]["H1"].tail(24)["low"].min()), spec.digits),
                    "updated_at": now,
                    "source": "DEMO",
                    "is_synthetic": True,
                    "is_stale": False,
                    "market_closed": is_fx_market_closed_utc(now),
                }
                self._quotes[sym] = quote
                updates[sym] = quote
        return updates

    # ------------------------------------------------------------------
    # MT5 Live Bridge Ingestion (UTC normalized, validated, persisted)
    # ------------------------------------------------------------------
    def _normalize_mt5_time(self, raw_ts: int, server_utc_offset_sec: Optional[int]) -> int:
        offset = self._mt5_utc_offset_sec if server_utc_offset_sec is None else int(server_utc_offset_sec)
        # Subtract broker server offset from UTC (e.g. UTC+2 server => -7200)
        return int(raw_ts) - offset

    def ingest_mt5_tick(self, payload: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        sym = str(payload.get("symbol", "")).upper().strip()
        if sym not in PAIR_SPECS:
            return None
        spec = PAIR_SPECS[sym]
        bid = float(payload["bid"])
        ask = float(payload["ask"])
        if not (math.isfinite(bid) and math.isfinite(ask)) or bid <= 0 or ask <= 0 or ask < bid:
            raise ValueError(f"Invalid tick prices for {sym}: bid={bid}, ask={ask}")

        offset_in = payload.get("server_utc_offset_sec")
        if offset_in is not None:
            offset_val = int(offset_in)
            if abs(offset_val) > 14 * 3600:
                raise ValueError("Invalid server_utc_offset_sec (must be within ±14h).")
        else:
            offset_val = None

        raw_ts = int(payload.get("time") or time.time())
        ts_utc = self._normalize_mt5_time(raw_ts, offset_val)
        now = time.time()
        mid = (bid + ask) / 2.0
        spread_pips = round((ask - bid) / spec.pip_size, 1)

        with self._lock:
            if offset_val is not None:
                self._mt5_utc_offset_sec = offset_val
            self._mt5_last_seen = now
            self._mt5_tick_count += 1
            if payload.get("broker"):
                self._mt5_broker = str(payload["broker"])[:80]
            if payload.get("account"):
                self._mt5_account_label = str(payload["account"])[:40]
            if payload.get("client"):
                self._mt5_source_client = str(payload["client"])[:40]
            if payload.get("broker_symbol"):
                self._mt5_broker_symbols[sym] = str(payload["broker_symbol"])[:40]

            prev_q = self._mt5_quotes.get(sym)
            # Ignore stale out-of-order ticks older than last seen tick timestamp
            if prev_q and ts_utc < int(prev_q.get("updated_at", 0)):
                return dict(prev_q)

            prev_day_close = prev_q.get("prev_day_close", mid) if prev_q else mid
            mt5_d1 = self._mt5_bars.get(sym, {}).get("D1")
            if mt5_d1 is not None and len(mt5_d1) >= 2:
                prev_day_close = float(mt5_d1.iloc[-2]["close"])

            mt5_h1 = self._mt5_bars.get(sym, {}).get("H1")
            h24 = float(mt5_h1.tail(24)["high"].max()) if mt5_h1 is not None and len(mt5_h1) else mid
            l24 = float(mt5_h1.tail(24)["low"].min()) if mt5_h1 is not None and len(mt5_h1) else mid

            quote = {
                "symbol": sym,
                "broker_symbol": self._mt5_broker_symbols.get(sym, sym),
                "bid": round(bid, spec.digits),
                "ask": round(ask, spec.digits),
                "mid": round(mid, spec.digits),
                "spread_pips": max(0.0, spread_pips),
                "change_pct": round(((mid - prev_day_close) / max(prev_day_close, 1e-9)) * 100.0, 3),
                "high_24h": round(max(h24, mid), spec.digits),
                "low_24h": round(min(l24, mid), spec.digits),
                "updated_at": ts_utc,
                "received_at": int(now),
                "source": "MT5",
                "is_synthetic": False,
                "is_stale": False,
                "market_closed": is_fx_market_closed_utc(now),
                "prev_day_close": prev_day_close,
            }
            self._mt5_quotes[sym] = quote

            for tf, df in self._mt5_bars.get(sym, {}).items():
                if df is None or df.empty:
                    continue
                tf_sec = TIMEFRAME_SECONDS[tf]
                bucket = (ts_utc // tf_sec) * tf_sec
                last_time = int(df.iloc[-1]["time"])
                if bucket > last_time:
                    new_row = pd.DataFrame(
                        [
                            {
                                "time": bucket,
                                "open": round(mid, spec.digits),
                                "high": round(mid, spec.digits),
                                "low": round(mid, spec.digits),
                                "close": round(mid, spec.digits),
                                "volume": int(max(0, int(payload.get("volume", 1) or 1))),
                            }
                        ]
                    )
                    self._mt5_bars[sym][tf] = pd.concat([df, new_row], ignore_index=True).tail(2500).reset_index(drop=True)
                elif bucket == last_time:
                    idx = df.index[-1]
                    df.at[idx, "close"] = round(mid, spec.digits)
                    df.at[idx, "high"] = round(max(float(df.at[idx, "high"]), mid), spec.digits)
                    df.at[idx, "low"] = round(min(float(df.at[idx, "low"]), mid), spec.digits)
                    df.at[idx, "volume"] = int(df.at[idx, "volume"]) + max(0, int(payload.get("volume", 1) or 1))
            return {k: v for k, v in quote.items() if k != "prev_day_close"}

    def ingest_mt5_bars(
        self,
        symbol: str,
        timeframe: str,
        bars: List[Dict[str, Any]],
        meta: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        sym = symbol.upper().strip()
        tf = timeframe.upper().strip()
        if sym not in PAIR_SPECS or tf not in TIMEFRAMES or not bars:
            raise ValueError("Invalid symbol, timeframe, or empty bars array.")

        offset_in = meta.get("server_utc_offset_sec") if meta else None
        if offset_in is not None:
            offset_val = int(offset_in)
            if abs(offset_val) > 14 * 3600:
                raise ValueError("Invalid server_utc_offset_sec (must be within ±14h).")
        else:
            offset_val = None

        raw_rows = []
        for b in bars:
            t_raw = int(b["time"])
            t_utc = self._normalize_mt5_time(t_raw, offset_val)
            raw_rows.append(
                {
                    "time": t_utc,
                    "open": b["open"],
                    "high": b["high"],
                    "low": b["low"],
                    "close": b["close"],
                    "volume": b.get("volume", b.get("tick_volume", 0)) or 0,
                }
            )
        new_df, stats = validate_ohlcv_rows(pd.DataFrame(raw_rows), sym, min_rows=1)
        broker_sym = str((meta or {}).get("broker_symbol") or sym)[:40]

        with self._lock:
            if offset_val is not None:
                self._mt5_utc_offset_sec = offset_val
            self._mt5_last_seen = time.time()
            self._mt5_bar_count += len(new_df)
            if meta:
                if meta.get("broker"):
                    self._mt5_broker = str(meta["broker"])[:80]
                if meta.get("account"):
                    self._mt5_account_label = str(meta["account"])[:40]
                if meta.get("client"):
                    self._mt5_source_client = str(meta["client"])[:40]
            self._mt5_broker_symbols[sym] = broker_sym

            existing = self._mt5_bars.setdefault(sym, {}).get(tf)
            if existing is not None and not existing.empty:
                merged = (
                    pd.concat([existing, new_df], ignore_index=True)
                    .drop_duplicates(subset=["time"], keep="last")
                    .sort_values("time")
                    .tail(2500)
                    .reset_index(drop=True)
                )
            else:
                merged = new_df.tail(2500).reset_index(drop=True)
            self._mt5_bars[sym][tf] = merged

            if sym not in self._mt5_quotes and not merged.empty:
                last = merged.iloc[-1]
                spec = PAIR_SPECS[sym]
                mid = float(last["close"])
                half = (spec.base_spread_pips * spec.pip_size) / 2.0
                self._mt5_quotes[sym] = {
                    "symbol": sym,
                    "broker_symbol": broker_sym,
                    "bid": round(mid - half, spec.digits),
                    "ask": round(mid + half, spec.digits),
                    "mid": round(mid, spec.digits),
                    "spread_pips": spec.base_spread_pips,
                    "change_pct": 0.0,
                    "high_24h": round(float(merged.tail(24)["high"].max()), spec.digits),
                    "low_24h": round(float(merged.tail(24)["low"].min()), spec.digits),
                    "updated_at": int(last["time"]),
                    "received_at": int(time.time()),
                    "source": "MT5",
                    "is_synthetic": False,
                    "is_stale": True,
                    "market_closed": is_fx_market_closed_utc(),
                }

        try:
            persist_bars("MT5", sym, tf, new_df, broker_symbol=broker_sym)
        except Exception as exc:
            logger.warning("Failed persisting MT5 bars (%s %s): %s", sym, tf, exc)

        return {"ingested": int(len(new_df)), "stats": stats, "broker_symbol": broker_sym}

    # ------------------------------------------------------------------
    # Public delayed third-party market feed (yfinance) — explicitly marked proxy
    # ------------------------------------------------------------------
    def _fetch_market_feed(self, symbol: str, timeframe: str) -> Optional[pd.DataFrame]:
        cache_key = (symbol, timeframe)
        now = time.time()
        with self._lock:
            last_fetch = self._market_fetched_at.get(cache_key, 0.0)
            cached = self._market_bars.get(symbol, {}).get(timeframe)
            if cached is not None and not cached.empty and (now - last_fetch) < 120:
                return cached.copy()

        try:
            import yfinance as yf  # type: ignore

            spec = PAIR_SPECS[symbol]
            cfg = YAHOO_TIMEFRAME_MAP[timeframe]
            hist = yf.Ticker(spec.yahoo_ticker).history(
                period=cfg["period"], interval=cfg["interval"], auto_adjust=False
            )
            if hist is None or hist.empty:
                with self._lock:
                    self._market_errors[cache_key] = f"Yahoo Finance returned empty data for {spec.yahoo_ticker}."
                return None

            hist = hist.reset_index()
            dt_col = "Datetime" if "Datetime" in hist.columns else "Date"
            times = to_unix_seconds(hist[dt_col])
            raw_df = pd.DataFrame(
                {
                    "time": times,
                    "open": hist["Open"],
                    "high": hist["High"],
                    "low": hist["Low"],
                    "close": hist["Close"],
                    "volume": hist["Volume"].fillna(0),
                }
            )
            df, _ = validate_ohlcv_rows(raw_df, symbol, min_rows=30)

            if timeframe == "H4" and not df.empty:
                df["bucket"] = (df["time"] // 14400) * 14400
                df = (
                    df.groupby("bucket", as_index=False)
                    .agg(
                        open=("open", "first"),
                        high=("high", "max"),
                        low=("low", "min"),
                        close=("close", "last"),
                        volume=("volume", "sum"),
                    )
                    .rename(columns={"bucket": "time"})
                )

            df = df.tail(1500).reset_index(drop=True)
            with self._lock:
                self._market_bars.setdefault(symbol, {})[timeframe] = df
                self._market_fetched_at[cache_key] = now
                self._market_errors.pop(cache_key, None)
            return df.copy()
        except Exception as exc:
            logger.warning("Market feed fetch failed (%s %s): %s", symbol, timeframe, exc)
            with self._lock:
                self._market_errors[cache_key] = str(exc)
            return None

    # ------------------------------------------------------------------
    # CSV Import (strict validation + persisted)
    # ------------------------------------------------------------------
    def ingest_csv(self, symbol: str, timeframe: str, raw_bytes: bytes) -> Dict[str, Any]:
        sym = symbol.upper().strip()
        tf = timeframe.upper().strip()
        if sym not in PAIR_SPECS:
            raise ValueError(f"Unsupported pair '{sym}'. Allowed: {', '.join(PAIRS)}")
        if tf not in TIMEFRAMES:
            raise ValueError(f"Unsupported timeframe '{tf}'. Allowed: {', '.join(TIMEFRAMES)}")
        if not raw_bytes or not raw_bytes.strip():
            raise ValueError("Uploaded CSV file is empty.")

        text = raw_bytes.decode("utf-8-sig", errors="replace")
        lines = [ln for ln in text.splitlines() if ln.strip()]
        if len(lines) < 2:
            raise ValueError("CSV must contain a header row and OHLCV data rows.")

        sep = "\t" if "\t" in lines[0] else (";" if lines[0].count(";") > lines[0].count(",") else ",")
        df_raw = pd.read_csv(io.StringIO("\n".join(lines)), sep=sep)
        cols_clean = {c: str(c).strip().strip("<>").lower() for c in df_raw.columns}
        df_raw = df_raw.rename(columns=cols_clean)

        if "date" in df_raw.columns and "time" in df_raw.columns:
            dt_str = df_raw["date"].astype(str).str.strip().str.replace(".", "-", regex=False) + " " + df_raw["time"].astype(str).str.strip()
            ts = to_unix_seconds(dt_str)
        elif "datetime" in df_raw.columns:
            ts = to_unix_seconds(df_raw["datetime"].astype(str).str.replace(".", "-", regex=False))
        elif "time" in df_raw.columns:
            if np.issubdtype(df_raw["time"].dtype, np.number):
                ts = pd.to_numeric(df_raw["time"], errors="coerce")
            else:
                ts = to_unix_seconds(df_raw["time"].astype(str).str.replace(".", "-", regex=False))
        elif "date" in df_raw.columns:
            ts = to_unix_seconds(df_raw["date"].astype(str).str.replace(".", "-", regex=False))
        else:
            raise ValueError("CSV must contain Date/Time or Datetime columns (MT5 export format).")

        for req in ("open", "high", "low", "close"):
            if req not in df_raw.columns:
                raise ValueError(f"Missing required column '{req}' in CSV.")

        vol_col = "tickvol" if "tickvol" in df_raw.columns else ("volume" if "volume" in df_raw.columns else None)
        volumes = df_raw[vol_col].fillna(0) if vol_col else 0

        candidate = pd.DataFrame(
            {
                "time": ts,
                "open": df_raw["open"],
                "high": df_raw["high"],
                "low": df_raw["low"],
                "close": df_raw["close"],
                "volume": volumes,
            }
        )
        out, stats = validate_ohlcv_rows(candidate, sym, min_rows=50)
        cadence = check_timeframe_cadence(out, tf)
        out = out.tail(2500).reset_index(drop=True)

        with self._lock:
            self._csv_bars.setdefault(sym, {})[tf] = out
            self._csv_meta[(sym, tf)] = {
                "rows": int(len(out)),
                "first_time": int(out.iloc[0]["time"]),
                "last_time": int(out.iloc[-1]["time"]),
                "stats": stats,
                "cadence": cadence,
            }

        try:
            persist_bars("CSV", sym, tf, out, broker_symbol="CSV_IMPORT")
        except Exception as exc:
            logger.warning("Failed persisting CSV bars (%s %s): %s", sym, tf, exc)

        return {
            "symbol": sym,
            "timeframe": tf,
            "rows": int(len(out)),
            "first_time": int(out.iloc[0]["time"]),
            "last_time": int(out.iloc[-1]["time"]),
            "last_close": float(out.iloc[-1]["close"]),
            "validation": stats,
            "cadence": cadence,
        }

    # ------------------------------------------------------------------
    # Public accessors — ZERO silent fallback from live modes to DEMO
    # ------------------------------------------------------------------
    def _build_freshness(
        self,
        symbol: str,
        timeframe: str,
        source: str,
        df: Optional[pd.DataFrame],
        error: Optional[str] = None,
    ) -> Dict[str, Any]:
        spec = PAIR_SPECS[symbol]
        now = time.time()
        closed_mkt = is_fx_market_closed_utc(now)
        last_candle_at = int(df.iloc[-1]["time"]) if df is not None and not df.empty else None
        last_closed_at = None
        if df is not None and not df.empty:
            if is_bar_closed(int(df.iloc[-1]["time"]), timeframe, now):
                last_closed_at = int(df.iloc[-1]["time"])
            elif len(df) >= 2:
                last_closed_at = int(df.iloc[-2]["time"])

        q = self._mt5_quotes.get(symbol) if source == "MT5" else (self._quotes.get(symbol) if source == "DEMO" else None)
        last_quote_at = int(q["updated_at"]) if q else None
        recv_at = int(q.get("received_at", q["updated_at"])) if q else None

        stale_after = TIMEFRAME_SECONDS[timeframe] * config.STALE_BAR_MULT
        if source == "MT5":
            quote_stale = recv_at is None or (now - recv_at) > config.STALE_QUOTE_SEC
            bar_stale = last_candle_at is None or (now - last_candle_at) > stale_after
            is_stale = (quote_stale or bar_stale) and not closed_mkt
        elif source == "MARKET":
            is_stale = last_candle_at is None or (now - last_candle_at) > stale_after
        else:
            is_stale = False

        instrument_note = None
        if source == "MARKET" and spec.yahoo_is_proxy:
            instrument_note = spec.yahoo_proxy_note

        return {
            "source": source,
            "is_synthetic": source == "DEMO",
            "is_live": source == "MT5" and not is_stale and not closed_mkt,
            "is_delayed": source == "MARKET",
            "is_stale": bool(is_stale),
            "market_closed": bool(closed_mkt),
            "last_quote_at": last_quote_at,
            "last_candle_at": last_candle_at,
            "last_closed_candle_at": last_closed_at,
            "broker_symbol": self._mt5_broker_symbols.get(symbol, symbol) if source == "MT5" else (spec.yahoo_ticker if source == "MARKET" else symbol),
            "instrument_note": instrument_note,
            "error": error,
        }

    def get_bars_strict(
        self,
        symbol: str,
        timeframe: str,
        limit: int = 300,
        use_csv: bool = False,
        closed_only: bool = False,
    ) -> Tuple[Optional[pd.DataFrame], str, Dict[str, Any]]:
        """Strict accessor: NEVER returns synthetic DEMO bars in MT5/MARKET/CSV mode."""
        sym = symbol.upper()
        tf = timeframe.upper()

        if use_csv:
            with self._lock:
                csv_df = self._csv_bars.get(sym, {}).get(tf)
                if csv_df is None or csv_df.empty:
                    return None, "CSV", self._build_freshness(
                        sym, tf, "CSV", None, error=f"No CSV uploaded for {sym} {tf}."
                    )
                out = csv_df.tail(limit).copy().reset_index(drop=True)
            if closed_only and len(out) >= 2 and not is_bar_closed(int(out.iloc[-1]["time"]), tf):
                out = out.iloc[:-1].reset_index(drop=True)
            return out, "CSV", self._build_freshness(sym, tf, "CSV", out)

        if self.data_mode == "MT5":
            with self._lock:
                mt5_df = self._mt5_bars.get(sym, {}).get(tf)
                if mt5_df is None or mt5_df.empty:
                    return None, "MT5", self._build_freshness(
                        sym, tf, "MT5", None,
                        error=f"No live MT5 history received yet for {sym} {tf}. Connect bridge or switch mode.",
                    )
                out = mt5_df.tail(limit).copy().reset_index(drop=True)
            if closed_only and len(out) >= 2 and not is_bar_closed(int(out.iloc[-1]["time"]), tf):
                out = out.iloc[:-1].reset_index(drop=True)
            return out, "MT5", self._build_freshness(sym, tf, "MT5", out)

        if self.data_mode == "MARKET":
            mkt_df = self._fetch_market_feed(sym, tf)
            if mkt_df is None or mkt_df.empty:
                with self._lock:
                    err = self._market_errors.get((sym, tf), "Third-party market feed unavailable.")
                return None, "MARKET", self._build_freshness(sym, tf, "MARKET", None, error=err)
            out = mkt_df.tail(limit).copy().reset_index(drop=True)
            if closed_only and len(out) >= 2 and not is_bar_closed(int(out.iloc[-1]["time"]), tf):
                out = out.iloc[:-1].reset_index(drop=True)
            return out, "MARKET", self._build_freshness(sym, tf, "MARKET", out)

        # Explicit synthetic DEMO mode only
        with self._lock:
            out = self._demo_bars[sym][tf].tail(limit).copy().reset_index(drop=True)
        return out, "DEMO", self._build_freshness(sym, tf, "DEMO", out)

    def get_csv_bars(self, symbol: str, timeframe: str) -> Optional[pd.DataFrame]:
        with self._lock:
            df = self._csv_bars.get(symbol.upper(), {}).get(timeframe.upper())
            return df.copy() if df is not None else None

    def clear_csv(self, symbol: Optional[str] = None) -> None:
        with self._lock:
            if symbol:
                sym = symbol.upper()
                self._csv_bars.pop(sym, None)
                for k in list(self._csv_meta.keys()):
                    if k[0] == sym:
                        self._csv_meta.pop(k, None)
            else:
                self._csv_bars.clear()
                self._csv_meta.clear()
        try:
            delete_persisted_bars("CSV", symbol.upper() if symbol else None)
        except Exception as exc:
            logger.warning("Failed deleting persisted CSV bars: %s", exc)

    def get_quotes(self) -> List[Dict[str, Any]]:
        out: List[Dict[str, Any]] = []
        now = time.time()
        closed_mkt = is_fx_market_closed_utc(now)
        with self._lock:
            for sym in PAIRS:
                spec = PAIR_SPECS[sym]
                if self.data_mode == "MT5":
                    raw_q = self._mt5_quotes.get(sym)
                    if raw_q is None:
                        out.append(
                            {
                                "symbol": sym,
                                "broker_symbol": self._mt5_broker_symbols.get(sym, sym),
                                "bid": None,
                                "ask": None,
                                "mid": None,
                                "spread_pips": None,
                                "change_pct": 0.0,
                                "high_24h": None,
                                "low_24h": None,
                                "updated_at": None,
                                "source": "MT5",
                                "is_synthetic": False,
                                "is_stale": True,
                                "market_closed": closed_mkt,
                                "status": "UNAVAILABLE",
                            }
                        )
                    else:
                        q = dict(raw_q)
                        q.pop("prev_day_close", None)
                        recv = int(q.get("received_at", q["updated_at"]))
                        q["is_stale"] = (now - recv) > config.STALE_QUOTE_SEC and not closed_mkt
                        q["market_closed"] = closed_mkt
                        out.append(q)
                elif self.data_mode == "MARKET":
                    mdf = self._market_bars.get(sym, {}).get("H1")
                    if mdf is not None and len(mdf) >= 2:
                        mid = float(mdf.iloc[-1]["close"])
                        prev = float(mdf.iloc[-25]["close"]) if len(mdf) >= 25 else float(mdf.iloc[0]["close"])
                        out.append(
                            {
                                "symbol": sym,
                                "broker_symbol": spec.yahoo_ticker,
                                "bid": round(mid, spec.digits),
                                "ask": round(mid, spec.digits),
                                "mid": round(mid, spec.digits),
                                "spread_pips": None,
                                "change_pct": round(((mid - prev) / max(prev, 1e-9)) * 100.0, 3),
                                "high_24h": round(float(mdf.tail(24)["high"].max()), spec.digits),
                                "low_24h": round(float(mdf.tail(24)["low"].min()), spec.digits),
                                "updated_at": int(mdf.iloc[-1]["time"]),
                                "source": "MARKET",
                                "is_synthetic": False,
                                "is_stale": (now - int(mdf.iloc[-1]["time"])) > TIMEFRAME_SECONDS["H1"] * config.STALE_BAR_MULT,
                                "market_closed": closed_mkt,
                                "instrument_note": spec.yahoo_proxy_note,
                            }
                        )
                    else:
                        out.append(
                            {
                                "symbol": sym,
                                "broker_symbol": spec.yahoo_ticker,
                                "bid": None,
                                "ask": None,
                                "mid": None,
                                "spread_pips": None,
                                "change_pct": 0.0,
                                "high_24h": None,
                                "low_24h": None,
                                "updated_at": None,
                                "source": "MARKET",
                                "is_synthetic": False,
                                "is_stale": True,
                                "market_closed": closed_mkt,
                                "status": "UNAVAILABLE",
                                "instrument_note": spec.yahoo_proxy_note,
                            }
                        )
                else:
                    q = dict(self._quotes[sym])
                    q["is_synthetic"] = True
                    q["market_closed"] = closed_mkt
                    out.append(q)
        return out

    def get_quote(self, symbol: str) -> Dict[str, Any]:
        for q in self.get_quotes():
            if q["symbol"] == symbol.upper():
                return q
        raise KeyError(symbol)

    def get_mt5_status(self) -> Dict[str, Any]:
        now = time.time()
        closed_mkt = is_fx_market_closed_utc(now)
        with self._lock:
            secs_ago = round(now - self._mt5_last_seen, 1) if self._mt5_last_seen else None
            connected = self._mt5_last_seen is not None and (now - self._mt5_last_seen) <= config.STALE_QUOTE_SEC
            per_pair = {}
            for sym in PAIRS:
                tfs = list(self._mt5_bars.get(sym, {}).keys())
                q = self._mt5_quotes.get(sym)
                last_recv = int(q.get("received_at", q["updated_at"])) if q else None
                stale = last_recv is None or (now - last_recv) > config.STALE_QUOTE_SEC
                per_pair[sym] = {
                    "broker_symbol": self._mt5_broker_symbols.get(sym, sym),
                    "timeframes": tfs,
                    "bars_count": {tf: int(len(self._mt5_bars[sym][tf])) for tf in tfs},
                    "last_candle_at": {tf: int(self._mt5_bars[sym][tf].iloc[-1]["time"]) for tf in tfs if len(self._mt5_bars[sym][tf])},
                    "last_bid": q["bid"] if q else None,
                    "last_ask": q["ask"] if q else None,
                    "spread_pips": q["spread_pips"] if q else None,
                    "last_update": q["updated_at"] if q else None,
                    "is_stale": bool(stale and not closed_mkt),
                }
            return {
                "connected": connected,
                "data_mode": self.data_mode,
                "market_closed": closed_mkt,
                "last_seen": int(self._mt5_last_seen) if self._mt5_last_seen else None,
                "seconds_ago": secs_ago,
                "stale_after_sec": config.STALE_QUOTE_SEC,
                "utc_offset_sec": self._mt5_utc_offset_sec,
                "ticks_received": self._mt5_tick_count,
                "bars_received": self._mt5_bar_count,
                "broker": self._mt5_broker,
                "account": self._mt5_account_label,
                "client": self._mt5_source_client,
                "pairs": per_pair,
                "csv_loaded": {sym: list(tfs.keys()) for sym, tfs in self._csv_bars.items()},
            }

    def get_active_source_label(self) -> str:
        return self.data_mode
