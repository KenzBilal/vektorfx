"""Prediction engine & genuine rolling walk-forward backtester.

Integrity guarantees:
- Strictly separates Indicator Confluence (deterministic rules) from ML Model output.
- Never fabricates accuracy, probabilities, or feature importance when data is insufficient.
- Uses chronological purged train/val/test splits (purge gap >= horizon bars).
- Reports majority-class baseline, Brier score, and honest calibration flag.
- NEVER turns a NEUTRAL signal into a trade plan (`trade_plan = None`).
- Backtest uses true rolling/expanding walk-forward windows, enters at next bar OPEN,
  charges full round-trip spread + commission + slippage, models gap fills through SL/TP,
  and breaks intrabar SL/TP ambiguity conservatively (SL first).
"""

from __future__ import annotations

import math
import threading
import time
from dataclasses import replace
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import pandas as pd
from sklearn.calibration import CalibratedClassifierCV
from sklearn.ensemble import GradientBoostingClassifier, RandomForestClassifier
from sklearn.metrics import brier_score_loss
from sklearn.preprocessing import StandardScaler

from .analysis import compute_indicators, detect_smc_structure
from .config import PAIR_SPECS, TIMEFRAME_SECONDS


MIN_ML_SAMPLES = 220
MIN_BACKTEST_BARS = 200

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
_model_cache: Dict[Tuple[str, str, str, int], Dict[str, Any]] = {}


def _build_features(ind: pd.DataFrame) -> pd.DataFrame:
    c = ind["close"].astype(float)
    o = ind["open"].astype(float)
    h = ind["high"].astype(float)
    l = ind["low"].astype(float)
    atr_raw = ind["atr"].astype(float)
    # On flat series atr is 0; guard denominators cleanly without fabricating volatility
    atr = atr_raw.replace(0.0, np.nan)
    rng = (h - l).replace(0.0, np.nan)
    vol_ma = ind["volume"].astype(float).rolling(20, min_periods=1).mean().replace(0.0, np.nan)

    upper_wick = h - np.maximum(o, c)
    lower_wick = np.minimum(o, c) - l

    feat = pd.DataFrame(index=ind.index)
    feat["ret_1"] = c.pct_change(1).replace([np.inf, -np.inf], np.nan).fillna(0.0) * 100.0
    feat["ret_3"] = c.pct_change(3).replace([np.inf, -np.inf], np.nan).fillna(0.0) * 100.0
    feat["ret_6"] = c.pct_change(6).replace([np.inf, -np.inf], np.nan).fillna(0.0) * 100.0
    feat["ema20_dist"] = ((c - ind["ema20"]) / atr).fillna(0.0)
    feat["ema50_dist"] = ((c - ind["ema50"]) / atr).fillna(0.0)
    feat["ema_spread"] = ((ind["ema20"] - ind["ema50"]) / atr).fillna(0.0)
    feat["rsi_norm"] = (ind["rsi"] - 50.0) / 50.0
    feat["macd_hist_norm"] = (ind["macd_hist"] / atr).fillna(0.0)
    feat["bb_pct"] = ind["bb_pct"].fillna(0.5) - 0.5
    feat["bb_width"] = ind["bb_width"].fillna(0.0) * 100.0
    feat["adx_norm"] = (ind["adx"] - 25.0) / 25.0
    feat["di_diff"] = (ind["plus_di"] - ind["minus_di"]) / 50.0
    feat["body_ratio"] = ((c - o) / rng).fillna(0.0)
    feat["wick_imb"] = ((lower_wick - upper_wick) / rng).fillna(0.0)
    feat["vol_ratio"] = (ind["volume"].astype(float) / vol_ma).fillna(1.0).clip(0.0, 5.0) - 1.0
    feat["stoch_k_norm"] = (ind["stoch_rsi_k"] - 50.0) / 50.0
    return feat.replace([np.inf, -np.inf], 0.0).fillna(0.0)


def _expand_proba(clf: Any, X: np.ndarray) -> np.ndarray:
    raw = clf.predict_proba(X)
    out = np.zeros((X.shape[0], 3), dtype=float)
    for idx, cls in enumerate(clf.classes_):
        out[:, int(cls)] = raw[:, idx]
    return out


def _multiclass_brier(y_true: np.ndarray, probs: np.ndarray) -> float:
    scores = []
    for cls in range(3):
        yb = (y_true == cls).astype(int)
        scores.append(float(brier_score_loss(yb, probs[:, cls])))
    return float(np.mean(scores))


def _is_flat_series(df: pd.DataFrame) -> bool:
    if df.empty:
        return True
    span = float(df["high"].max()) - float(df["low"].min())
    return span <= 1e-12


