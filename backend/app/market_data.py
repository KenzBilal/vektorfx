"""Unified market data hub supporting MT5 live bridge, public market feed, CSV upload, and realistic demo stream."""

from __future__ import annotations

import io
import math
import random
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import pandas as pd

from .config import PAIRS, PAIR_SPECS, TIMEFRAMES, TIMEFRAME_SECONDS, YAHOO_TIMEFRAME_MAP


class MarketDataHub:
    """Thread-safe OHLCV + tick store strictly scoped to the 5 requested pairs."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self.data_mode: str = "DEMO"  # "DEMO" | "MARKET" | "MT5"

        # Demo / working bar stores: bars[symbol][tf] = DataFrame(time, open, high, low, close, volume)
        self._demo_bars: Dict[str, Dict[str, pd.DataFrame]] = {}
        self._market_bars: Dict[str, Dict[str, pd.DataFrame]] = {}
        self._market_fetched_at: Dict[Tuple[str, str], float] = {}
        self._mt5_bars: Dict[str, Dict[str, pd.DataFrame]] = {}
        self._csv_bars: Dict[str, Dict[str, pd.DataFrame]] = {}

        # Live quotes / spreads / bridge telemetry
        self._quotes: Dict[str, Dict[str, Any]] = {}
        self._mt5_quotes: Dict[str, Dict[str, Any]] = {}
        self._mt5_last_seen: Optional[float] = None
        self._mt5_tick_count: int = 0
        self._mt5_bar_count: int = 0
        self._mt5_account_label: str = ""
        self._mt5_broker: str = ""
        self._mt5_source_client: str = ""

        self._rng = random.Random(20261226)
        self._trend_bias: Dict[str, float] = {
            "AUDUSD": 0.00018,
            "EURUSD": -0.00012,
            "GBPUSD": 0.00022,
            "NZDUSD": -0.00008,
            "XAUUSD": 0.00034,
        }
        self._regime_counter: int = 0

        self._init_demo_universe()

    # ------------------------------------------------------------------
    # Demo simulation (coherent multi-timeframe institutional-style series)
    # ------------------------------------------------------------------
    def _init_demo_universe(self) -> None:
        now = int(time.time())
        for sym in PAIRS:
            spec = PAIR_SPECS[sym]
            # Seed 280 realistic bars per timeframe directly aligned with base_price.
            # Build M5 first and roll higher TFs, plus extend H1/H4/D1 history cleanly.
            self._demo_bars[sym] = {}
            for tf in TIMEFRAMES:
                df = self._generate_synthetic_series(sym, tf, count=300, end_ts=now)
                self._demo_bars[sym][tf] = df

            last_row = self._demo_bars[sym]["M5"].iloc[-1]
            mid = float(last_row["close"])
            half_spread = (spec.base_spread_pips * spec.pip_size) / 2.0
            prev_day_close = float(self._demo_bars[sym]["D1"].iloc[-2]["close"])
            change_pct = ((mid - prev_day_close) / prev_day_close) * 100.0
            self._quotes[sym] = {
                "symbol": sym,
                "bid": round(mid - half_spread, spec.digits),
                "ask": round(mid + half_spread, spec.digits),
                "mid": round(mid, spec.digits),
                "spread_pips": round(spec.base_spread_pips, 1),
                "change_pct": round(change_pct, 3),
                "high_24h": round(float(self._demo_bars[sym]["H1"].tail(24)["high"].max()), spec.digits),
                "low_24h": round(float(self._demo_bars[sym]["H1"].tail(24)["low"].min()), spec.digits),
                "updated_at": now,
                "source": "DEMO",
            }

        # Re-anchor each higher TF last close smoothly to the M5 current price so charts agree.
        for sym in PAIRS:
            spec = PAIR_SPECS[sym]
            anchor = float(self._demo_bars[sym]["M5"].iloc[-1]["close"])
            for tf in ["M15", "H1", "H4", "D1"]:
                df = self._demo_bars[sym][tf]
                ratio = anchor / float(df.iloc[-1]["close"])
                for col in ("open", "high", "low", "close"):
                    df[col] = (df[col] * ratio).round(spec.digits)
                self._demo_bars[sym][tf] = df

    def _generate_synthetic_series(
        self, symbol: str, tf: str, count: int, end_ts: int
    ) -> pd.DataFrame:
        spec = PAIR_SPECS[symbol]
        tf_sec = TIMEFRAME_SECONDS[tf]
        aligned_end = (end_ts // tf_sec) * tf_sec
        start_ts = aligned_end - (count - 1) * tf_sec

        # Scale volatility by sqrt(time) relative to H1
        vol_scale = math.sqrt(tf_sec / 3600.0)
        sigma = spec.base_volatility_h1 * vol_scale

        # Deterministic yet distinct per-symbol/timeframe seed for clean structure
        seed = (sum(ord(c) for c in symbol) * 997) + (tf_sec // 60) * 13
        rng = np.random.default_rng(seed)

        prices = [spec.base_price * (1.0 + rng.normal(0, sigma * 4.5))]
        drift = 0.0
        for i in range(1, count):
            # Regime switches create believable swings, BOS/CHoCH, FVGs, and ranges.
            if i % 38 == 0:
                drift = rng.choice([-1.0, 0.0, 1.0]) * sigma * rng.uniform(0.18, 0.45)
            # Occasional liquidity impulse candle
            shock = rng.normal(0, sigma)
            if rng.random() < 0.045:
                shock *= rng.uniform(1.8, 2.7)
            next_p = prices[-1] * math.exp(drift + shock)
            # Soft mean reversion around base_price so levels stay realistic
            pull = math.log(spec.base_price / next_p) * 0.012
            next_p *= math.exp(pull)
            prices.append(next_p)

        rows = []
        for i in range(count):
            ts = start_ts + i * tf_sec
            o = prices[i - 1] if i > 0 else prices[0] * (1 + rng.normal(0, sigma * 0.35))
            c = prices[i]
            body = abs(c - o)
            wick_up = abs(rng.normal(0, sigma * 0.42)) * c + body * rng.uniform(0.05, 0.45)
            wick_dn = abs(rng.normal(0, sigma * 0.42)) * c + body * rng.uniform(0.05, 0.45)
            h = max(o, c) + wick_up
            l = min(o, c) - wick_dn
            hour = (ts % 86400) // 3600
            # Higher volume during London (07–16 UTC) and NY (12–21 UTC) overlap
            sess_mult = 1.65 if 12 <= hour <= 16 else (1.25 if 7 <= hour <= 20 else 0.7)
            vol = int(max(40, (rng.gamma(3.0, 45.0) * (1.0 + body / max(c * sigma, 1e-9))) * sess_mult))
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
        """Advances simulated quotes and updates the active bar across all timeframes."""
        now = int(time.time())
        updates: Dict[str, Dict[str, Any]] = {}
        with self._lock:
            self._regime_counter += 1
            if self._regime_counter % 45 == 0:
                for sym in PAIRS:
                    spec = PAIR_SPECS[sym]
                    self._trend_bias[sym] = self._rng.uniform(-1, 1) * spec.base_volatility_h1 * 0.08

            # Shared slight USD impulse so pair correlation stays realistic.
            usd_factor = self._rng.gauss(0, 1.0) * 0.55

            for sym in PAIRS:
                spec = PAIR_SPECS[sym]
                q = self._quotes[sym]
                last_mid = float(q["mid"])

                idio = self._rng.gauss(0, 1.0) * 0.85
                step_sigma = spec.base_volatility_h1 * 0.085
                drift = self._trend_bias[sym] * 0.14
                # Gold reacts slightly differently than FX majors
                corr = 0.60 if sym != "XAUUSD" else 0.35
                ret = drift + (usd_factor * corr + idio * (1 - corr * 0.4)) * step_sigma
                new_mid = max(spec.pip_size * 10, last_mid * math.exp(ret))

                # Pull gently back if drifting > 12% from baseline
                dev = (new_mid - spec.base_price) / spec.base_price
                if abs(dev) > 0.12:
                    new_mid *= math.exp(-dev * 0.02)

                spread_jitter = self._rng.uniform(-0.15, 0.25)
                spread_pips = max(0.3, round(spec.base_spread_pips + spread_jitter, 1))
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
                        df = pd.concat([df, new_row], ignore_index=True)
                        if len(df) > 400:
                            df = df.iloc[-400:].reset_index(drop=True)
                        self._demo_bars[sym][tf] = df
                    else:
                        idx = df.index[-1]
                        df.at[idx, "close"] = round(new_mid, spec.digits)
                        if new_mid > float(df.at[idx, "high"]):
                            df.at[idx, "high"] = round(new_mid, spec.digits)
                        if new_mid < float(df.at[idx, "low"]):
                            df.at[idx, "low"] = round(new_mid, spec.digits)
                        df.at[idx, "volume"] = int(df.at[idx, "volume"]) + self._rng.randint(1, 5)

                prev_day_close = float(self._demo_bars[sym]["D1"].iloc[-2]["close"])
                change_pct = ((new_mid - prev_day_close) / max(prev_day_close, 1e-9)) * 100.0
                h24 = float(self._demo_bars[sym]["H1"].tail(24)["high"].max())
                l24 = float(self._demo_bars[sym]["H1"].tail(24)["low"].min())
                quote = {
                    "symbol": sym,
                    "bid": round(new_mid - half_spread, spec.digits),
                    "ask": round(new_mid + half_spread, spec.digits),
                    "mid": round(new_mid, spec.digits),
                    "spread_pips": spread_pips,
                    "change_pct": round(change_pct, 3),
                    "high_24h": round(h24, spec.digits),
                    "low_24h": round(l24, spec.digits),
                    "updated_at": now,
                    "source": "DEMO",
                }
                self._quotes[sym] = quote
                updates[sym] = quote
        return updates

    # ------------------------------------------------------------------
    # MT5 Live Bridge Ingestion
    # ------------------------------------------------------------------
    def ingest_mt5_tick(self, payload: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        sym = str(payload.get("symbol", "")).upper().strip()
        if sym not in PAIR_SPECS:
            return None
        spec = PAIR_SPECS[sym]
        now = int(payload.get("time") or time.time())
        bid = float(payload["bid"])
        ask = float(payload["ask"])
        mid = (bid + ask) / 2.0
        spread_pips = round((ask - bid) / spec.pip_size, 1)

        with self._lock:
            self._mt5_last_seen = time.time()
            self._mt5_tick_count += 1
            if payload.get("broker"):
                self._mt5_broker = str(payload["broker"])
            if payload.get("account"):
                self._mt5_account_label = str(payload["account"])
            if payload.get("client"):
                self._mt5_source_client = str(payload["client"])

            prev_q = self._mt5_quotes.get(sym)
            prev_day_close = prev_q.get("prev_day_close", mid) if prev_q else mid
            mt5_d1 = self._mt5_bars.get(sym, {}).get("D1")
            if mt5_d1 is not None and len(mt5_d1) >= 2:
                prev_day_close = float(mt5_d1.iloc[-2]["close"])

            mt5_h1 = self._mt5_bars.get(sym, {}).get("H1")
            h24 = float(mt5_h1.tail(24)["high"].max()) if mt5_h1 is not None and len(mt5_h1) else mid
            l24 = float(mt5_h1.tail(24)["low"].min()) if mt5_h1 is not None and len(mt5_h1) else mid

            quote = {
                "symbol": sym,
                "bid": round(bid, spec.digits),
                "ask": round(ask, spec.digits),
                "mid": round(mid, spec.digits),
                "spread_pips": max(0.0, spread_pips),
                "change_pct": round(((mid - prev_day_close) / max(prev_day_close, 1e-9)) * 100.0, 3),
                "high_24h": round(max(h24, mid), spec.digits),
                "low_24h": round(min(l24, mid), spec.digits),
                "updated_at": now,
                "source": "MT5",
                "prev_day_close": prev_day_close,
            }
            self._mt5_quotes[sym] = quote

            # Update latest candle in any stored MT5 timeframe buffer
            for tf, df in self._mt5_bars.get(sym, {}).items():
                if df is None or df.empty:
                    continue
                tf_sec = TIMEFRAME_SECONDS[tf]
                bucket = (now // tf_sec) * tf_sec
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
                                "volume": int(payload.get("volume", 1) or 1),
                            }
                        ]
                    )
                    df = pd.concat([df, new_row], ignore_index=True).tail(500).reset_index(drop=True)
                    self._mt5_bars[sym][tf] = df
                else:
                    idx = df.index[-1]
                    df.at[idx, "close"] = round(mid, spec.digits)
                    df.at[idx, "high"] = round(max(float(df.at[idx, "high"]), mid), spec.digits)
                    df.at[idx, "low"] = round(min(float(df.at[idx, "low"]), mid), spec.digits)
                    df.at[idx, "volume"] = int(df.at[idx, "volume"]) + int(payload.get("volume", 1) or 1)
            return quote

    def ingest_mt5_bars(
        self, symbol: str, timeframe: str, bars: List[Dict[str, Any]], meta: Optional[Dict[str, Any]] = None
    ) -> int:
        sym = symbol.upper().strip()
        tf = timeframe.upper().strip()
        if sym not in PAIR_SPECS or tf not in TIMEFRAMES or not bars:
            return 0
        spec = PAIR_SPECS[sym]

        cleaned = []
        for b in bars:
            cleaned.append(
                {
                    "time": int(b["time"]),
                    "open": round(float(b["open"]), spec.digits),
                    "high": round(float(b["high"]), spec.digits),
                    "low": round(float(b["low"]), spec.digits),
                    "close": round(float(b["close"]), spec.digits),
                    "volume": int(float(b.get("volume", b.get("tick_volume", 100)) or 100)),
                }
            )
        new_df = pd.DataFrame(cleaned).drop_duplicates(subset=["time"]).sort_values("time")

        with self._lock:
            self._mt5_last_seen = time.time()
            self._mt5_bar_count += len(new_df)
            if meta:
                if meta.get("broker"):
                    self._mt5_broker = str(meta["broker"])
                if meta.get("account"):
                    self._mt5_account_label = str(meta["account"])
                if meta.get("client"):
                    self._mt5_source_client = str(meta["client"])

            existing = self._mt5_bars.setdefault(sym, {}).get(tf)
            if existing is not None and not existing.empty:
                merged = (
                    pd.concat([existing, new_df], ignore_index=True)
                    .drop_duplicates(subset=["time"], keep="last")
                    .sort_values("time")
                    .tail(600)
                    .reset_index(drop=True)
                )
            else:
                merged = new_df.tail(600).reset_index(drop=True)
            self._mt5_bars[sym][tf] = merged

            # Also keep quote fresh if no tick received yet
            if sym not in self._mt5_quotes and not merged.empty:
                last = merged.iloc[-1]
                mid = float(last["close"])
                half = (spec.base_spread_pips * spec.pip_size) / 2.0
                self._mt5_quotes[sym] = {
                    "symbol": sym,
                    "bid": round(mid - half, spec.digits),
                    "ask": round(mid + half, spec.digits),
                    "mid": round(mid, spec.digits),
                    "spread_pips": spec.base_spread_pips,
                    "change_pct": 0.0,
                    "high_24h": round(float(merged.tail(24)["high"].max()), spec.digits),
                    "low_24h": round(float(merged.tail(24)["low"].min()), spec.digits),
                    "updated_at": int(last["time"]),
                    "source": "MT5",
                }
        return len(new_df)

    # ------------------------------------------------------------------
    # Public market feed (optional yfinance)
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
            tkr = yf.Ticker(spec.yahoo_ticker)
            hist = tkr.history(period=cfg["period"], interval=cfg["interval"], auto_adjust=False)
            if hist is None or hist.empty:
                return None

            hist = hist.reset_index()
            dt_col = "Datetime" if "Datetime" in hist.columns else "Date"
            hist["time"] = (pd.to_datetime(hist[dt_col], utc=True).astype("int64") // 10**9).astype(int)
            df = pd.DataFrame(
                {
                    "time": hist["time"],
                    "open": hist["Open"].astype(float),
                    "high": hist["High"].astype(float),
                    "low": hist["Low"].astype(float),
                    "close": hist["Close"].astype(float),
                    "volume": hist["Volume"].fillna(100).astype(float).clip(lower=1).astype(int),
                }
            ).dropna()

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

            for col in ("open", "high", "low", "close"):
                df[col] = df[col].round(spec.digits)
            df = df.drop_duplicates(subset=["time"]).sort_values("time").tail(400).reset_index(drop=True)

            if len(df) >= 30:
                with self._lock:
                    self._market_bars.setdefault(symbol, {})[timeframe] = df
                    self._market_fetched_at[cache_key] = now
                return df.copy()
        except Exception:
            return None
        return None

    # ------------------------------------------------------------------
    # CSV Import (MetaTrader 5 exported bar history)
    # ------------------------------------------------------------------
    def ingest_csv(self, symbol: str, timeframe: str, raw_bytes: bytes) -> Dict[str, Any]:
        sym = symbol.upper().strip()
        tf = timeframe.upper().strip()
        if sym not in PAIR_SPECS:
            raise ValueError(f"Unsupported pair '{sym}'. Allowed: {', '.join(PAIRS)}")
        if tf not in TIMEFRAMES:
            raise ValueError(f"Unsupported timeframe '{tf}'. Allowed: {', '.join(TIMEFRAMES)}")

        spec = PAIR_SPECS[sym]
        text = raw_bytes.decode("utf-8", errors="ignore")
        sep = "\t" if "\t" in text.splitlines()[0] else ","
        df_raw = pd.read_csv(io.StringIO(text), sep=sep)
        cols_clean = {c: c.strip().strip("<>").lower() for c in df_raw.columns}
        df_raw = df_raw.rename(columns=cols_clean)

        if "date" in df_raw.columns and "time" in df_raw.columns:
            dt = pd.to_datetime(df_raw["date"].astype(str) + " " + df_raw["time"].astype(str), utc=True, errors="coerce")
        elif "datetime" in df_raw.columns:
            dt = pd.to_datetime(df_raw["datetime"], utc=True, errors="coerce")
        elif "time" in df_raw.columns:
            if np.issubdtype(df_raw["time"].dtype, np.number):
                dt = pd.to_datetime(df_raw["time"], unit="s", utc=True, errors="coerce")
            else:
                dt = pd.to_datetime(df_raw["time"], utc=True, errors="coerce")
        elif "date" in df_raw.columns:
            dt = pd.to_datetime(df_raw["date"], utc=True, errors="coerce")
        else:
            raise ValueError("CSV must contain Date/Time or Datetime columns (MT5 export format).")

        for req in ("open", "high", "low", "close"):
            if req not in df_raw.columns:
                raise ValueError(f"Missing required column '{req}' in CSV.")

        vol_col = "tickvol" if "tickvol" in df_raw.columns else ("volume" if "volume" in df_raw.columns else None)
        volumes = df_raw[vol_col].fillna(100).astype(float).clip(lower=1).astype(int) if vol_col else 100

        out = pd.DataFrame(
            {
                "time": (dt.astype("int64") // 10**9),
                "open": pd.to_numeric(df_raw["open"], errors="coerce").round(spec.digits),
                "high": pd.to_numeric(df_raw["high"], errors="coerce").round(spec.digits),
                "low": pd.to_numeric(df_raw["low"], errors="coerce").round(spec.digits),
                "close": pd.to_numeric(df_raw["close"], errors="coerce").round(spec.digits),
                "volume": volumes,
            }
        ).dropna()
        out["time"] = out["time"].astype(int)
        out = out.drop_duplicates(subset=["time"]).sort_values("time").tail(1000).reset_index(drop=True)

        if len(out) < 50:
            raise ValueError("Need at least 50 valid OHLC rows to run analysis & backtesting.")

        with self._lock:
            self._csv_bars.setdefault(sym, {})[tf] = out

        return {
            "symbol": sym,
            "timeframe": tf,
            "rows": len(out),
            "first_time": int(out.iloc[0]["time"]),
            "last_time": int(out.iloc[-1]["time"]),
            "last_close": float(out.iloc[-1]["close"]),
        }

    # ------------------------------------------------------------------
    # Public accessors
    # ------------------------------------------------------------------
    def get_bars(self, symbol: str, timeframe: str, limit: int = 260) -> Tuple[pd.DataFrame, str]:
        """Returns (DataFrame, active_source_label)."""
        sym = symbol.upper()
        tf = timeframe.upper()
        with self._lock:
            # Prefer uploaded CSV for that pair/tf if user just uploaded one? Only if explicitly present;
            # actually keep priority: MT5 (if mode==MT5 and data exists) -> CSV -> MARKET -> DEMO.
            if self.data_mode == "MT5":
                mt5_df = self._mt5_bars.get(sym, {}).get(tf)
                if mt5_df is not None and len(mt5_df) >= 30:
                    return mt5_df.tail(limit).copy().reset_index(drop=True), "MT5"

            csv_df = self._csv_bars.get(sym, {}).get(tf)
            if csv_df is not None and len(csv_df) >= 50 and self.data_mode != "DEMO":
                return csv_df.tail(limit).copy().reset_index(drop=True), "CSV"

        if self.data_mode == "MARKET":
            mkt_df = self._fetch_market_feed(sym, tf)
            if mkt_df is not None and len(mkt_df) >= 30:
                return mkt_df.tail(limit).copy().reset_index(drop=True), "MARKET"

        with self._lock:
            # If CSV was uploaded while in DEMO mode, allow it explicitly if requested via dedicated method
            df = self._demo_bars[sym][tf].tail(limit).copy().reset_index(drop=True)
            return df, "DEMO"

    def get_csv_bars(self, symbol: str, timeframe: str) -> Optional[pd.DataFrame]:
        with self._lock:
            df = self._csv_bars.get(symbol.upper(), {}).get(timeframe.upper())
            return df.copy() if df is not None else None

    def clear_csv(self, symbol: Optional[str] = None) -> None:
        with self._lock:
            if symbol:
                self._csv_bars.pop(symbol.upper(), None)
            else:
                self._csv_bars.clear()

    def get_quotes(self) -> List[Dict[str, Any]]:
        out: List[Dict[str, Any]] = []
        with self._lock:
            for sym in PAIRS:
                if self.data_mode == "MT5" and sym in self._mt5_quotes:
                    q = dict(self._mt5_quotes[sym])
                    q.pop("prev_day_close", None)
                    out.append(q)
                elif self.data_mode == "MARKET":
                    mdf = self._market_bars.get(sym, {}).get("H1")
                    if mdf is not None and len(mdf) >= 2:
                        spec = PAIR_SPECS[sym]
                        mid = float(mdf.iloc[-1]["close"])
                        prev = float(mdf.iloc[-25]["close"]) if len(mdf) >= 25 else float(mdf.iloc[0]["close"])
                        half = (spec.base_spread_pips * spec.pip_size) / 2.0
                        out.append(
                            {
                                "symbol": sym,
                                "bid": round(mid - half, spec.digits),
                                "ask": round(mid + half, spec.digits),
                                "mid": round(mid, spec.digits),
                                "spread_pips": spec.base_spread_pips,
                                "change_pct": round(((mid - prev) / max(prev, 1e-9)) * 100.0, 3),
                                "high_24h": round(float(mdf.tail(24)["high"].max()), spec.digits),
                                "low_24h": round(float(mdf.tail(24)["low"].min()), spec.digits),
                                "updated_at": int(mdf.iloc[-1]["time"]),
                                "source": "MARKET",
                            }
                        )
                    else:
                        out.append(dict(self._quotes[sym]))
                else:
                    out.append(dict(self._quotes[sym]))
        return out

    def get_quote(self, symbol: str) -> Dict[str, Any]:
        for q in self.get_quotes():
            if q["symbol"] == symbol.upper():
                return q
        raise KeyError(symbol)

    def get_mt5_status(self) -> Dict[str, Any]:
        now = time.time()
        with self._lock:
            connected = self._mt5_last_seen is not None and (now - self._mt5_last_seen) < 25
            per_pair = {}
            for sym in PAIRS:
                tfs = list(self._mt5_bars.get(sym, {}).keys())
                q = self._mt5_quotes.get(sym)
                per_pair[sym] = {
                    "timeframes": tfs,
                    "bars_count": {tf: int(len(self._mt5_bars[sym][tf])) for tf in tfs},
                    "last_bid": q["bid"] if q else None,
                    "last_ask": q["ask"] if q else None,
                    "spread_pips": q["spread_pips"] if q else None,
                    "last_update": q["updated_at"] if q else None,
                }
            return {
                "connected": connected,
                "data_mode": self.data_mode,
                "last_seen": int(self._mt5_last_seen) if self._mt5_last_seen else None,
                "seconds_ago": round(now - self._mt5_last_seen, 1) if self._mt5_last_seen else None,
                "ticks_received": self._mt5_tick_count,
                "bars_received": self._mt5_bar_count,
                "broker": self._mt5_broker,
                "account": self._mt5_account_label,
                "client": self._mt5_source_client,
                "pairs": per_pair,
                "csv_loaded": {
                    sym: list(tfs.keys()) for sym, tfs in self._csv_bars.items()
                },
            }

    def get_active_source_label(self) -> str:
        if self.data_mode == "MT5":
            status = self.get_mt5_status()
            return "MT5" if status["connected"] or status["bars_received"] > 0 else "DEMO"
        if self.data_mode == "MARKET":
            return "MARKET"
        return "DEMO"
