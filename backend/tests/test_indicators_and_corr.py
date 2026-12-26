from __future__ import annotations

import numpy as np
import pandas as pd

from app.analysis import (
    _compute_daily_pivots,
    compute_indicators,
    compute_usd_strength_and_correlation,
    detect_smc_structure,
)


def _make_bars(closes: np.ndarray, start_ts: int = 1_767_225_600, step: int = 3600) -> pd.DataFrame:
    n = len(closes)
    times = start_ts + np.arange(n, dtype=np.int64) * step
    opens = np.concatenate(([closes[0]], closes[:-1]))
    highs = np.maximum(opens, closes) + 0.0005
    lows = np.minimum(opens, closes) - 0.0005
    return pd.DataFrame(
        {
            "time": times,
            "open": opens,
            "high": highs,
            "low": lows,
            "close": closes,
            "volume": np.full(n, 100.0),
        }
    )


def test_rsi_edge_cases_rising_falling_flat() -> None:
    rising = _make_bars(1.1000 + np.arange(60) * 0.0005)
    ind_up = compute_indicators(rising, "EURUSD")
    assert ind_up["rsi"].iloc[-1] == 100.0
    assert np.isfinite(ind_up["rsi"]).all()

    falling = _make_bars(1.2000 - np.arange(60) * 0.0005)
    ind_dn = compute_indicators(falling, "EURUSD")
    assert ind_dn["rsi"].iloc[-1] == 0.0
    assert np.isfinite(ind_dn["rsi"]).all()

    flat_vals = np.full(60, 1.1500)
    flat = pd.DataFrame(
        {
            "time": 1_767_225_600 + np.arange(60, dtype=np.int64) * 3600,
            "open": flat_vals,
            "high": flat_vals,
            "low": flat_vals,
            "close": flat_vals,
            "volume": np.zeros(60),
        }
    )
    ind_flat = compute_indicators(flat, "EURUSD")
    assert ind_flat["rsi"].iloc[-1] == 50.0
    for col in ("atr", "adx", "plus_di", "minus_di", "bb_pct", "stoch_rsi_k", "macd", "macd_hist"):
        assert np.isfinite(ind_flat[col]).all(), f"Non-finite value in {col}"


def test_daily_pivots_requires_two_utc_days() -> None:
    # Single UTC day -> None (no fabricated pivots from partial intraday bars)
    one_day = _make_bars(1.1000 + np.sin(np.arange(10)) * 0.001, start_ts=1_767_225_600, step=3600)
    assert _compute_daily_pivots(one_day, 5) is None

    # Two completed UTC days -> pivots match previous day H/L/C
    start = 1_767_225_600  # 2026-01-01 00:00:00 UTC
    rows = []
    for h in range(24):
        rows.append({"time": start + h * 3600, "open": 1.10, "high": 1.12, "low": 1.08, "close": 1.11, "volume": 10.0})
    for h in range(6):
        rows.append({"time": start + (24 + h) * 3600, "open": 1.11, "high": 1.13, "low": 1.09, "close": 1.12, "volume": 10.0})
    df = pd.DataFrame(rows)
    piv = _compute_daily_pivots(df, 5)
    assert piv is not None
    raw_p = (1.12 + 1.08 + 1.11) / 3.0
    assert piv["P"] == round(raw_p, 5)
    assert piv["R1"] == round(2 * raw_p - 1.08, 5)
    assert piv["S1"] == round(2 * raw_p - 1.12, 5)


def test_smc_structure_runs_on_clean_and_flat_series() -> None:
    flat_vals = np.full(80, 2000.0)
    flat = pd.DataFrame(
        {
            "time": 1_767_225_600 + np.arange(80, dtype=np.int64) * 3600,
            "open": flat_vals,
            "high": flat_vals,
            "low": flat_vals,
            "close": flat_vals,
            "volume": np.zeros(80),
        }
    )
    ind = compute_indicators(flat, "XAUUSD")
    smc = detect_smc_structure(ind, "XAUUSD")
    assert smc["structure_trend"] == "NEUTRAL"
    assert isinstance(smc["structure_events"], list)


def test_correlation_inner_joins_on_utc_timestamps() -> None:
    rng = np.random.default_rng(7)
    base_ts = 1_767_225_600
    n = 80
    shared = rng.normal(0, 0.002, n)
    eur = _make_bars(1.10 + np.cumsum(shared), start_ts=base_ts, step=3600)
    # Shift GBP by 10 hours so inner join has 70 shared timestamps instead of blind tail alignment
    gbp = _make_bars(1.25 + np.cumsum(shared), start_ts=base_ts + 10 * 3600, step=3600)
    # Make XAUUSD inversely correlated with half missing bars
    gold_closes = 2600.0 - np.cumsum(shared * 200.0)
    gold = _make_bars(gold_closes, start_ts=base_ts, step=3600).iloc[::2].reset_index(drop=True)

    res = compute_usd_strength_and_correlation({"EURUSD": eur, "GBPUSD": gbp, "XAUUSD": gold})
    corr = res["correlation"]
    assert corr["labels"] == ["EURUSD", "GBPUSD", "XAUUSD"]
    assert corr["aligned_bars"] >= 20
    # Verify diagonal is 1.0 and values are bounded [-1, 1]
    mat = np.array(corr["matrix"])
    assert np.allclose(np.diag(mat), 1.0)
    assert np.all((mat >= -1.0001) & (mat <= 1.0001))
