"""Hybrid ML Ensemble predictor, trade-plan builder, and walk-forward backtester."""

from __future__ import annotations

import math
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import pandas as pd
from sklearn.ensemble import GradientBoostingClassifier, RandomForestClassifier
from sklearn.preprocessing import StandardScaler

from .analysis import compute_indicators, detect_smc_structure
from .config import PAIR_SPECS, TIMEFRAME_SECONDS


FEATURE_COLS = [
    "ret_1",
    "ret_3",
    "ret_6",
    "ema20_dist",
    "ema50_dist",
    "ema_spread",
    "rsi_norm",
    "macd_hist_norm",
    "bb_pct",
    "bb_width",
    "adx_norm",
    "di_diff",
    "body_ratio",
    "wick_imb",
    "vol_ratio",
    "stoch_k_norm",
]

FEATURE_LABELS = {
    "ret_1": "1-Bar Return",
    "ret_3": "3-Bar Momentum",
    "ret_6": "6-Bar Momentum",
    "ema20_dist": "Price vs EMA 20",
    "ema50_dist": "Price vs EMA 50",
    "ema_spread": "EMA 20/50 Spread",
    "rsi_norm": "RSI (14)",
    "macd_hist_norm": "MACD Histogram",
    "bb_pct": "Bollinger %B",
    "bb_width": "Volatility Width",
    "adx_norm": "ADX Trend Strength",
    "di_diff": "+DI / -DI Spread",
    "body_ratio": "Candle Body Ratio",
    "wick_imb": "Wick Pressure",
    "vol_ratio": "Relative Volume",
    "stoch_k_norm": "Stochastic RSI",
}

_model_cache_lock = threading.Lock()
_model_cache: Dict[Tuple[str, str, str], Dict[str, Any]] = {}


def _build_features(ind: pd.DataFrame) -> pd.DataFrame:
    c = ind["close"].astype(float)
    o = ind["open"].astype(float)
    h = ind["high"].astype(float)
    l = ind["low"].astype(float)
    atr = ind["atr"].astype(float).replace(0, np.nan).bfill().ffill().clip(lower=1e-9)
    rng = (h - l).replace(0, np.nan).fillna(atr).clip(lower=1e-9)
    vol_ma = ind["volume"].astype(float).rolling(20, min_periods=1).mean().clip(lower=1.0)

    upper_wick = h - np.maximum(o, c)
    lower_wick = np.minimum(o, c) - l

    feat = pd.DataFrame(index=ind.index)
    feat["ret_1"] = c.pct_change(1).fillna(0.0) * 100.0
    feat["ret_3"] = c.pct_change(3).fillna(0.0) * 100.0
    feat["ret_6"] = c.pct_change(6).fillna(0.0) * 100.0
    feat["ema20_dist"] = (c - ind["ema20"]) / atr
    feat["ema50_dist"] = (c - ind["ema50"]) / atr
    feat["ema_spread"] = (ind["ema20"] - ind["ema50"]) / atr
    feat["rsi_norm"] = (ind["rsi"] - 50.0) / 50.0
    feat["macd_hist_norm"] = ind["macd_hist"] / atr
    feat["bb_pct"] = ind["bb_pct"].fillna(0.5) - 0.5
    feat["bb_width"] = ind["bb_width"].fillna(0.0) * 100.0
    feat["adx_norm"] = (ind["adx"] - 25.0) / 25.0
    feat["di_diff"] = (ind["plus_di"] - ind["minus_di"]) / 50.0
    feat["body_ratio"] = (c - o) / rng
    feat["wick_imb"] = (lower_wick - upper_wick) / rng
    feat["vol_ratio"] = (ind["volume"].astype(float) / vol_ma).clip(0.0, 5.0) - 1.0
    feat["stoch_k_norm"] = (ind["stoch_rsi_k"] - 50.0) / 50.0
    return feat.replace([np.inf, -np.inf], 0.0).fillna(0.0)


