"""Technical indicators, Smart Money Concepts (SMC), candlesticks, USD strength, and correlation engine.

Numerical edge-case guarantees:
- RSI(14): purely rising => 100.0, purely falling => 0.0, flat => 50.0
- Zero-range / flat bars never produce NaN or Inf
- Correlation matrix aligns returns strictly by UTC timestamp (inner join)
- SMC structure break scanner waits for w=3 right-side fractal confirmation (no peeking)
- Daily Pivot Points use the previous completed UTC calendar day (or None when unavailable)
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

import numpy as np
import pandas as pd

from .config import PAIRS, PAIR_SPECS


def compute_indicators(df: pd.DataFrame, symbol: str) -> pd.DataFrame:
    """Adds vectorized technical indicators to a copy of the OHLCV DataFrame."""
    spec = PAIR_SPECS[symbol]
    d = df.copy().reset_index(drop=True)
    c = d["close"].astype(float)
    h = d["high"].astype(float)
    l = d["low"].astype(float)

    d["ema20"] = c.ewm(span=20, adjust=False).mean()
    d["ema50"] = c.ewm(span=50, adjust=False).mean()
    d["ema200"] = c.ewm(span=200, adjust=False).mean()

    # RSI (14) using Wilder's smoothing with exact edge-case handling
    delta = c.diff()
    gain = delta.clip(lower=0.0)
    loss = (-delta).clip(lower=0.0)
    avg_gain = gain.ewm(alpha=1.0 / 14.0, min_periods=14, adjust=False).mean()
    avg_loss = loss.ewm(alpha=1.0 / 14.0, min_periods=14, adjust=False).mean()

    rsi = pd.Series(50.0, index=d.index, dtype=float)
    both_zero = (avg_gain <= 1e-12) & (avg_loss <= 1e-12)
    only_gain = (avg_gain > 1e-12) & (avg_loss <= 1e-12)
    only_loss = (avg_gain <= 1e-12) & (avg_loss > 1e-12)
    normal = (avg_gain > 1e-12) & (avg_loss > 1e-12)

    rsi = rsi.mask(both_zero, 50.0)
    rsi = rsi.mask(only_gain, 100.0)
    rsi = rsi.mask(only_loss, 0.0)
    rs = (avg_gain[normal] / avg_loss[normal]).replace([np.inf, -np.inf], np.nan)
    rsi.loc[normal] = 100.0 - (100.0 / (1.0 + rs))
    d["rsi"] = rsi.fillna(50.0).clip(0.0, 100.0)

    # MACD (12, 26, 9)
    ema12 = c.ewm(span=12, adjust=False).mean()
    ema26 = c.ewm(span=26, adjust=False).mean()
    d["macd"] = ema12 - ema26
    d["macd_signal"] = d["macd"].ewm(span=9, adjust=False).mean()
    d["macd_hist"] = d["macd"] - d["macd_signal"]

    # Bollinger Bands (20, 2)
    bb_mid = c.rolling(20, min_periods=1).mean()
    bb_std = c.rolling(20, min_periods=1).std(ddof=0).fillna(0.0)
    d["bb_mid"] = bb_mid
    d["bb_upper"] = bb_mid + 2.0 * bb_std
    d["bb_lower"] = bb_mid - 2.0 * bb_std
    bb_span = (d["bb_upper"] - d["bb_lower"]).replace(0.0, np.nan)
    d["bb_pct"] = ((c - d["bb_lower"]) / bb_span).replace([np.inf, -np.inf], np.nan).fillna(0.5)
    d["bb_width"] = (
        ((d["bb_upper"] - d["bb_lower"]) / bb_mid.replace(0.0, np.nan))
        .replace([np.inf, -np.inf], np.nan)
        .fillna(0.0)
    )

    # ATR (14)
    prev_close = c.shift(1)
    tr = pd.concat(
        [
            h - l,
            (h - prev_close).abs(),
            (l - prev_close).abs(),
        ],
        axis=1,
    ).max(axis=1)
    d["atr"] = tr.ewm(alpha=1.0 / 14.0, min_periods=1, adjust=False).mean().fillna(0.0)

    # ADX (14) + DI (handles zero ATR on flat series => ADX=0, DI=0)
    up_move = h.diff().fillna(0.0)
    dn_move = (-l.diff()).fillna(0.0)
    plus_dm = np.where((up_move > dn_move) & (up_move > 0), up_move, 0.0)
    minus_dm = np.where((dn_move > up_move) & (dn_move > 0), dn_move, 0.0)
    atr_safe = d["atr"].replace(0.0, np.nan)
    plus_di = (
        100.0
        * pd.Series(plus_dm, index=d.index).ewm(alpha=1.0 / 14.0, adjust=False).mean()
        / atr_safe
    ).replace([np.inf, -np.inf], np.nan).fillna(0.0)
    minus_di = (
        100.0
        * pd.Series(minus_dm, index=d.index).ewm(alpha=1.0 / 14.0, adjust=False).mean()
        / atr_safe
    ).replace([np.inf, -np.inf], np.nan).fillna(0.0)
    di_sum = (plus_di + minus_di).replace(0.0, np.nan)
    dx = (100.0 * (plus_di - minus_di).abs() / di_sum).replace([np.inf, -np.inf], np.nan).fillna(0.0)
    d["plus_di"] = plus_di.clip(0.0, 100.0)
    d["minus_di"] = minus_di.clip(0.0, 100.0)
    d["adx"] = dx.ewm(alpha=1.0 / 14.0, adjust=False).mean().fillna(0.0).clip(0.0, 100.0)

    # Stochastic RSI (14, 3, 3)
    rsi_min = d["rsi"].rolling(14, min_periods=1).min()
    rsi_max = d["rsi"].rolling(14, min_periods=1).max()
    rsi_span = (rsi_max - rsi_min).replace(0.0, np.nan)
    stoch_rsi = ((d["rsi"] - rsi_min) / rsi_span).fillna(0.5) * 100.0
    d["stoch_rsi_k"] = stoch_rsi.rolling(3, min_periods=1).mean().clip(0.0, 100.0)
    d["stoch_rsi_d"] = d["stoch_rsi_k"].rolling(3, min_periods=1).mean().clip(0.0, 100.0)

    # Keep full float precision for model/signal calculations; callers round for display only.
    _ = spec
    return d


def _compute_daily_pivots(df: pd.DataFrame, digits: int) -> Optional[Dict[str, float]]:
    """Classic floor pivots strictly from the previous completed UTC calendar day."""
    if df is None or df.empty:
        return None
    utc_days = pd.to_datetime(df["time"].astype("int64"), unit="s", utc=True).dt.floor("D")
    unique_days = sorted(utc_days.unique())
    if len(unique_days) < 2:
        return None
    prev_day = unique_days[-2]
    day_df = df.loc[utc_days == prev_day]
    if day_df.empty:
        return None
    ph = float(day_df["high"].max())
    pl = float(day_df["low"].min())
    pc = float(day_df["close"].iloc[-1])
    pp = (ph + pl + pc) / 3.0
    return {
        "P": round(pp, digits),
        "R1": round(2.0 * pp - pl, digits),
        "R2": round(pp + (ph - pl), digits),
        "S1": round(2.0 * pp - ph, digits),
        "S2": round(pp - (ph - pl), digits),
    }


def detect_smc_structure(df: pd.DataFrame, symbol: str, digits: Optional[int] = None) -> Dict[str, Any]:
    """Detects fractal swings, confirmed BOS/CHoCH, FVGs, Order Blocks, S/R zones, and patterns."""
    spec = PAIR_SPECS[symbol]
    digits = spec.digits if digits is None else digits
    n = len(df)
    if n == 0:
        return {
            "structure_trend": "NEUTRAL",
            "structure_events": [],
            "fvgs": [],
            "order_blocks": [],
            "sr_zones": [],
            "nearest_support": None,
            "nearest_resistance": None,
            "patterns": [],
            "pivots": {},
            "swings": {"highs": [], "lows": []},
        }

    highs = df["high"].astype(float).values
    lows = df["low"].astype(float).values
    opens = df["open"].astype(float).values
    closes = df["close"].astype(float).values
    times = df["time"].astype(int).values
    last_close = float(closes[-1])
    atr = float(df["atr"].iloc[-1]) if "atr" in df.columns else 0.0
    eff_atr = atr if atr > 0 else max(spec.point_size, last_close * 1e-6)

    # 1. Fractal Swings (window = 3 on each side)
    swing_highs: List[Dict[str, Any]] = []
    swing_lows: List[Dict[str, Any]] = []
    w = 3
    for i in range(w, n - w):
        h_win = highs[i - w : i + w + 1]
        l_win = lows[i - w : i + w + 1]
        if highs[i] == np.max(h_win) and np.max(h_win) > np.min(h_win):
            swing_highs.append({"index": i, "time": int(times[i]), "price": round(float(highs[i]), digits)})
        if lows[i] == np.min(l_win) and np.max(l_win) > np.min(l_win):
            swing_lows.append({"index": i, "time": int(times[i]), "price": round(float(lows[i]), digits)})

    # 2. Structure events (BOS / CHoCH) respecting w-bar confirmation lag (no lookahead)
    structure_events: List[Dict[str, Any]] = []
    trend_dir = "NEUTRAL"
    if len(swing_highs) >= 2 and len(swing_lows) >= 2:
        prev_sh, last_sh = swing_highs[-2], swing_highs[-1]
        prev_sl, last_sl = swing_lows[-2], swing_lows[-1]
        if last_sh["price"] > prev_sh["price"] and last_sl["price"] > prev_sl["price"]:
            trend_dir = "BULLISH"
        elif last_sh["price"] < prev_sh["price"] and last_sl["price"] < prev_sl["price"]:
            trend_dir = "BEARISH"

    last_state = 0
    sh_idx = 0
    sl_idx = 0
    active_sh = None
    active_sl = None
    for i in range(max(w + 1, n - 80), n):
        # Swing at index k is only knowable at bar k + w
        while sh_idx < len(swing_highs) and swing_highs[sh_idx]["index"] <= i - w:
            active_sh = swing_highs[sh_idx]
            sh_idx += 1
        while sl_idx < len(swing_lows) and swing_lows[sl_idx]["index"] <= i - w:
            active_sl = swing_lows[sl_idx]
            sl_idx += 1

        if active_sh and closes[i] > active_sh["price"] and closes[i - 1] <= active_sh["price"]:
            ev_type = "CHoCH" if last_state == -1 else "BOS"
            structure_events.append(
                {
                    "type": ev_type,
                    "direction": "BULLISH",
                    "price": active_sh["price"],
                    "time": int(times[i]),
                    "index": i,
                }
            )
            last_state = 1
            active_sh = None
        elif active_sl and closes[i] < active_sl["price"] and closes[i - 1] >= active_sl["price"]:
            ev_type = "CHoCH" if last_state == 1 else "BOS"
            structure_events.append(
                {
                    "type": ev_type,
                    "direction": "BEARISH",
                    "price": active_sl["price"],
                    "time": int(times[i]),
                    "index": i,
                }
            )
            last_state = -1
            active_sl = None

    structure_events = structure_events[-6:]

    # 3. Fair Value Gaps (unmitigated 3-candle imbalance > 0.18 * ATR)
    fvgs: List[Dict[str, Any]] = []
    if atr > 0:
        min_gap = eff_atr * 0.18
        for i in range(max(2, n - 90), n):
            if lows[i] > highs[i - 2] + min_gap:
                top = float(lows[i])
                bottom = float(highs[i - 2])
                mitigated = bool(np.any(lows[i + 1 :] <= bottom)) if i + 1 < n else False
                if not mitigated:
                    fvgs.append(
                        {
                            "type": "BULLISH_FVG",
                            "top": round(top, digits),
                            "bottom": round(bottom, digits),
                            "mid": round((top + bottom) / 2.0, digits),
                            "time": int(times[i - 1]),
                            "size_pips": round((top - bottom) / spec.pip_size, 1),
                        }
                    )
            elif highs[i] < lows[i - 2] - min_gap:
                top = float(lows[i - 2])
                bottom = float(highs[i])
                mitigated = bool(np.any(highs[i + 1 :] >= top)) if i + 1 < n else False
                if not mitigated:
                    fvgs.append(
                        {
                            "type": "BEARISH_FVG",
                            "top": round(top, digits),
                            "bottom": round(bottom, digits),
                            "mid": round((top + bottom) / 2.0, digits),
                            "time": int(times[i - 1]),
                            "size_pips": round((top - bottom) / spec.pip_size, 1),
                        }
                    )
    fvgs = fvgs[-5:]

    # 4. Order Blocks (last opposite candle before an impulse >= 1.25 * ATR; wick mitigation check)
    order_blocks: List[Dict[str, Any]] = []
    if atr > 0:
        for i in range(max(2, n - 80), n - 1):
            move = closes[i + 1] - opens[i + 1]
            if abs(move) >= eff_atr * 1.25:
                if move > 0 and closes[i] < opens[i]:
                    top, bottom = float(highs[i]), float(lows[i])
                    mitigated = bool(np.any(lows[i + 2 :] < bottom)) if i + 2 < n else False
                    if not mitigated:
                        order_blocks.append(
                            {
                                "type": "BULLISH_OB",
                                "top": round(top, digits),
                                "bottom": round(bottom, digits),
                                "time": int(times[i]),
                                "strength": round(min(100, (abs(move) / max(eff_atr, 1e-9)) * 45), 0),
                            }
                        )
                elif move < 0 and closes[i] > opens[i]:
                    top, bottom = float(highs[i]), float(lows[i])
                    mitigated = bool(np.any(highs[i + 2 :] > top)) if i + 2 < n else False
                    if not mitigated:
                        order_blocks.append(
                            {
                                "type": "BEARISH_OB",
                                "top": round(top, digits),
                                "bottom": round(bottom, digits),
                                "time": int(times[i]),
                                "strength": round(min(100, (abs(move) / max(eff_atr, 1e-9)) * 45), 0),
                            }
                        )
    order_blocks = order_blocks[-4:]

    # 5. Clustered Support & Resistance Zones
    raw_levels = sorted([s["price"] for s in swing_highs[-20:]] + [s["price"] for s in swing_lows[-20:]])
    tol = eff_atr * 0.75
    clusters: List[List[float]] = []
    for lvl in raw_levels:
        if clusters and abs(lvl - float(np.mean(clusters[-1]))) <= tol:
            clusters[-1].append(lvl)
        else:
            clusters.append([lvl])

    sr_zones: List[Dict[str, Any]] = []
    for cl in clusters:
        mean_p = float(np.mean(cl))
        role = "RESISTANCE" if mean_p > last_close else "SUPPORT"
        dist_pips = round((mean_p - last_close) / spec.pip_size, 1)
        sr_zones.append(
            {
                "price": round(mean_p, digits),
                "role": role,
                "touches": len(cl),
                "strength": min(100, len(cl) * 28 + 20),
                "distance_pips": dist_pips,
            }
        )
    supports = sorted([z for z in sr_zones if z["role"] == "SUPPORT"], key=lambda x: -x["price"])[:3]
    resistances = sorted([z for z in sr_zones if z["role"] == "RESISTANCE"], key=lambda x: x["price"])[:3]

    # 6. Candlestick Patterns (skip flat zero-range bars)
    patterns: List[Dict[str, str]] = []
    if n >= 3:
        o1, h1, l1, c1 = float(opens[-1]), float(highs[-1]), float(lows[-1]), float(closes[-1])
        o2, h2, l2, c2 = float(opens[-2]), float(highs[-2]), float(lows[-2]), float(closes[-2])
        rng1 = h1 - l1
        if rng1 > 0:
            body1 = abs(c1 - o1)
            upper_wick = h1 - max(o1, c1)
            lower_wick = min(o1, c1) - l1
            if body1 / rng1 < 0.14:
                patterns.append({"name": "Doji Indecision", "bias": "NEUTRAL"})
            if lower_wick >= body1 * 2.1 and upper_wick <= rng1 * 0.28 and body1 > 0:
                patterns.append({"name": "Bullish Pin Bar / Hammer", "bias": "BULLISH"})
            if upper_wick >= body1 * 2.1 and lower_wick <= rng1 * 0.28 and body1 > 0:
                patterns.append({"name": "Bearish Shooting Star", "bias": "BEARISH"})
            if c2 < o2 and c1 > o1 and o1 <= c2 and c1 >= o2 and body1 > abs(c2 - o2):
                patterns.append({"name": "Bullish Engulfing", "bias": "BULLISH"})
            if c2 > o2 and c1 < o1 and o1 >= c2 and c1 <= o2 and body1 > abs(c2 - o2):
                patterns.append({"name": "Bearish Engulfing", "bias": "BEARISH"})
            if h1 <= h2 and l1 >= l2:
                patterns.append({"name": "Inside Bar Compression", "bias": "NEUTRAL"})

    # 7. True UTC Daily Pivot Points (None if <2 UTC calendar days present)
    pivots = _compute_daily_pivots(df, digits) or {}

    return {
        "structure_trend": trend_dir,
        "structure_events": structure_events,
        "fvgs": fvgs,
        "order_blocks": order_blocks,
        "sr_zones": supports + resistances,
        "nearest_support": supports[0] if supports else None,
        "nearest_resistance": resistances[0] if resistances else None,
        "patterns": patterns,
        "pivots": pivots,
        "swings": {
            "highs": swing_highs[-6:],
            "lows": swing_lows[-6:],
        },
    }


def compute_usd_strength_and_correlation(bars_by_symbol: Dict[str, pd.DataFrame]) -> Dict[str, Any]:
    """Compute relative currency strength vs USD + UTC-timestamp-aligned 5x5 correlation."""
    ret_by_time: Dict[str, pd.Series] = {}
    strength_scores: List[Dict[str, Any]] = []

    for sym in PAIRS:
        df = bars_by_symbol.get(sym)
        if df is None or len(df) < 25:
            continue
        ts_idx = pd.to_datetime(df["time"].astype("int64"), unit="s", utc=True)
        closes = pd.Series(df["close"].astype(float).values, index=ts_idx).groupby(level=0).last().sort_index()
        rets = closes.pct_change().replace([np.inf, -np.inf], np.nan).dropna()
        ret_by_time[sym] = rets

        r6 = (float(closes.iloc[-1]) / float(closes.iloc[-7]) - 1.0) * 100.0 if len(closes) >= 7 and closes.iloc[-7] > 0 else 0.0
        r20 = (float(closes.iloc[-1]) / float(closes.iloc[-21]) - 1.0) * 100.0 if len(closes) >= 21 and closes.iloc[-21] > 0 else 0.0
        vol = float(rets.tail(30).std() * 100.0) if len(rets) >= 30 else 0.15
        if not np.isfinite(vol) or vol <= 1e-6:
            score = 50.0
        else:
            z_score = (0.55 * r6 + 0.45 * r20) / max(vol * 2.2, 0.05)
            score = max(0.0, min(100.0, 50.0 + z_score * 22.0))
        strength_scores.append(
            {
                "symbol": sym,
                "base": sym[:3],
                "score": round(score, 1),
                "change_6": round(r6, 3),
                "change_20": round(r20, 3),
                "accent": PAIR_SPECS[sym].accent,
            }
        )

    avg_xxx = float(np.mean([s["score"] for s in strength_scores])) if strength_scores else 50.0
    usd_score = round(max(0.0, min(100.0, 100.0 - avg_xxx)), 1)

    corr_labels = [sym for sym in PAIRS if sym in ret_by_time]
    matrix: List[List[float]] = []
    aligned_bars = 0
    if len(corr_labels) >= 2:
        aligned = pd.concat({sym: ret_by_time[sym] for sym in corr_labels}, axis=1, join="inner").dropna()
        aligned = aligned.tail(120)
        aligned_bars = int(len(aligned))
        if aligned_bars >= 15:
            corr_df = aligned.corr().fillna(0.0)
            for r_sym in corr_labels:
                matrix.append([round(float(corr_df.loc[r_sym, c_sym]), 2) for c_sym in corr_labels])

    return {
        "usd_index_score": usd_score,
        "usd_bias": "STRONG USD" if usd_score >= 58 else ("WEAK USD" if usd_score <= 42 else "BALANCED USD"),
        "pairs_strength": sorted(strength_scores, key=lambda x: -x["score"]),
        "correlation": {
            "labels": corr_labels if matrix else [],
            "matrix": matrix,
            "aligned_bars": aligned_bars,
            "method": "UTC timestamp inner join",
        },
    }
