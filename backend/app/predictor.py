"""Chart confluence and an illustrative rule-only simulation.

No request fits a model or consumes broker-native research history. Until
an independently validated live-compatible model exists, decisions abstain.
"""
from __future__ import annotations

import time
from dataclasses import replace
from typing import Any, Dict, List, Optional

import pandas as pd

from .analysis import compute_indicators, detect_smc_structure
from .config import PAIR_SPECS


MIN_BACKTEST_BARS = 200
ML_REASON = "No validated live-compatible model. Offline research is isolated."


def _is_flat_series(df: pd.DataFrame) -> bool:
    if df.empty:
        return True
    span = float(df["high"].max()) - float(df["low"].min())
    return span <= 1e-12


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
                {"label": "Trend", "score": 50.0, "weight": "35%"},
                {"label": "Momentum", "score": 50.0, "weight": "30%"},
                {"label": "SMC Structure", "score": 50.0, "weight": "35%"},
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
    """Indicator context only. Never issue a plan from a chart window."""
    spec = PAIR_SPECS[symbol]
    if digits is not None:
        spec = replace(spec, digits=digits)
    ind = compute_indicators(df, symbol)
    smc = detect_smc_structure(ind, symbol, spec.digits)
    flat = _is_flat_series(ind)

    last = ind.iloc[-1]
    prev = ind.iloc[-2] if len(ind) >= 2 else last
    ema20_prev3 = float(ind["ema20"].iloc[-4]) if len(ind) >= 4 else float(last["ema20"])
    price = float(last["close"])
    atr_raw = float(last["atr"])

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
        is_flat=flat,
    )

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
    thesis.append(f"Indicator confluence only. {ML_REASON}")
    thesis.append("No trade. Confidence describes rule agreement and strength. Win probability is unknown.")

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
            "mode": "CONFLUENCE_ONLY",
            "bias": "NEUTRAL",
            "side": None,
            "composite_score": decision["composite_score"],
            "confluence_score": decision["confluence_score"],
            "confidence": decision["confidence"],
            "horizon_bars": horizon,
            "probabilities": None,
            "pillars": decision["pillars"],
            "thesis": thesis,
            "model": {
                "type": "Unavailable (Indicator Confluence Only)",
                "ready": False,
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
                "reason": ML_REASON,
            },
        },
        "trade_plan": None,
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
        "forecast_path": [],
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
    """Expanding context, rule-only chart backtest (simulation-only).

    - Reports context size with a five-bar buffer. No model is trained.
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

    horizon = 5
    limitations = [
        "Simulation-only evaluation; no live orders placed.",
        "Intrabar OHLC cannot prove exact tick ordering; SL is checked before TP conservatively.",
        "Fixed spread/slippage assumptions may underestimate rollover or news spikes.",
        "Historical results do not establish an edge on future data.",
        "Rule-only chart simulation with a trailing EMA proxy and five-bar expiry. No ML evaluation or live signal.",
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
    next_signal = first_oos
    for f_idx in range(folds):
        oos_start = first_oos + f_idx * fold_size
        oos_end = last_oos if f_idx == folds - 1 else (oos_start + fold_size)
        # Context count excludes warmup and a full horizon.
        train_end = oos_start - horizon
        if train_end - warmup < 40:
            continue

        fold_trades = 0
        i = max(oos_start, next_signal)
        while i < oos_end:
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
                "purge_gap": horizon,
                "test_bars": int(oos_end - oos_start),
                "ml_used": False,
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
            "ml_oos_accuracy": None,
        },
        "folds": fold_summaries,
        "equity_curve": equity_curve,
        "trades": trades[-40:][::-1],
        "feature_importance": [],
        "limitations": limitations,
    }