def _make_targets(ind: pd.DataFrame, horizon: int) -> np.ndarray:
    closes = ind["close"].astype(float)
    atrs = ind["atr"].astype(float).replace(0.0, np.nan)
    fwd_ret = ((closes.shift(-horizon) - closes) / atrs).replace([np.inf, -np.inf], np.nan).fillna(0.0)
    threshold = 0.45
    return np.where(fwd_ret > threshold, 2, np.where(fwd_ret < -threshold, 0, 1))


def _calibration_window(y: np.ndarray, horizon: int):
    # Reserve a chronological tail within the outer training set. No training
    # label may use a close from calibration, even at the boundary.
    start = len(y) * 3 // 4
    end = start - horizon
    if end < 180 or any(np.bincount(part, minlength=3).min() < 12
                        for part in (y[:end], y[start:])):
        return None
    return np.arange(end), np.arange(start, len(y))


def _fit_ensemble(
    X_train: np.ndarray, y_train: np.ndarray, calibrate: bool = False, horizon: int = 5
) -> Tuple[StandardScaler, Any, Any, bool]:
    window = _calibration_window(y_train, horizon) if calibrate else None
    scaler = StandardScaler().fit(X_train[window[0]] if window else X_train)
    X_tr_s = scaler.transform(X_train)

    rf_base = RandomForestClassifier(
        n_estimators=90, max_depth=5, min_samples_leaf=5, random_state=42, n_jobs=1
    )
    gb_base = GradientBoostingClassifier(
        n_estimators=70, learning_rate=0.05, max_depth=3, random_state=42
    )
    if window:
        rf = CalibratedClassifierCV(rf_base, method="sigmoid", cv=[window], ensemble=True)
        gb = CalibratedClassifierCV(gb_base, method="sigmoid", cv=[window], ensemble=True)
        rf.fit(X_tr_s, y_train)
        gb.fit(X_tr_s, y_train)
        return scaler, rf, gb, True

    rf_base.fit(X_tr_s, y_train)
    gb_base.fit(X_tr_s, y_train)
    return scaler, rf_base, gb_base, False


def _train_or_get_model(
    symbol: str, timeframe: str, source: str, ind: pd.DataFrame, horizon: int = 5
) -> Dict[str, Any]:
    cache_key = (symbol, timeframe, source, horizon)
    bar_sig = (len(ind), int(ind["time"].iloc[-1]) if len(ind) else 0)
    now = time.time()

    with _model_cache_lock:
        cached = _model_cache.get(cache_key)
        # Corrected candles and new CSV uploads can share a count and final timestamp.
        if (cached and cached["bar_sig"] == bar_sig and (now - cached["trained_at"]) < 120
                and cached["inputs"].equals(ind)):
            return cached

    result = _train_model(ind, horizon, bar_sig, now)
    result["inputs"] = ind.copy()
    with _model_cache_lock:
        _model_cache[cache_key] = result
    return result


def _train_model(ind, horizon, bar_sig, now):
    if _is_flat_series(ind):
        return _unavailable_model(bar_sig, now, "Flat price series — no variance for ML training.")

    feat = _build_features(ind)
    y = _make_targets(ind, horizon)
    warmup = 25
    valid_end = len(ind) - horizon
    if valid_end - warmup < MIN_ML_SAMPLES:
        return _unavailable_model(
            bar_sig,
            now,
            f"Insufficient history ({max(0, valid_end - warmup)} usable bars; need at least {MIN_ML_SAMPLES}).",
        )

    X_all = feat.iloc[warmup:valid_end][FEATURE_COLS].values
    y_all = y[warmup:valid_end]
    uniq = np.unique(y_all)
    if len(uniq) < 2:
        return _unavailable_model(bar_sig, now, "Single-class target — model cannot learn directional separation.")

    # Chronological PURGED split: 65% train | horizon purge | 35% holdout test
    train_end = int(len(X_all) * 0.65)
    test_start = train_end + horizon
    if test_start >= len(X_all) - 25:
        return _unavailable_model(bar_sig, now, "Insufficient out-of-sample rows after purge gap.")

    X_train, y_train = X_all[:train_end], y_all[:train_end]
    X_test, y_test = X_all[test_start:], y_all[test_start:]
    if len(np.unique(y_train)) < 2:
        return _unavailable_model(bar_sig, now, "Single-class training window — cannot train ensemble.")

    scaler, rf, gb, calibrated = _fit_ensemble(X_train, y_train, calibrate=True, horizon=horizon)
    X_te_s = scaler.transform(X_test)
    p_ens = 0.52 * _expand_proba(rf, X_te_s) + 0.48 * _expand_proba(gb, X_te_s)
    pred_cls = np.argmax(p_ens, axis=1)
    oos_acc = float(np.mean(pred_cls == y_test)) * 100.0
    brier = _multiclass_brier(y_test, p_ens)

    # Majority-class baseline comparison (from training set only — zero leakage!)
    maj_cls = int(np.bincount(y_train, minlength=3).argmax())
    baseline_acc = float(np.mean(y_test == maj_cls)) * 100.0

    # Refit uncalibrated trees strictly for feature importance transparency, never for inference or evaluation
    imp_rf = RandomForestClassifier(n_estimators=90, max_depth=5, min_samples_leaf=5, random_state=42, n_jobs=1)
    imp_gb = GradientBoostingClassifier(n_estimators=70, learning_rate=0.05, max_depth=3, random_state=42)
    full_scaler = StandardScaler()
    X_full_s = full_scaler.fit_transform(X_all)
    imp_rf.fit(X_full_s, y_all)
    imp_gb.fit(X_full_s, y_all)
    imp = 0.55 * imp_rf.feature_importances_ + 0.45 * imp_gb.feature_importances_
    fi_list = [
        {"feature": FEATURE_LABELS[col], "key": col, "importance": round(float(val) * 100.0, 1)}
        for col, val in sorted(zip(FEATURE_COLS, imp), key=lambda x: -x[1])[:8]
    ]

    result = {
        "bar_sig": bar_sig,
        "trained_at": now,
        "model_ready": True,
        "status": "READY",
        "calibrated": calibrated,
        "purge_gap_bars": horizon,
        "oos_accuracy": round(oos_acc, 1),
        "baseline_accuracy": round(baseline_acc, 1),
        "edge_vs_baseline_pct": round(oos_acc - baseline_acc, 1),
        "brier_score": round(brier, 4),
        "sample_size": int(len(X_all)),
        "test_size": int(len(X_test)),
        "feature_importance": fi_list,
        "rf": rf,
        "gb": gb,
        "scaler": scaler,
        "reason": None,
    }
    return result


