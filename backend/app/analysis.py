"""Technical indicators, Smart Money Concepts (SMC), candlesticks, USD strength, and correlation engine."""

from __future__ import annotations

from typing import Any, Dict, List

import numpy as np
import pandas as pd

from .config import PAIRS, PAIR_SPECS


def compute_indicators(df: pd.DataFrame, symbol: str) -> pd.DataFrame:
    """Adds vectorized technical indicators to a copy of the OHLCV DataFrame."""
    spec = PAIR_SPECS[symbol]
    d = df.copy()
    c = d["close"]
    h = d["high"]
    l = d["low"]

    d["ema20"] = c.ewm(span=20, adjust=False).mean()
    d["ema50"] = c.ewm(span=50, adjust=False).mean()
    d["ema200"] = c.ewm(span=200, adjust=False).mean()

    # RSI (14) using Wilder's smoothing
    delta = c.diff()
    gain = delta.clip(lower=0.0)
    loss = (-delta).clip(lower=0.0)
    avg_gain = gain.ewm(alpha=1 / 14, min_periods=14, adjust=False).mean()
    avg_loss = loss.ewm(alpha=1 / 14, min_periods=14, adjust=False).mean()
    rs = avg_gain / avg_loss.replace(0, np.nan)
    d["rsi"] = (100.0 - (100.0 / (1.0 + rs))).fillna(50.0)

    # MACD (12, 26, 9)
    ema12 = c.ewm(span=12, adjust=False).mean()
    ema26 = c.ewm(span=26, adjust=False).mean()
    d["macd"] = ema12 - ema26
    d["macd_signal"] = d["macd"].ewm(span=9, adjust=False).mean()
    d["macd_hist"] = d["macd"] - d["macd_signal"]

    # Bollinger Bands (20, 2)
    bb_mid = c.rolling(20, min_periods=1).mean()
    bb_std = c.rolling(20, min_periods=1).std().fillna(0.0)
    d["bb_mid"] = bb_mid
    d["bb_upper"] = bb_mid + 2.0 * bb_std
    d["bb_lower"] = bb_mid - 2.0 * bb_std
    d["bb_pct"] = ((c - d["bb_lower"]) / (d["bb_upper"] - d["bb_lower"]).replace(0, np.nan)).fillna(0.5)
    d["bb_width"] = ((d["bb_upper"] - d["bb_lower"]) / bb_mid.replace(0, np.nan)).fillna(0.0)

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
    d["atr"] = tr.ewm(alpha=1 / 14, min_periods=1, adjust=False).mean()

    # ADX (14) + DI
    up_move = h.diff()
    dn_move = -l.diff()
    plus_dm = np.where((up_move > dn_move) & (up_move > 0), up_move, 0.0)
    minus_dm = np.where((dn_move > up_move) & (dn_move > 0), dn_move, 0.0)
    plus_di = 100.0 * pd.Series(plus_dm, index=d.index).ewm(alpha=1 / 14, adjust=False).mean() / d["atr"].replace(0, np.nan)
    minus_di = 100.0 * pd.Series(minus_dm, index=d.index).ewm(alpha=1 / 14, adjust=False).mean() / d["atr"].replace(0, np.nan)
    dx = (100.0 * (plus_di - minus_di).abs() / (plus_di + minus_di).replace(0, np.nan)).fillna(0.0)
    d["plus_di"] = plus_di.fillna(20.0)
    d["minus_di"] = minus_di.fillna(20.0)
    d["adx"] = dx.ewm(alpha=1 / 14, adjust=False).mean().fillna(20.0)

    # Stochastic RSI (14, 3, 3)
    rsi_min = d["rsi"].rolling(14, min_periods=1).min()
    rsi_max = d["rsi"].rolling(14, min_periods=1).max()
    stoch_rsi = ((d["rsi"] - rsi_min) / (rsi_max - rsi_min).replace(0, np.nan)).fillna(0.5) * 100.0
    d["stoch_rsi_k"] = stoch_rsi.rolling(3, min_periods=1).mean()
    d["stoch_rsi_d"] = d["stoch_rsi_k"].rolling(3, min_periods=1).mean()

    # Round price overlays neatly
    for col in ("ema20", "ema50", "ema200", "bb_mid", "bb_upper", "bb_lower", "atr"):
        d[col] = d[col].round(spec.digits + (1 if col == "atr" else 0))
    return d