def _train_or_get_model(
    symbol: str, timeframe: str, source: str, ind: pd.DataFrame, horizon: int = 5
) -> Dict[str, Any]:
    cache_key = (symbol, timeframe, source)
    bar_sig = (len(ind), int(ind["time"].iloc[-1]) // 60)
    now = time.time()

    with _model_cache_lock:
        cached = _model_cache.get(cache_key)
        if cached and cached["bar_sig"] == bar_sig and (now - cached["trained_at"]) < 45:
            return cached

    feat = _build_features(ind)
    closes = ind["close"].astype(float)
    atrs = ind["atr"].astype(float).clip(lower=1e-9)

    fwd_ret = (closes.shift(-horizon) - closes) / atrs
    # 3-class target: 0 = Down, 1 = Neutral, 2 = Up
    threshold = 0.45
    y = np.where(fwd_ret > threshold, 2, np.where(fwd_ret < -threshold, 0, 1))

    valid_end = max(30, len(ind) - horizon)
    X_all = feat.iloc[20:valid_end][FEATURE_COLS].values
    y_all = y[20:valid_end]

    if len(X_all) < 60 or len(np.unique(y_all)) < 2:
        result = {
            "bar_sig": bar_sig,
            "trained_at": now,
            "model_ready": False,
            "oos_accuracy": 0.0,
            "feature_importance": [],
            "rf": None,
            "gb": None,
            "scaler": None,
            "classes": [0, 1, 2],
        }
        with _model_cache_lock:
            _model_cache[cache_key] = result
        return result

    split = int(len(X_all) * 0.72)
    X_train, y_train = X_all[:split], y_all[:split]
    X_test, y_test = X_all[split:], y_all[split:]

    scaler = StandardScaler()
    X_tr_s = scaler.fit_transform(X_train)
    X_te_s = scaler.transform(X_test)

    rf = RandomForestClassifier(
        n_estimators=90,
        max_depth=5,
        min_samples_leaf=4,
        random_state=42,
        n_jobs=1,
    )
    gb = GradientBoostingClassifier(
        n_estimators=70,
        learning_rate=0.055,
        max_depth=3,
        random_state=42,
    )
    rf.fit(X_tr_s, y_train)
    gb.fit(X_tr_s, y_train)

    # Evaluate OOS directional accuracy
    p_rf = _expand_proba(rf, X_te_s)
    p_gb = _expand_proba(gb, X_te_s)
    p_ens = 0.52 * p_rf + 0.48 * p_gb
    pred_cls = np.argmax(p_ens, axis=1)
    oos_acc = float(np.mean(pred_cls == y_test)) * 100.0 if len(y_test) else 0.0

    # Refit on full available history for live inference
    X_full_s = scaler.fit_transform(X_all)
    rf.fit(X_full_s, y_all)
    gb.fit(X_full_s, y_all)

    imp = 0.55 * rf.feature_importances_ + 0.45 * gb.feature_importances_
    fi_list = [
        {"feature": FEATURE_LABELS[col], "key": col, "importance": round(float(val) * 100.0, 1)}
        for col, val in sorted(zip(FEATURE_COLS, imp), key=lambda x: -x[1])[:8]
    ]

    result = {
        "bar_sig": bar_sig,
        "trained_at": now,
        "model_ready": True,
        "oos_accuracy": round(oos_acc, 1),
        "sample_size": int(len(X_all)),
        "feature_importance": fi_list,
        "rf": rf,
        "gb": gb,
        "scaler": scaler,
    }
    with _model_cache_lock:
        _model_cache[cache_key] = result
    return result


def _expand_proba(clf: Any, X: np.ndarray) -> np.ndarray:
    raw = clf.predict_proba(X)
    out = np.zeros((X.shape[0], 3), dtype=float)
    for idx, cls in enumerate(clf.classes_):
        out[:, int(cls)] = raw[:, idx]
    return out


def analyze_symbol(
    symbol: str,
    timeframe: str,
    df: pd.DataFrame,
    source: str,
    include_bars: bool = True,
    horizon: int = 5,
) -> Dict[str, Any]:
    """Full institutional analysis + ML prediction + Trade Plan + Chart Overlays."""
    spec = PAIR_SPECS[symbol]
    ind = compute_indicators(df, symbol)
    smc = detect_smc_structure(ind, symbol)
    feat = _build_features(ind)
    model_pack = _train_or_get_model(symbol, timeframe, source, ind, horizon=horizon)

    last = ind.iloc[-1]
    prev = ind.iloc[-2] if len(ind) >= 2 else last
    price = float(last["close"])
    atr = float(max(float(last["atr"]), spec.pip_size * 4))
    ema20 = float(last["ema20"])
    ema50 = float(last["ema50"])
    ema200 = float(last["ema200"])
    rsi = float(last["rsi"])
    macd = float(last["macd"])
    macd_sig = float(last["macd_signal"])
    macd_hist = float(last["macd_hist"])
    prev_hist = float(prev["macd_hist"])
    adx = float(last["adx"])
    bb_pct = float(last["bb_pct"])
    stoch_k = float(last["stoch_rsi_k"])

    # --- ML Probabilities ---
    if model_pack["model_ready"]:
        x_latest = feat.iloc[[-1]][FEATURE_COLS].values
        x_s = model_pack["scaler"].transform(x_latest)
        probs = (
            0.52 * _expand_proba(model_pack["rf"], x_s)[0]
            + 0.48 * _expand_proba(model_pack["gb"], x_s)[0]
        )
        p_down, p_flat, p_up = float(probs[0]), float(probs[1]), float(probs[2])
    else:
        p_down, p_flat, p_up = 0.33, 0.34, 0.33

    # --- Explainable Pillar Sub-Scores (-100 bearish ... +100 bullish, mapped to 0..100 for UI) ---
    # 1. Trend Score
    trend_pts = 0.0
    trend_pts += 30.0 if price > ema20 else -30.0
    trend_pts += 30.0 if ema20 > ema50 else -30.0
    trend_pts += 25.0 if ema50 > ema200 else -25.0
    trend_pts += 15.0 if ema20 > float(ind["ema20"].iloc[-4]) else -15.0
    trend_score = round(max(0.0, min(100.0, 50.0 + trend_pts * 0.48)), 1)

    # 2. Momentum Score
    mom_pts = 0.0
    mom_pts += (rsi - 50.0) * 1.15
    if rsi > 74:
        mom_pts -= 18.0  # overbought exhaustion check
    elif rsi < 26:
        mom_pts += 18.0  # oversold bounce check
    mom_pts += 22.0 if macd > macd_sig else -22.0
    mom_pts += 18.0 if macd_hist > prev_hist else -18.0
    mom_pts += (stoch_k - 50.0) * 0.35
    mom_score = round(max(0.0, min(100.0, 50.0 + mom_pts * 0.48)), 1)

    # 3. Structure & SMC Score
    smc_pts = 0.0
    if smc["structure_trend"] == "BULLISH":
        smc_pts += 38.0
    elif smc["structure_trend"] == "BEARISH":
        smc_pts -= 38.0
    if smc["structure_events"]:
        ev = smc["structure_events"][-1]
        w_ev = 32.0 if ev["type"] == "CHoCH" else 24.0
        smc_pts += w_ev if ev["direction"] == "BULLISH" else -w_ev
    for fvg in smc["fvgs"][-3:]:
        smc_pts += 10.0 if fvg["type"] == "BULLISH_FVG" else -10.0
    for pat in smc["patterns"]:
        smc_pts += 14.0 if pat["bias"] == "BULLISH" else (-14.0 if pat["bias"] == "BEARISH" else 0.0)
    smc_score = round(max(0.0, min(100.0, 50.0 + smc_pts * 0.46)), 1)

    # 4. ML Model Score
    ml_edge = p_up - p_down
    ml_score = round(max(0.0, min(100.0, 50.0 + ml_edge * 68.0)), 1)

    # 5. Volatility / Regime Clarity Score (0..100 readiness)
    vol_score = round(max(18.0, min(98.0, 35.0 + adx * 1.45 - abs(bb_pct - 0.5) * 18.0)), 1)

    # Weighted composite bias (-100 .. +100)
    dir_composite = (
        (trend_score - 50.0) * 0.28
        + (mom_score - 50.0) * 0.20
        + (smc_score - 50.0) * 0.24
        + (ml_score - 50.0) * 0.28
    ) * 2.0  # roughly -100..+100

    # Confidence combines directional strength + ADX trend clarity + agreement
    pillar_signs = [
        1 if s >= 52 else (-1 if s <= 48 else 0)
        for s in (trend_score, mom_score, smc_score, ml_score)
    ]
    agreement = abs(sum(pillar_signs)) / 4.0  # 0..1
    confidence = round(
        max(38.0, min(96.0, 44.0 + abs(dir_composite) * 0.42 + agreement * 16.0 + max(0.0, adx - 18.0) * 0.28)),
        1,
    )

    if dir_composite >= 28:
        bias = "STRONG BUY"
        side = "BUY"
    elif dir_composite >= 10:
        bias = "BUY"
        side = "BUY"
    elif dir_composite <= -28:
        bias = "STRONG SELL"
        side = "SELL"
    elif dir_composite <= -10:
        bias = "SELL"
        side = "SELL"
    else:
        bias = "NEUTRAL"
        side = "BUY" if dir_composite >= 0 else "SELL"

    # --- Trade Plan (Signals-Only: Structure + ATR aware Entry / SL / TP1 / TP2 / TP3) ---
    entry_low = price - atr * 0.15
    entry_high = price + atr * 0.15
    if side == "BUY":
        sl_atr = price - atr * 1.45
        if smc["nearest_support"] and (price - smc["nearest_support"]["price"]) < atr * 2.2:
            sl_price = min(sl_atr, smc["nearest_support"]["price"] - atr * 0.35)
        else:
            sl_price = sl_atr
        risk = max(atr * 0.85, price - sl_price)
        sl_price = price - risk
        tp1 = price + risk * 1.5
        tp2 = price + risk * 2.5
        tp3 = price + risk * 3.5
    else:
        sl_atr = price + atr * 1.45
        if smc["nearest_resistance"] and (smc["nearest_resistance"]["price"] - price) < atr * 2.2:
            sl_price = max(sl_atr, smc["nearest_resistance"]["price"] + atr * 0.35)
        else:
            sl_price = sl_atr
        risk = max(atr * 0.85, sl_price - price)
        sl_price = price + risk
        tp1 = price - risk * 1.5
        tp2 = price - risk * 2.5
        tp3 = price - risk * 3.5

    rr_ratio = round((abs(tp2 - price) / max(risk, 1e-9)), 2)

    # --- Plain-English Thesis ---
    thesis: List[str] = []
    if ema20 > ema50 > ema200:
        thesis.append("Full bullish EMA ribbon (20 > 50 > 200) confirms primary uptrend.")
    elif ema20 < ema50 < ema200:
        thesis.append("Full bearish EMA ribbon (20 < 50 < 200) confirms primary downtrend.")
    else:
        thesis.append(f"Mixed EMA alignment; price is {'above' if price > ema20 else 'below'} EMA 20 with ADX at {adx:.1f}.")

    if smc["structure_events"]:
        ev = smc["structure_events"][-1]
        thesis.append(f"Recent {ev['direction'].title()} {ev['type']} at {ev['price']:.{spec.digits}f} guides structure bias.")
    if smc["fvgs"]:
        fg = smc["fvgs"][-1]
        fvg_label = "Bullish FVG" if fg["type"] == "BULLISH_FVG" else "Bearish FVG"
        thesis.append(f"Unfilled {fvg_label} zone ({fg['bottom']:.{spec.digits}f}–{fg['top']:.{spec.digits}f}).")
    if model_pack["model_ready"]:
        thesis.append(
            f"ML ensemble estimates {p_up * 100:.0f}% Up / {p_down * 100:.0f}% Down over next {horizon} bars ({model_pack['oos_accuracy']:.1f}% OOS acc)."
        )
    if smc["patterns"]:
        thesis.append(f"Active candle signal: {smc['patterns'][0]['name']}.")

    # --- Forecast Path Cone (next 6 bars) ---
    tf_sec = TIMEFRAME_SECONDS[timeframe]
    last_time = int(last["time"])
    drift_per_bar = (p_up - p_down) * atr * 0.42
    forecast_path = [
        {
            "time": last_time,
            "mid": round(price, spec.digits),
            "upper": round(price, spec.digits),
            "lower": round(price, spec.digits),
        }
    ]
    for step in range(1, 7):
        mid_f = price + drift_per_bar * step * (0.94 ** (step - 1))
        spread_f = atr * 0.58 * math.sqrt(step)
        forecast_path.append(
            {
                "time": last_time + step * tf_sec,
                "mid": round(mid_f, spec.digits),
                "upper": round(mid_f + spread_f, spec.digits),
                "lower": round(mid_f - spread_f, spec.digits),
            }
        )

    # --- Chart payload ---
    bars_payload: List[Dict[str, Any]] = []
    if include_bars:
        for row in ind.itertuples(index=False):
            bars_payload.append(
                {
                    "time": int(row.time),
                    "open": round(float(row.open), spec.digits),
                    "high": round(float(row.high), spec.digits),
                    "low": round(float(row.low), spec.digits),
                    "close": round(float(row.close), spec.digits),
                    "volume": int(row.volume),
                    "ema20": round(float(row.ema20), spec.digits),
                    "ema50": round(float(row.ema50), spec.digits),
                    "ema200": round(float(row.ema200), spec.digits),
                    "bb_upper": round(float(row.bb_upper), spec.digits),
                    "bb_mid": round(float(row.bb_mid), spec.digits),
                    "bb_lower": round(float(row.bb_lower), spec.digits),
                    "rsi": round(float(row.rsi), 2),
                    "macd": round(float(row.macd), spec.digits + 2),
                    "macd_signal": round(float(row.macd_signal), spec.digits + 2),
                    "macd_hist": round(float(row.macd_hist), spec.digits + 2),
                }
            )

    prev_close = float(prev["close"])
    change_pips = round((price - prev_close) / spec.pip_size, 1)

    return {
        "symbol": symbol,
        "display_name": spec.display_name,
        "category": spec.category,
        "accent": spec.accent,
        "digits": spec.digits,
        "pip_size": spec.pip_size,
        "contract_size": spec.contract_size,
        "timeframe": timeframe,
        "source": source,
        "updated_at": int(time.time()),
        "price": round(price, spec.digits),
        "change_pips_bar": change_pips,
        "prediction": {
            "bias": bias,
            "side": side,
            "composite_score": round(dir_composite, 1),
            "confidence": confidence,
            "horizon_bars": horizon,
            "probabilities": {
                "up": round(p_up * 100.0, 1),
                "flat": round(p_flat * 100.0, 1),
                "down": round(p_down * 100.0, 1),
            },
            "pillars": [
                {"label": "Trend", "score": trend_score, "weight": "28%"},
                {"label": "Momentum", "score": mom_score, "weight": "20%"},
                {"label": "SMC Structure", "score": smc_score, "weight": "24%"},
                {"label": "ML Ensemble", "score": ml_score, "weight": "28%"},
                {"label": "Regime Clarity", "score": vol_score, "weight": "Context"},
            ],
            "thesis": thesis,
            "model": {
                "type": "RandomForest + GradientBoosting Soft-Vote",
                "ready": model_pack["model_ready"],
                "oos_accuracy": model_pack["oos_accuracy"],
                "sample_size": model_pack.get("sample_size", 0),
                "feature_importance": model_pack["feature_importance"],
            },
        },
        "trade_plan": {
            "side": side,
            "entry": round(price, spec.digits),
            "entry_zone": [round(entry_low, spec.digits), round(entry_high, spec.digits)],
            "sl": round(sl_price, spec.digits),
            "tp1": round(tp1, spec.digits),
            "tp2": round(tp2, spec.digits),
            "tp3": round(tp3, spec.digits),
            "risk_pips": round(risk / spec.pip_size, 1),
            "tp1_pips": round(abs(tp1 - price) / spec.pip_size, 1),
            "tp2_pips": round(abs(tp2 - price) / spec.pip_size, 1),
            "tp3_pips": round(abs(tp3 - price) / spec.pip_size, 1),
            "rr_tp1": 1.5,
            "rr_tp2": rr_ratio,
            "rr_tp3": 3.5,
            "invalidation": round(sl_price, spec.digits),
        },
        "indicators": {
            "ema20": round(ema20, spec.digits),
            "ema50": round(ema50, spec.digits),
            "ema200": round(ema200, spec.digits),
            "rsi": round(rsi, 2),
            "macd": round(macd, spec.digits + 2),
            "macd_signal": round(macd_sig, spec.digits + 2),
            "macd_hist": round(macd_hist, spec.digits + 2),
            "adx": round(adx, 1),
            "plus_di": round(float(last["plus_di"]), 1),
            "minus_di": round(float(last["minus_di"]), 1),
            "atr": round(atr, spec.digits + 1),
            "atr_pips": round(atr / spec.pip_size, 1),
            "bb_pct": round(bb_pct * 100.0, 1),
            "stoch_rsi_k": round(stoch_k, 1),
        },
        "smc": smc,
        "forecast_path": forecast_path,
        "bars": bars_payload,
    }


def run_walk_forward_backtest(
    symbol: str,
    timeframe: str,
    df: pd.DataFrame,
    source: str,
    rr_target: float = 2.0,
    min_confidence: float = 55.0,
) -> Dict[str, Any]:
    """Chronological walk-forward backtest simulating signal-only setups with spread cost."""
    spec = PAIR_SPECS[symbol]
    ind = compute_indicators(df, symbol)
    feat = _build_features(ind)
    n = len(ind)
    horizon = 10

    if n < 120:
        return {
            "symbol": symbol,
            "timeframe": timeframe,
            "source": source,
            "error": "Need at least 120 bars for walk-forward backtesting.",
            "metrics": {},
            "equity_curve": [],
            "trades": [],
            "feature_importance": [],
        }

    closes = ind["close"].astype(float).values
    highs = ind["high"].astype(float).values
    lows = ind["low"].astype(float).values
    times = ind["time"].astype(int).values
    atrs = ind["atr"].astype(float).clip(lower=spec.pip_size * 4).values
    ema20 = ind["ema20"].astype(float).values
    ema50 = ind["ema50"].astype(float).values
    rsi = ind["rsi"].astype(float).values

    # Build target for ML model
    fwd_ret = (pd.Series(closes).shift(-5) - pd.Series(closes)) / pd.Series(atrs)
    y = np.where(fwd_ret > 0.45, 2, np.where(fwd_ret < -0.45, 0, 1))

    # Strict chronological split: train first 55%, walk-forward test remaining 45%
    train_start = 25
    split = int(n * 0.55)
    X_tr = feat.iloc[train_start:split][FEATURE_COLS].values
    y_tr = y[train_start:split]

    scaler = StandardScaler()
    X_tr_s = scaler.fit_transform(X_tr)
    rf = RandomForestClassifier(n_estimators=90, max_depth=5, min_samples_leaf=4, random_state=42, n_jobs=1)
    gb = GradientBoostingClassifier(n_estimators=70, learning_rate=0.055, max_depth=3, random_state=42)
    rf.fit(X_tr_s, y_tr)
    gb.fit(X_tr_s, y_tr)

    X_te_s = scaler.transform(feat.iloc[split : n - horizon][FEATURE_COLS].values)
    probs_all = 0.52 * _expand_proba(rf, X_te_s) + 0.48 * _expand_proba(gb, X_te_s)

    spread_cost = spec.base_spread_pips * spec.pip_size
    trades: List[Dict[str, Any]] = []
    equity = 100.0
    peak = 100.0
    max_dd = 0.0
    equity_curve = [{"time": int(times[split]), "equity": 100.0}]

    i = split
    while i < n - horizon - 1:
        p_idx = i - split
        p_dn, _, p_up = float(probs_all[p_idx, 0]), float(probs_all[p_idx, 1]), float(probs_all[p_idx, 2])
        trend_bull = ema20[i] > ema50[i]
        trend_bear = ema20[i] < ema50[i]

        edge = (p_up - p_dn) * 100.0
        conf = 48.0 + abs(edge) * 0.65 + (10.0 if (edge > 0 and trend_bull) or (edge < 0 and trend_bear) else 0.0)
        conf = min(95.0, conf)

        side: Optional[str] = None
        if conf >= min_confidence and edge > 8.0 and trend_bull and rsi[i] < 72:
            side = "BUY"
        elif conf >= min_confidence and edge < -8.0 and trend_bear and rsi[i] > 28:
            side = "SELL"

        if side is None:
            i += 1
            continue

        entry = closes[i] + (spread_cost * 0.5 if side == "BUY" else -spread_cost * 0.5)
        risk = atrs[i] * 1.4
        sl = entry - risk if side == "BUY" else entry + risk
        tp = entry + risk * rr_target if side == "BUY" else entry - risk * rr_target

        outcome = "TIME"
        exit_price = closes[i + horizon]
        exit_idx = i + horizon
        for j in range(i + 1, min(n, i + horizon + 1)):
            if side == "BUY":
                if lows[j] <= sl:
                    outcome = "SL"
                    exit_price = sl
                    exit_idx = j
                    break
                if highs[j] >= tp:
                    outcome = "TP"
                    exit_price = tp
                    exit_idx = j
                    break
            else:
                if highs[j] >= sl:
                    outcome = "SL"
                    exit_price = sl
                    exit_idx = j
                    break
                if lows[j] <= tp:
                    outcome = "TP"
                    exit_price = tp
                    exit_idx = j
                    break

        pnl_price = (exit_price - entry) if side == "BUY" else (entry - exit_price)
        pnl_r = round(pnl_price / max(risk, 1e-9), 2)
        # 1% risk per trade equity tracking
        equity = round(equity * (1.0 + pnl_r * 0.01), 2)
        peak = max(peak, equity)
        dd = ((peak - equity) / peak) * 100.0
        max_dd = max(max_dd, dd)

        equity_curve.append({"time": int(times[exit_idx]), "equity": equity})
        trades.append(
            {
                "id": len(trades) + 1,
                "side": side,
                "entry_time": int(times[i]),
                "exit_time": int(times[exit_idx]),
                "entry": round(float(entry), spec.digits),
                "sl": round(float(sl), spec.digits),
                "tp": round(float(tp), spec.digits),
                "exit": round(float(exit_price), spec.digits),
                "outcome": outcome,
                "pnl_r": pnl_r,
                "confidence": round(conf, 1),
            }
        )
        i = exit_idx + 1  # non-overlapping clean setups

    total = len(trades)
    wins = [t for t in trades if t["pnl_r"] > 0]
    losses = [t for t in trades if t["pnl_r"] <= 0]
    gross_win = sum(t["pnl_r"] for t in wins)
    gross_loss = abs(sum(t["pnl_r"] for t in losses))
    win_rate = (len(wins) / total * 100.0) if total else 0.0
    pf = (gross_win / gross_loss) if gross_loss > 0 else (gross_win if gross_win > 0 else 0.0)
    avg_r = (sum(t["pnl_r"] for t in trades) / total) if total else 0.0
    r_arr = np.array([t["pnl_r"] for t in trades]) if total else np.array([0.0])
    sharpe = float((r_arr.mean() / (r_arr.std() + 1e-6)) * math.sqrt(max(1, total))) if total > 2 else 0.0

    imp = 0.55 * rf.feature_importances_ + 0.45 * gb.feature_importances_
    fi_list = [
        {"feature": FEATURE_LABELS[col], "key": col, "importance": round(float(val) * 100.0, 1)}
        for col, val in sorted(zip(FEATURE_COLS, imp), key=lambda x: -x[1])[:8]
    ]

    return {
        "symbol": symbol,
        "timeframe": timeframe,
        "source": source,
        "rr_target": rr_target,
        "min_confidence": min_confidence,
        "metrics": {
            "total_trades": int(total),
            "win_rate": round(float(win_rate), 1),
            "profit_factor": round(float(pf), 2),
            "expected_r": round(float(avg_r), 2),
            "total_return_pct": round(float(equity - 100.0), 2),
            "max_drawdown_pct": round(float(max_dd), 2),
            "sharpe_proxy": round(float(sharpe), 2),
        },
        "equity_curve": equity_curve,
        "trades": trades[-30:][::-1],
        "feature_importance": fi_list,
    }