def _unavailable_model(bar_sig: Tuple[int, int], now: float, reason: str) -> Dict[str, Any]:
    return {
        "bar_sig": bar_sig,
        "trained_at": now,
        "model_ready": False,
        "status": "UNAVAILABLE",
        "calibrated": False,
        "purge_gap_bars": 0,
        "oos_accuracy": None,
        "baseline_accuracy": None,
        "edge_vs_baseline_pct": None,
        "brier_score": None,
        "sample_size": 0,
        "test_size": 0,
        "feature_importance": [],
        "rf": None,
        "gb": None,
        "scaler": None,
        "reason": reason,
    }


def compute_signal_decision(
    *,
    price: float,
    ema20: float,
    ema50: float,
    ema200: float,
    ema20_prev3: float,
    rsi: float,
    macd: float,
    macd_sig: float,
    macd_hist: float,
    prev_hist: float,
    adx: float,
    bb_pct: float,
    stoch_k: float,
    smc: Dict[str, Any],
    ml_probs: Optional[Tuple[float, float, float]],
    is_flat: bool,
) -> Dict[str, Any]:
    """Single source of truth for confluence scoring & bias classification (used by BOTH live analysis & backtest)."""
    if is_flat:
        return {
            "bias": "NEUTRAL",
            "side": None,
            "composite_score": 0.0,
            "confluence_score": 50.0,
            "confidence": 0.0,
            "pillars": [
                {"label": "Trend", "score": 50.0, "weight": "35%" if ml_probs is None else "28%"},
                {"label": "Momentum", "score": 50.0, "weight": "30%" if ml_probs is None else "20%"},
                {"label": "SMC Structure", "score": 50.0, "weight": "35%" if ml_probs is None else "24%"},
                {"label": "Regime Clarity", "score": 0.0, "weight": "Context"},
            ],
        }

    # 1. Trend Pillar
    trend_pts = 0.0
    trend_pts += 30.0 if price > ema20 else -30.0
    trend_pts += 30.0 if ema20 > ema50 else -30.0
    trend_pts += 25.0 if ema50 > ema200 else -25.0
    trend_pts += 15.0 if ema20 > ema20_prev3 else -15.0
    trend_score = round(max(0.0, min(100.0, 50.0 + trend_pts * 0.48)), 1)

    # 2. Momentum Pillar
    mom_pts = (rsi - 50.0) * 1.15
    if rsi > 74:
        mom_pts -= 18.0
    elif rsi < 26:
        mom_pts += 18.0
    mom_pts += 22.0 if macd > macd_sig else -22.0
    mom_pts += 18.0 if macd_hist > prev_hist else -18.0
    mom_pts += (stoch_k - 50.0) * 0.35
    mom_score = round(max(0.0, min(100.0, 50.0 + mom_pts * 0.48)), 1)

    # 3. SMC Structure Pillar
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

    # Regime clarity context (0..100)
    vol_score = round(max(10.0, min(98.0, 30.0 + adx * 1.5 - abs(bb_pct - 0.5) * 18.0)), 1)

    if ml_probs is not None:
        p_down, _, p_up = ml_probs
        ml_score = round(max(0.0, min(100.0, 50.0 + (p_up - p_down) * 68.0)), 1)
        dir_composite = (
            (trend_score - 50.0) * 0.28
            + (mom_score - 50.0) * 0.20
            + (smc_score - 50.0) * 0.24
            + (ml_score - 50.0) * 0.28
        ) * 2.0
        pillar_vals = (trend_score, mom_score, smc_score, ml_score)
        pillars = [
            {"label": "Trend", "score": trend_score, "weight": "28%"},
            {"label": "Momentum", "score": mom_score, "weight": "20%"},
            {"label": "SMC Structure", "score": smc_score, "weight": "24%"},
            {"label": "ML Ensemble", "score": ml_score, "weight": "28%"},
            {"label": "Regime Clarity", "score": vol_score, "weight": "Context"},
        ]
    else:
        # Pure indicator confluence — NEVER pretend an ML model participated
        dir_composite = (
            (trend_score - 50.0) * 0.35
            + (mom_score - 50.0) * 0.30
            + (smc_score - 50.0) * 0.35
        ) * 2.0
        pillar_vals = (trend_score, mom_score, smc_score)
        pillars = [
            {"label": "Trend", "score": trend_score, "weight": "35%"},
            {"label": "Momentum", "score": mom_score, "weight": "30%"},
            {"label": "SMC Structure", "score": smc_score, "weight": "35%"},
            {"label": "Regime Clarity", "score": vol_score, "weight": "Context"},
        ]

    confluence_score = round(max(0.0, min(100.0, 50.0 + dir_composite * 0.5)), 1)
    pillar_signs = [1 if s >= 52 else (-1 if s <= 48 else 0) for s in pillar_vals]
    agreement = abs(sum(pillar_signs)) / len(pillar_vals)
    confidence = round(
        max(0.0, min(95.0, 40.0 + abs(dir_composite) * 0.42 + agreement * 16.0 + max(0.0, adx - 18.0) * 0.25)),
        1,
    )

    if dir_composite >= 28:
        bias, side = "STRONG BUY", "BUY"
    elif dir_composite >= 12:
        bias, side = "BUY", "BUY"
    elif dir_composite <= -28:
        bias, side = "STRONG SELL", "SELL"
    elif dir_composite <= -12:
        bias, side = "SELL", "SELL"
    else:
        bias, side = "NEUTRAL", None

    return {
        "bias": bias,
        "side": side,
        "composite_score": round(dir_composite, 1),
        "confluence_score": confluence_score,
        "confidence": confidence,
        "pillars": pillars,
    }