def detect_smc_structure(df: pd.DataFrame, symbol: str) -> Dict[str, Any]:
    """Detects Swing Highs/Lows, BOS/CHoCH, Fair Value Gaps, Order Blocks, S/R Zones, and candle patterns."""
    spec = PAIR_SPECS[symbol]
    n = len(df)
    highs = df["high"].values
    lows = df["low"].values
    opens = df["open"].values
    closes = df["close"].values
    times = df["time"].values
    last_close = float(closes[-1])
    atr = float(df["atr"].iloc[-1]) if "atr" in df.columns else max(spec.pip_size * 10, last_close * 0.002)

    # 1. Fractal Swings (window = 3)
    swing_highs: List[Dict[str, Any]] = []
    swing_lows: List[Dict[str, Any]] = []
    w = 3
    for i in range(w, n - w):
        if highs[i] == max(highs[i - w : i + w + 1]):
            swing_highs.append({"index": i, "time": int(times[i]), "price": round(float(highs[i]), spec.digits)})
        if lows[i] == min(lows[i - w : i + w + 1]):
            swing_lows.append({"index": i, "time": int(times[i]), "price": round(float(lows[i]), spec.digits)})

    # 2. Structure events (BOS / CHoCH) from recent swings
    structure_events: List[Dict[str, Any]] = []
    trend_dir = "NEUTRAL"
    if len(swing_highs) >= 2 and len(swing_lows) >= 2:
        prev_sh, last_sh = swing_highs[-2], swing_highs[-1]
        prev_sl, last_sl = swing_lows[-2], swing_lows[-1]
        if last_sh["price"] > prev_sh["price"] and last_sl["price"] > prev_sl["price"]:
            trend_dir = "BULLISH"
        elif last_sh["price"] < prev_sh["price"] and last_sl["price"] < prev_sl["price"]:
            trend_dir = "BEARISH"

    # Scan last 60 bars for clean breaks of prior swing highs/lows
    last_state = 0  # 1 bullish, -1 bearish
    sh_idx = 0
    sl_idx = 0
    active_sh = None
    active_sl = None
    for i in range(max(w, n - 80), n):
        while sh_idx < len(swing_highs) and swing_highs[sh_idx]["index"] < i - 1:
            active_sh = swing_highs[sh_idx]
            sh_idx += 1
        while sl_idx < len(swing_lows) and swing_lows[sl_idx]["index"] < i - 1:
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

    # 3. Fair Value Gaps (3-candle imbalance, unmitigated preferred)
    fvgs: List[Dict[str, Any]] = []
    min_gap = atr * 0.18
    for i in range(max(2, n - 90), n):
        # Bullish FVG: bar[i].low > bar[i-2].high
        if lows[i] > highs[i - 2] + min_gap:
            top = float(lows[i])
            bottom = float(highs[i - 2])
            mitigated = bool(np.any(lows[i + 1 :] <= bottom)) if i + 1 < n else False
            if not mitigated:
                fvgs.append(
                    {
                        "type": "BULLISH_FVG",
                        "top": round(top, spec.digits),
                        "bottom": round(bottom, spec.digits),
                        "mid": round((top + bottom) / 2.0, spec.digits),
                        "time": int(times[i - 1]),
                        "size_pips": round((top - bottom) / spec.pip_size, 1),
                    }
                )
        # Bearish FVG: bar[i].high < bar[i-2].low
        elif highs[i] < lows[i - 2] - min_gap:
            top = float(lows[i - 2])
            bottom = float(highs[i])
            mitigated = bool(np.any(highs[i + 1 :] >= top)) if i + 1 < n else False
            if not mitigated:
                fvgs.append(
                    {
                        "type": "BEARISH_FVG",
                        "top": round(top, spec.digits),
                        "bottom": round(bottom, spec.digits),
                        "mid": round((top + bottom) / 2.0, spec.digits),
                        "time": int(times[i - 1]),
                        "size_pips": round((top - bottom) / spec.pip_size, 1),
                    }
                )
    fvgs = fvgs[-5:]

    # 4. Order Blocks (last opposite candle before an impulse > 1.35 * ATR)
    order_blocks: List[Dict[str, Any]] = []
    for i in range(max(2, n - 80), n - 1):
        move = closes[i + 1] - opens[i + 1]
        if abs(move) >= atr * 1.25:
            if move > 0 and closes[i] < opens[i]:
                top, bottom = float(highs[i]), float(lows[i])
                broken = bool(np.any(closes[i + 2 :] < bottom)) if i + 2 < n else False
                if not broken:
                    order_blocks.append(
                        {
                            "type": "BULLISH_OB",
                            "top": round(top, spec.digits),
                            "bottom": round(bottom, spec.digits),
                            "time": int(times[i]),
                            "strength": round(min(100, (abs(move) / max(atr, 1e-9)) * 45), 0),
                        }
                    )
            elif move < 0 and closes[i] > opens[i]:
                top, bottom = float(highs[i]), float(lows[i])
                broken = bool(np.any(closes[i + 2 :] > top)) if i + 2 < n else False
                if not broken:
                    order_blocks.append(
                        {
                            "type": "BEARISH_OB",
                            "top": round(top, spec.digits),
                            "bottom": round(bottom, spec.digits),
                            "time": int(times[i]),
                            "strength": round(min(100, (abs(move) / max(atr, 1e-9)) * 45), 0),
                        }
                    )
    order_blocks = order_blocks[-4:]

    # 5. Clustered Support & Resistance Zones
    raw_levels = [s["price"] for s in swing_highs[-20:]] + [s["price"] for s in swing_lows[-20:]]
    raw_levels.sort()
    tol = atr * 0.75
    clusters: List[List[float]] = []
    for lvl in raw_levels:
        if clusters and abs(lvl - np.mean(clusters[-1])) <= tol:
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
                "price": round(mean_p, spec.digits),
                "role": role,
                "touches": len(cl),
                "strength": min(100, len(cl) * 28 + 20),
                "distance_pips": dist_pips,
            }
        )
    # Keep closest 3 supports and 3 resistances
    supports = sorted([z for z in sr_zones if z["role"] == "SUPPORT"], key=lambda x: -x["price"])[:3]
    resistances = sorted([z for z in sr_zones if z["role"] == "RESISTANCE"], key=lambda x: x["price"])[:3]
    sr_selected = supports + resistances

    # 6. Candlestick Patterns (last 3 bars)
    patterns: List[Dict[str, str]] = []
    if n >= 3:
        o1, h1, l1, c1 = float(opens[-1]), float(highs[-1]), float(lows[-1]), float(closes[-1])
        o2, h2, l2, c2 = float(opens[-2]), float(highs[-2]), float(lows[-2]), float(closes[-2])
        body1 = abs(c1 - o1)
        rng1 = max(h1 - l1, spec.point_size)
        upper_wick = h1 - max(o1, c1)
        lower_wick = min(o1, c1) - l1

        if body1 / rng1 < 0.14:
            patterns.append({"name": "Doji Indecision", "bias": "NEUTRAL"})
        if lower_wick >= body1 * 2.1 and upper_wick <= rng1 * 0.28:
            patterns.append({"name": "Bullish Pin Bar / Hammer", "bias": "BULLISH"})
        if upper_wick >= body1 * 2.1 and lower_wick <= rng1 * 0.28:
            patterns.append({"name": "Bearish Shooting Star", "bias": "BEARISH"})
        if c2 < o2 and c1 > o1 and o1 <= c2 and c1 >= o2 and body1 > abs(c2 - o2):
            patterns.append({"name": "Bullish Engulfing", "bias": "BULLISH"})
        if c2 > o2 and c1 < o1 and o1 >= c2 and c1 <= o2 and body1 > abs(c2 - o2):
            patterns.append({"name": "Bearish Engulfing", "bias": "BEARISH"})
        if h1 <= h2 and l1 >= l2:
            patterns.append({"name": "Inside Bar Compression", "bias": "NEUTRAL"})

    # 7. Classic Daily Pivot Points (from last 24 bars fallback)
    piv_window = df.tail(24)
    ph, pl, pc = float(piv_window["high"].max()), float(piv_window["low"].min()), float(piv_window["close"].iloc[-1])
    pp = (ph + pl + pc) / 3.0
    pivots = {
        "P": round(pp, spec.digits),
        "R1": round(2 * pp - pl, spec.digits),
        "R2": round(pp + (ph - pl), spec.digits),
        "S1": round(2 * pp - ph, spec.digits),
        "S2": round(pp - (ph - pl), spec.digits),
    }

    return {
        "structure_trend": trend_dir,
        "structure_events": structure_events,
        "fvgs": fvgs,
        "order_blocks": order_blocks,
        "sr_zones": sr_selected,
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
    """Since all 5 instruments are XXX/USD, compute relative currency strength vs USD + 5x5 correlation."""
    ret_series: Dict[str, pd.Series] = {}
    strength_scores: List[Dict[str, Any]] = []

    for sym in PAIRS:
        df = bars_by_symbol.get(sym)
        if df is None or len(df) < 25:
            continue
        closes = df["close"].astype(float)
        rets = closes.pct_change().dropna()
        ret_series[sym] = rets.reset_index(drop=True)

        # Blend short (6-bar), medium (20-bar), and slow (48-bar) normalized momentum
        r6 = (float(closes.iloc[-1]) / float(closes.iloc[-7]) - 1.0) * 100.0 if len(closes) >= 7 else 0.0
        r20 = (float(closes.iloc[-1]) / float(closes.iloc[-21]) - 1.0) * 100.0 if len(closes) >= 21 else 0.0
        vol = float(rets.tail(30).std() * 100.0) if len(rets) >= 30 else 0.15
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

    # USD strength is inverse of the average XXX/USD momentum!
    avg_xxx = float(np.mean([s["score"] for s in strength_scores])) if strength_scores else 50.0
    usd_score = round(max(0.0, min(100.0, 100.0 - avg_xxx)), 1)

    # 5x5 rolling correlation matrix
    min_len = min((len(s) for s in ret_series.values()), default=0)
    matrix: List[List[float]] = []
    corr_labels = [sym for sym in PAIRS if sym in ret_series]
    if min_len >= 15 and len(corr_labels) >= 2:
        aligned = pd.DataFrame({sym: ret_series[sym].tail(min(min_len, 80)).values for sym in corr_labels})
        corr_df = aligned.corr().fillna(0.0)
        for r_sym in corr_labels:
            matrix.append([round(float(corr_df.loc[r_sym, c_sym]), 2) for c_sym in corr_labels])

    return {
        "usd_index_score": usd_score,
        "usd_bias": "STRONG USD" if usd_score >= 58 else ("WEAK USD" if usd_score <= 42 else "BALANCED USD"),
        "pairs_strength": sorted(strength_scores, key=lambda x: -x["score"]),
        "correlation": {
            "labels": corr_labels,
            "matrix": matrix,
        },
    }
