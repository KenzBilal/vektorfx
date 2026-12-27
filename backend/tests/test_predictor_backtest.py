from __future__ import annotations

import numpy as np
import pandas as pd

from app.predictor import (
    MIN_BACKTEST_BARS,
    MIN_ML_SAMPLES,
    analyze_symbol,
    run_walk_forward_backtest,
)


def _synth_bars(n: int, start_price: float = 1.1000, vol: float = 0.0012, drift: float = 0.0, seed: int = 42) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    rets = rng.normal(drift, vol, n)
    closes = start_price + np.cumsum(rets)
    opens = np.concatenate(([start_price], closes[:-1]))
    spread_w = np.abs(rng.normal(0.0006, 0.0002, n))
    highs = np.maximum(opens, closes) + spread_w
    lows = np.minimum(opens, closes) - spread_w
    times = 1_760_000_000 + np.arange(n, dtype=np.int64) * 3600
    return pd.DataFrame(
        {
            "time": times,
            "open": opens,
            "high": highs,
            "low": lows,
            "close": closes,
            "volume": rng.integers(50, 500, n).astype(float),
        }
    )


def test_short_history_reports_ml_unavailable_without_fake_metrics() -> None:
    df = _synth_bars(90, seed=11)
    assert len(df) < MIN_ML_SAMPLES
    res = analyze_symbol("EURUSD", "H1", df, source="CSV")
    model = res["prediction"]["model"]
    assert model["ready"] is False
    assert model["status"] == "UNAVAILABLE"
    assert model["oos_accuracy"] is None
    assert model["feature_importance"] == []
    assert res["prediction"]["probabilities"] is None
    assert res["forecast_path"] == []


def test_flat_series_is_neutral_with_no_trade_plan() -> None:
    vals = np.full(260, 2600.0)
    df = pd.DataFrame(
        {
            "time": 1_760_000_000 + np.arange(260, dtype=np.int64) * 3600,
            "open": vals,
            "high": vals,
            "low": vals,
            "close": vals,
            "volume": np.zeros(260),
        }
    )
    res = analyze_symbol("XAUUSD", "H1", df, source="CSV")
    assert res["prediction"]["bias"] == "NEUTRAL"
    assert res["prediction"]["side"] is None
    assert res["trade_plan"] is None
    assert res["prediction"]["model"]["ready"] is False


def test_trained_ml_reports_purged_split_baseline_and_brier() -> None:
    df = _synth_bars(340, drift=0.0, vol=0.0018, seed=99)
    res = analyze_symbol("EURUSD", "H1", df, source="CSV")
    model = res["prediction"]["model"]
    if model["ready"]:
        assert model["purge_gap_bars"] == 5
        assert model["baseline_accuracy"] is not None
        assert model["brier_score"] is not None
        assert 0.0 <= model["oos_accuracy"] <= 100.0
        probs = res["prediction"]["probabilities"]
        assert probs is not None
        assert abs((probs["up"] + probs["flat"] + probs["down"]) - 100.0) < 0.5
    else:
        assert model["oos_accuracy"] is None
        assert res["prediction"]["probabilities"] is None


def test_walk_forward_backtest_short_history_and_synthetic_flag() -> None:
    short_df = _synth_bars(100, seed=5)
    assert len(short_df) < MIN_BACKTEST_BARS
    res_short = run_walk_forward_backtest("EURUSD", "H1", short_df, source="CSV")
    assert "error" in res_short

    demo_df = _synth_bars(320, drift=0.0004, vol=0.0015, seed=21)
    res_demo = run_walk_forward_backtest("EURUSD", "H1", demo_df, source="DEMO", min_confidence=45.0)
    assert res_demo["is_synthetic"] is True
    assert "costs" in res_demo and res_demo["costs"]["total_cost_r"] >= 0
    assert "folds" in res_demo and len(res_demo["folds"]) >= 1
    assert all(f["purge_gap"] > 0 for f in res_demo["folds"])
    assert len(res_demo["limitations"]) >= 1
    for t in res_demo["trades"]:
        # Same-bar entry->SL/TP fill on entry bar (i+1) is allowed, never before entry
        assert t["entry_time"] <= t["exit_time"]
        assert t["cost_r"] is not None and t["cost_r"] > 0


def test_calibration_purges_both_windows_and_fits_scaler_on_prefix():
    from app.predictor import _calibration_window, _fit_ensemble

    y = np.arange(300) % 3
    x = np.arange(600).reshape(300, 2)
    train, cal = _calibration_window(y, 9)
    assert train[-1] + 9 < cal[0] and cal[-1] == len(y) - 1
    scaler, rf, gb, calibrated = _fit_ensemble(x, y, calibrate=True, horizon=9)
    assert calibrated and len(rf.calibrated_classifiers_) == len(gb.calibrated_classifiers_) == 1
    np.testing.assert_array_equal(scaler.mean_, x[train].mean(axis=0))
    for part in (train, cal):
        missing = y.copy()
        missing[part] %= 2
        assert _calibration_window(missing, 9) is None
    assert _calibration_window(y[:149], 5) is None


def test_csv_cache_includes_values_horizon_and_unavailable():
    from app.analysis import compute_indicators
    from app.predictor import _train_or_get_model

    def get(df, horizon=5):
        return _train_or_get_model("EURUSD", "H1", "CSV", compute_indicators(df, "EURUSD"), horizon)

    bars = _synth_bars(260)
    model = get(bars)
    assert model["model_ready"] and not model["calibrated"]
    assert get(bars) is model
    corrected = _synth_bars(260, seed=91)
    assert get(corrected) is not model
    flat = bars.assign(open=1., high=1., low=1., close=1.)
    unavailable = get(flat)
    assert not unavailable["model_ready"] and get(flat) is unavailable
    assert get(flat, 6) is not unavailable
    assert get(bars)["model_ready"]


def test_three_digit_plan_and_non_overlapping_folds():
    bars = _synth_bars(260, start_price=2100.003, vol=0.3, drift=0.2).round(3)
    result = analyze_symbol("XAUUSD", "H1", bars, "MT5", digits=3)
    assert result["trade_plan"]["entry"] == result["price"] == bars.close.iloc[-1]
    assert result["price"] != round(result["price"], 2)
    test = run_walk_forward_backtest("XAUUSD", "H1", bars, "MT5", digits=3, min_confidence=45)
    trades = test["trades"][::-1]
    assert test["digits"] == 3 and len(trades) > 4
    assert all(a["exit_time"] < b["entry_time"] for a, b in zip(trades, trades[1:]))
    if all(t["pnl_r"] >= 0 for t in trades):
        assert test["metrics"]["profit_factor"] is None