def analyze_symbol(
    symbol: str,
    timeframe: str,
    df: pd.DataFrame,
    source: str,
    include_bars: bool = True,
    horizon: int = 5,
    freshness: Optional[Dict[str, Any]] = None,
    digits: Optional[int] = None,
) -> Dict[str, Any]:
    """Full technical confluence + strictly optional trained ML prediction + Trade Plan."""
    spec = PAIR_SPECS[symbol]
    if digits is not None:
        spec = replace(spec, digits=digits)
    ind = compute_indicators(df, symbol)
    smc = detect_smc_structure(ind, symbol, spec.digits)
    flat = _is_flat_series(ind)
    model_pack = _train_or_get_model(symbol, timeframe, source, ind, horizon=horizon)

    last = ind.iloc[-1]
    prev = ind.iloc[-2] if len(ind) >= 2 else last
    ema20_prev3 = float(ind["ema20"].iloc[-4]) if len(ind) >= 4 else float(last["ema20"])
    price = float(last["close"])
    atr_raw = float(last["atr"])
    atr = max(atr_raw, spec.pip_size * 4) if not flat else 0.0

    ml_probs: Optional[Tuple[float, float, float]] = None
    probs_payload: Optional[Dict[str, float]] = None
    if model_pack["model_ready"]:
        feat = _build_features(ind)
        x_s = model_pack["scaler"].transform(feat.iloc[[-1]][FEATURE_COLS].values)
        p = (
            0.52 * _expand_proba(model_pack["rf"], x_s)[0]
            + 0.48 * _expand_proba(model_pack["gb"], x_s)[0]
        )
        ml_probs = (float(p[0]), float(p[1]), float(p[2]))
        probs_payload = {
            "up": round(ml_probs[2] * 100.0, 1),
            "flat": round(ml_probs[1] * 100.0, 1),
            "down": round(ml_probs[0] * 100.0, 1),
        }

    decision = compute_signal_decision(
        price=price,
        ema20=float(last["ema20"]),
        ema50=float(last["ema50"]),
        ema200=float(last["ema200"]),
        ema20_prev3=ema20_prev3,
        rsi=float(last["rsi"]),
        macd=float(last["macd"]),
        macd_sig=float(last["macd_signal"]),
        macd_hist=float(last["macd_hist"]),
        prev_hist=float(prev["macd_hist"]),
        adx=float(last["adx"]),
        bb_pct=float(last["bb_pct"]),
        stoch_k=float(last["stoch_rsi_k"]),
        smc=smc,
        ml_probs=ml_probs,
        is_flat=flat,
    )

    bias = decision["bias"]
    side = decision["side"]

    # NEVER fabricate a trade plan for NEUTRAL or flat-price states!
    trade_plan: Optional[Dict[str, Any]] = None
    if side is not None and atr > 0:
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
            tp1, tp2, tp3 = price + risk * 1.5, price + risk * 2.5, price + risk * 3.5
        else:
            sl_atr = price + atr * 1.45
            if smc["nearest_resistance"] and (smc["nearest_resistance"]["price"] - price) < atr * 2.2:
                sl_price = max(sl_atr, smc["nearest_resistance"]["price"] + atr * 0.35)
            else:
                sl_price = sl_atr
            risk = max(atr * 0.85, sl_price - price)
            sl_price = price + risk
            tp1, tp2, tp3 = price - risk * 1.5, price - risk * 2.5, price - risk * 3.5

        trade_plan = {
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
            "rr_tp2": round(abs(tp2 - price) / max(risk, 1e-9), 2),
            "rr_tp3": 3.5,
            "invalidation": round(sl_price, spec.digits),
        }

    # Plain-English thesis (transparent about confluence vs ML availability)
    thesis: List[str] = []
    if flat:
        thesis.append("Flat price series detected — no actionable setup or forecast.")
    else:
        ema20, ema50, ema200, adx = float(last["ema20"]), float(last["ema50"]), float(last["ema200"]), float(last["adx"])
        if ema20 > ema50 > ema200:
            thesis.append("Full bullish EMA ribbon (20 > 50 > 200) supports uptrend.")
        elif ema20 < ema50 < ema200:
            thesis.append("Full bearish EMA ribbon (20 < 50 < 200) supports downtrend.")
        else:
            thesis.append(f"Mixed EMA alignment; price is {'above' if price > ema20 else 'below'} EMA 20 (ADX {adx:.1f}).")
        if smc["structure_events"]:
            ev = smc["structure_events"][-1]
            thesis.append(f"Confirmed {ev['direction'].title()} {ev['type']} at {ev['price']:.{spec.digits}f}.")
        if smc["fvgs"]:
            fg = smc["fvgs"][-1]
            thesis.append(f"Unfilled {'Bullish' if fg['type'] == 'BULLISH_FVG' else 'Bearish'} FVG ({fg['bottom']:.{spec.digits}f}–{fg['top']:.{spec.digits}f}).")
        if model_pack["model_ready"] and ml_probs is not None:
            thesis.append(
                f"{'Calibrated estimates' if model_pack['calibrated'] else 'Uncalibrated model scores'}: {ml_probs[2]*100:.0f}% Up / {ml_probs[0]*100:.0f}% Down "
                f"(OOS {model_pack['oos_accuracy']:.1f}% vs {model_pack['baseline_accuracy']:.1f}% baseline)."
            )
        else:
            thesis.append(f"Indicator confluence only — ML unavailable ({model_pack['reason']}).")
        if bias == "NEUTRAL":
            thesis.append("Signal is NEUTRAL — no trade plan generated.")

    # Forecast cone ONLY when trained ML model is ready & non-flat
    forecast_path: List[Dict[str, Any]] = []
    if ml_probs is not None and atr > 0:
        tf_sec = TIMEFRAME_SECONDS[timeframe]
        last_time = int(last["time"])
        drift_per_bar = (ml_probs[2] - ml_probs[0]) * atr * 0.42
        forecast_path.append(
            {"time": last_time, "mid": round(price, spec.digits), "upper": round(price, spec.digits), "lower": round(price, spec.digits)}
        )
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

    return {
        "symbol": symbol,
        "display_name": spec.display_name,
        "category": spec.category,
        "accent": spec.accent,
        "digits": spec.digits,
        "pip_size": spec.pip_size,
        "tick_size": spec.tick_size,
        "contract_size": spec.contract_size,
        "volume_min": spec.volume_min,
        "volume_max": spec.volume_max,
        "volume_step": spec.volume_step,
        "timeframe": timeframe,
        "source": source,
        "is_synthetic": source == "DEMO",
        "freshness": freshness,
        "updated_at": int(time.time()),
        "price": round(price, spec.digits),
        "change_pips_bar": round((price - float(prev["close"])) / spec.pip_size, 1),
        "prediction": {
            "mode": "HYBRID_ML" if model_pack["model_ready"] else "CONFLUENCE_ONLY",
            "bias": bias,
            "side": side,
            "composite_score": decision["composite_score"],
            "confluence_score": decision["confluence_score"],
            "confidence": decision["confidence"],
            "horizon_bars": horizon,
            "probabilities": probs_payload,
            "pillars": decision["pillars"],
            "thesis": thesis,
            "model": {
                "type": "RandomForest + GradientBoosting (Purged Split)" if model_pack["model_ready"] else "Unavailable (Indicator Confluence Only)",
                "ready": model_pack["model_ready"],
                "status": model_pack["status"],
                "calibrated": model_pack["calibrated"],
                "purge_gap_bars": model_pack["purge_gap_bars"],
                "oos_accuracy": model_pack["oos_accuracy"],
                "baseline_accuracy": model_pack["baseline_accuracy"],
                "edge_vs_baseline_pct": model_pack["edge_vs_baseline_pct"],
                "brier_score": model_pack["brier_score"],
                "sample_size": model_pack["sample_size"],
                "test_size": model_pack["test_size"],
                "feature_importance": model_pack["feature_importance"],
                "reason": model_pack["reason"],
            },
        },
        "trade_plan": trade_plan,
        "indicators": {
            "ema20": round(float(last["ema20"]), spec.digits),
            "ema50": round(float(last["ema50"]), spec.digits),
            "ema200": round(float(last["ema200"]), spec.digits),
            "rsi": round(float(last["rsi"]), 2),
            "macd": round(float(last["macd"]), spec.digits + 2),
            "macd_signal": round(float(last["macd_signal"]), spec.digits + 2),
            "macd_hist": round(float(last["macd_hist"]), spec.digits + 2),
            "adx": round(float(last["adx"]), 1),
            "plus_di": round(float(last["plus_di"]), 1),
            "minus_di": round(float(last["minus_di"]), 1),
            "atr": round(atr_raw, spec.digits + 1),
            "atr_pips": round(atr_raw / spec.pip_size, 1),
            "bb_pct": round(float(last["bb_pct"]) * 100.0, 1),
            "stoch_rsi_k": round(float(last["stoch_rsi_k"]), 1),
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
    slippage_pips: Optional[float] = None,
    commission_per_lot_rt: Optional[float] = None,
    window_folds: int = 4,
    digits: Optional[int] = None,
) -> Dict[str, Any]:
    """Genuine expanding rolling walk-forward backtest (simulation-only).

    - Purges `horizon` bars between each training fold and out-of-sample test fold.
    - Uses `compute_signal_decision` (same rule set as live analysis).
    - Enters at bar `i+1` OPEN (no same-bar close lookahead).
    - Charges FULL round-trip spread + slippage + commission.
    - Handles weekend/news gaps past SL/TP using bar OPEN fill price.
    - Conservative SL-before-TP intrabar tie-break.
    """
    spec = PAIR_SPECS[symbol]
    if digits is not None:
        spec = replace(spec, digits=digits)
    eff_spread_pips = spec.base_spread_pips
    eff_slip_pips = spec.default_slippage_pips if slippage_pips is None else max(0.0, float(slippage_pips))
    eff_comm_usd = spec.commission_per_lot_rt if commission_per_lot_rt is None else max(0.0, float(commission_per_lot_rt))
    pip_val_per_lot = spec.contract_size * spec.pip_size
    comm_pips = eff_comm_usd / max(pip_val_per_lot, 1e-9)
    rt_cost_price = (eff_spread_pips + eff_slip_pips + comm_pips) * spec.pip_size
    half_cost_price = rt_cost_price * 0.5

    horizon = 10
    label_horizon = 5
    limitations = [
        "Simulation-only evaluation; no live orders placed.",
        "Intrabar OHLC cannot prove exact tick ordering; SL is checked before TP conservatively.",
        "Fixed spread/slippage assumptions may underestimate rollover or news spikes.",
        "Historical results do not establish an edge on future data.",
        "Folds use a trailing EMA structure proxy and uncalibrated models when available.",
    ]
    if source == "DEMO":
        limitations.insert(0, "SYNTHETIC DEMO DATA — results are NOT real-market evidence.")
    elif source == "MARKET" and spec.yahoo_is_proxy:
        limitations.insert(0, spec.yahoo_proxy_note)

    if df is None or len(df) < MIN_BACKTEST_BARS or _is_flat_series(df):
        reason = (
            "Flat price series — backtest aborted."
            if (df is not None and len(df) > 0 and _is_flat_series(df))
            else f"Need at least {MIN_BACKTEST_BARS} bars for rolling walk-forward backtest (got {0 if df is None else len(df)})."
        )
        return {
            "symbol": symbol,
            "timeframe": timeframe,
            "source": source,
            "is_synthetic": source == "DEMO",
            "error": reason,
            "metrics": {},
            "equity_curve": [],
            "trades": [],
            "feature_importance": [],
            "folds": [],
            "limitations": limitations,
        }

    ind = compute_indicators(df, symbol)
    feat = _build_features(ind)
    y_all = _make_targets(ind, label_horizon)
    n = len(ind)
    warmup = 25

    opens = ind["open"].astype(float).values
    highs = ind["high"].astype(float).values
    lows = ind["low"].astype(float).values
    closes = ind["close"].astype(float).values
    times = ind["time"].astype(int).values
    atrs = ind["atr"].astype(float).values
    ema20 = ind["ema20"].astype(float).values
    ema50 = ind["ema50"].astype(float).values
    ema200 = ind["ema200"].astype(float).values
    rsi = ind["rsi"].astype(float).values
    macd = ind["macd"].astype(float).values
    macd_sig = ind["macd_signal"].astype(float).values
    macd_hist = ind["macd_hist"].astype(float).values
    adx = ind["adx"].astype(float).values
    bb_pct = ind["bb_pct"].astype(float).values
    stoch_k = ind["stoch_rsi_k"].astype(float).values

    # Expanding rolling walk-forward folds across last 50% of history
    first_oos = int(n * 0.50)
    last_oos = n - horizon - 2
    usable_oos = last_oos - first_oos
    if usable_oos < 30:
        return {
            "symbol": symbol,
            "timeframe": timeframe,
            "source": source,
            "is_synthetic": source == "DEMO",
            "error": "Insufficient out-of-sample bars after purge gap.",
            "metrics": {},
            "equity_curve": [],
            "trades": [],
            "feature_importance": [],
            "folds": [],
            "limitations": limitations,
        }

    folds = max(2, min(window_folds, usable_oos // 20))
    fold_size = usable_oos // folds

    trades: List[Dict[str, Any]] = []
    equity = 100.0
    peak = 100.0
    max_dd = 0.0
    total_cost_r = 0.0
    equity_curve = [{"time": int(times[first_oos]), "equity": 100.0}]
    fold_summaries: List[Dict[str, Any]] = []
    last_fi: List[Dict[str, Any]] = []
    all_y_test: List[int] = []
    all_preds: List[int] = []

    next_signal = first_oos
    for f_idx in range(folds):
        oos_start = first_oos + f_idx * fold_size
        oos_end = last_oos if f_idx == folds - 1 else (oos_start + fold_size)
        # Strict purge gap: training labels end at least label_horizon bars before oos_start
        train_end = oos_start - label_horizon
        if train_end - warmup < 40:
            continue

        X_tr = feat.iloc[warmup:train_end][FEATURE_COLS].values
        y_tr = y_all[warmup:train_end]
        use_ml = len(np.unique(y_tr)) >= 2
        fold_model = None
        if use_ml:
            scaler, rf, gb, _ = _fit_ensemble(X_tr, y_tr, calibrate=False)
            fold_model = (scaler, rf, gb)
            if f_idx == folds - 1:
                imp = 0.55 * rf.feature_importances_ + 0.45 * gb.feature_importances_
                last_fi = [
                    {"feature": FEATURE_LABELS[col], "key": col, "importance": round(float(val) * 100.0, 1)}
                    for col, val in sorted(zip(FEATURE_COLS, imp), key=lambda x: -x[1])[:8]
                ]

        fold_trades = 0
        i = max(oos_start, next_signal)
        while i < oos_end:
            ml_probs: Optional[Tuple[float, float, float]] = None
            if fold_model is not None:
                sc, rf_m, gb_m = fold_model
                xs = sc.transform(feat.iloc[[i]][FEATURE_COLS].values)
                p = 0.52 * _expand_proba(rf_m, xs)[0] + 0.48 * _expand_proba(gb_m, xs)[0]
                ml_probs = (float(p[0]), float(p[1]), float(p[2]))
                all_y_test.append(int(y_all[i]))
                all_preds.append(int(np.argmax(p)))

            # Trailing-only structure proxy (strictly <= i, zero future peek!)
            smc_min = {
                "structure_trend": "BULLISH" if ema20[i] > ema50[i] > ema200[i] else ("BEARISH" if ema20[i] < ema50[i] < ema200[i] else "NEUTRAL"),
                "structure_events": [],
                "fvgs": [],
                "patterns": [],
            }
            dec = compute_signal_decision(
                price=closes[i],
                ema20=ema20[i],
                ema50=ema50[i],
                ema200=ema200[i],
                ema20_prev3=ema20[max(0, i - 3)],
                rsi=rsi[i],
                macd=macd[i],
                macd_sig=macd_sig[i],
                macd_hist=macd_hist[i],
                prev_hist=macd_hist[max(0, i - 1)],
                adx=adx[i],
                bb_pct=bb_pct[i],
                stoch_k=stoch_k[i],
                smc=smc_min,
                ml_probs=ml_probs,
                is_flat=atrs[i] <= 0,
            )

            side = dec["side"]
            if side is None or dec["confidence"] < min_confidence or atrs[i] <= 0:
                i += 1
                continue

            # Enter realistically at NEXT bar OPEN (bar i + 1) + half round-trip cost
            entry_idx = i + 1
            if entry_idx >= n - 1:
                break
            mid_entry = opens[entry_idx]
            entry = mid_entry + (half_cost_price if side == "BUY" else -half_cost_price)
            risk = max(atrs[i] * 1.4, spec.pip_size * 4)
            sl = entry - risk if side == "BUY" else entry + risk
            tp = entry + risk * rr_target if side == "BUY" else entry - risk * rr_target

            outcome = "TIME"
            exit_idx = min(n - 1, entry_idx + horizon - 1)
            raw_exit = closes[exit_idx]
            for j in range(entry_idx, min(n, entry_idx + horizon)):
                if side == "BUY":
                    # Gap fill check at bar open first
                    if opens[j] <= sl:
                        outcome, raw_exit, exit_idx = "SL", opens[j], j
                        break
                    if opens[j] >= tp:
                        outcome, raw_exit, exit_idx = "TP", opens[j], j
                        break
                    # Conservative intrabar check: SL before TP
                    if lows[j] <= sl:
                        outcome, raw_exit, exit_idx = "SL", sl, j
                        break
                    if highs[j] >= tp:
                        outcome, raw_exit, exit_idx = "TP", tp, j
                        break
                else:
                    if opens[j] >= sl:
                        outcome, raw_exit, exit_idx = "SL", opens[j], j
                        break
                    if opens[j] <= tp:
                        outcome, raw_exit, exit_idx = "TP", opens[j], j
                        break
                    if highs[j] >= sl:
                        outcome, raw_exit, exit_idx = "SL", sl, j
                        break
                    if lows[j] <= tp:
                        outcome, raw_exit, exit_idx = "TP", tp, j
                        break

            # Full exit-side half round-trip cost (so total deducted == spread + slippage + commission)
            exit_price = raw_exit - half_cost_price if side == "BUY" else raw_exit + half_cost_price
            pnl_price = (exit_price - entry) if side == "BUY" else (entry - exit_price)
            pnl_r = round(pnl_price / max(risk, 1e-9), 2)
            cost_r = rt_cost_price / max(risk, 1e-9)
            total_cost_r += cost_r

            equity = round(equity * (1.0 + pnl_r * 0.01), 2)
            peak = max(peak, equity)
            dd = ((peak - equity) / peak) * 100.0
            max_dd = max(max_dd, dd)

            equity_curve.append({"time": int(times[exit_idx]), "equity": equity})
            trades.append(
                {
                    "id": len(trades) + 1,
                    "fold": f_idx + 1,
                    "side": side,
                    "entry_time": int(times[entry_idx]),
                    "exit_time": int(times[exit_idx]),
                    "entry": round(float(entry), spec.digits),
                    "sl": round(float(sl), spec.digits),
                    "tp": round(float(tp), spec.digits),
                    "exit": round(float(exit_price), spec.digits),
                    "outcome": outcome,
                    "pnl_r": pnl_r,
                    "cost_r": round(cost_r, 3),
                    "confidence": dec["confidence"],
                }
            )
            fold_trades += 1
            i = next_signal = exit_idx + 1  # also across fold boundaries

        fold_summaries.append(
            {
                "fold": f_idx + 1,
                "train_bars": int(train_end - warmup),
                "purge_gap": label_horizon,
                "test_bars": int(oos_end - oos_start),
                "ml_used": use_ml,
                "trades": fold_trades,
            }
        )

    total = len(trades)
    wins = [t for t in trades if t["pnl_r"] > 0]
    losses = [t for t in trades if t["pnl_r"] <= 0]
    gross_win = sum(t["pnl_r"] for t in wins)
    gross_loss = abs(sum(t["pnl_r"] for t in losses))
    win_rate = (len(wins) / total * 100.0) if total else 0.0
    pf = (gross_win / gross_loss) if gross_loss > 0 else None
    avg_r = (sum(t["pnl_r"] for t in trades) / total) if total else 0.0

    bh_ret = ((closes[last_oos] / max(closes[first_oos], 1e-9)) - 1.0) * 100.0
    ml_oos_acc = (
        round(float(np.mean(np.array(all_preds) == np.array(all_y_test))) * 100.0, 1)
        if all_y_test
        else None
    )

    return {
        "symbol": symbol,
        "timeframe": timeframe,
        "source": source,
        "is_synthetic": source == "DEMO",
        "digits": spec.digits,
        "rr_target": rr_target,
        "min_confidence": min_confidence,
        "costs": {
            "spread_pips": eff_spread_pips,
            "slippage_pips": eff_slip_pips,
            "commission_per_lot_rt": eff_comm_usd,
            "total_cost_r": round(total_cost_r, 2),
        },
        "metrics": {
            "total_trades": int(total),
            "win_rate": round(float(win_rate), 1),
            "profit_factor": round(float(pf), 2),
            "expected_r": round(float(avg_r), 2),
            "total_return_pct": round(float(equity - 100.0), 2),
            "max_drawdown_pct": round(float(max_dd), 2),
            "baseline_buy_hold_pct": round(float(bh_ret), 2),
            "ml_oos_accuracy": ml_oos_acc,
        },
        "folds": fold_summaries,
        "equity_curve": equity_curve,
        "trades": trades[-40:][::-1],
        "feature_importance": last_fi,
        "limitations": limitations,
    }
