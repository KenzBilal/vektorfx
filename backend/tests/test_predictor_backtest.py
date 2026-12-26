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
