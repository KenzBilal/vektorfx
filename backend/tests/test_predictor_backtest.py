from __future__ import annotations

import numpy as np
import pandas as pd

from app.predictor import (
    MIN_BACKTEST_BARS,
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


def test_requests_never_train_or_claim_a_model(monkeypatch):
    from sklearn.ensemble import GradientBoostingClassifier, RandomForestClassifier

    def forbidden(*args, **kwargs):
        raise AssertionError("request attempted to train")

    for cls in (RandomForestClassifier, GradientBoostingClassifier):
        monkeypatch.setattr(cls, "fit", forbidden)
    df = _synth_bars(340, drift=0.0005, vol=0.0018, seed=99)
    for source in ("CSV", "MT5", "DEMO", "MARKET"):
        result = analyze_symbol("EURUSD", "H1", df, source)
        prediction = result["prediction"]
        model = prediction["model"]
        assert not model["ready"] and model["status"] == "UNAVAILABLE"
        assert model["oos_accuracy"] is model["brier_score"] is prediction["probabilities"] is None
        assert prediction["side"] is result["trade_plan"] is None and prediction["bias"] == "NEUTRAL"
        assert not result["forecast_path"] and model["reason"]
        backtest = run_walk_forward_backtest("EURUSD", "H1", df, source)
        assert backtest["metrics"]["ml_oos_accuracy"] is None
        assert all(not fold["ml_used"] for fold in backtest["folds"])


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


def test_chart_corrections_and_horizons_never_reuse_a_model():
    for seed, horizon in ((42, 5), (91, 5), (91, 6)):
        bars = _synth_bars(260, seed=seed)
        result = analyze_symbol("EURUSD", "H1", bars, "CSV", horizon=horizon)
        assert result["price"] == round(bars.close.iloc[-1], 5)
        assert result["prediction"]["horizon_bars"] == horizon
        assert not result["prediction"]["model"]["ready"] and not result["forecast_path"]


def test_three_digit_price_and_non_overlapping_folds():
    bars = _synth_bars(260, start_price=2100.003, vol=0.3, drift=0.2).round(3)
    result = analyze_symbol("XAUUSD", "H1", bars, "MT5", digits=3)
    assert result["trade_plan"] is None
    assert result["price"] == bars.close.iloc[-1]
    assert result["price"] != round(result["price"], 2)
    test = run_walk_forward_backtest("XAUUSD", "H1", bars, "MT5", digits=3, min_confidence=45)
    trades = test["trades"][::-1]
    assert test["digits"] == 3 and len(trades) > 4
    assert all(a["exit_time"] < b["entry_time"] for a, b in zip(trades, trades[1:]))
    if all(t["pnl_r"] >= 0 for t in trades):
        assert test["metrics"]["profit_factor"] is None
