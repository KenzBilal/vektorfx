"""Entirely synthetic tests of paper mechanics. No trading performance evidence."""
import json

import numpy as np
import pandas as pd
import pytest

from research.eligibility import HORIZON, WARMUP, annotate, audit, cost_failures, gap_flags
from research.execution import FEATURES, audit_fills, contract, decide, execute, features, samples
from research.learning import CANDIDATES, calibrated, fit, freeze, matrix, predict
from research.store import FIELDS, encode
from research.validation import (benchmarks, blocks, classes, lower_bound, partitions, position_returns,
                                 returns, scores)

STEP = 300
COSTS = contract("EURUSD", 5)


def fixture(n=1400):
    rng = np.random.default_rng(808)
    close = 100000 + rng.integers(-100, 101, n).cumsum()
    o = np.r_[100000, close[:-1]]
    return pd.DataFrame(dict(ts=np.arange(n)*300, open=o, high=np.maximum(o, close)+30,
                             low=np.minimum(o, close)-30, close=close, ticks=rng.integers(20, 100, n),
                             volume=0, spread=rng.integers(7, 15, n)), columns=FIELDS)


def test_causal_single_frame_features_and_outcomes():
    bars = fixture()
    original = features(bars, COSTS, STEP)
    changed = bars.copy()
    changed.loc[500:, ["open", "high", "low", "close", "ticks", "spread"]] *= 2
    changed["ts"] += 7200
    pd.testing.assert_frame_equal(original.iloc[:500], features(changed, COSTS, STEP).iloc[:500])
    data = samples(bars, COSTS, STEP)
    prefix = samples(changed, COSTS, STEP)
    until = data.end < bars.ts.iloc[500]
    pd.testing.assert_frame_equal(data.loc[until, list(FEATURES)+["label", "short", "long"]],
                                  prefix.loc[until, list(FEATURES)+["label", "short", "long"]])
    assert data.ts.iloc[0] == bars.ts.iloc[24] and data.end.iloc[-1] == bars.ts.iloc[-1]
    assert set(data.label) == {0, 1, 2} and (data.end-data.ts == 300*HORIZON).all()
    assert "ts" not in FEATURES and "end" not in FEATURES


@pytest.mark.parametrize("before,after", [
    ("2024-07-30 04:00", "2024-07-30 07:00"),  # unexplained Tuesday outage
    ("2024-08-01 03:00", "2024-08-01 12:10"),
    ("2024-08-02 23:55", "2024-08-05 00:00"),  # weekend
])
def test_both_sides_of_native_break_and_exact_feature_support(before, after):
    bars = fixture(180)
    g = 75
    bars.loc[:g-1, "ts"] += int(pd.Timestamp(before).timestamp()) - (g-1)*STEP
    bars.loc[g:, "ts"] += int(pd.Timestamp(after).timestamp()) - g*STEP
    original = bars.copy()
    data = samples(bars, COSTS, STEP)
    expected = np.r_[WARMUP:g-HORIZON, g+WARMUP:len(bars)-HORIZON]
    np.testing.assert_array_equal(data.bar_index, expected)
    np.testing.assert_array_equal(data.index, expected-WARMUP)
    np.testing.assert_array_equal(data.end, bars.ts.to_numpy()[expected+HORIZON])
    pd.testing.assert_frame_equal(bars, original)
    with pytest.raises(ValueError, match="nonconsecutive"):
        execute(bars, np.array([g-HORIZON]), np.array([10]), 1, COSTS, step=STEP)
    # The first legal post-gap row must match a fresh computation on exactly 30 bars.
    first = samples(bars.iloc[g:g+WARMUP+HORIZON+1], COSTS, STEP, offset=g)
    pd.testing.assert_frame_equal(first, data.loc[[g]], check_exact=True)
    bars.loc[:g-1, ["open", "high", "low", "close"]] *= 100
    bars.loc[:g-1, "ticks"] = 2**62
    changed = samples(bars, COSTS, STEP)
    pd.testing.assert_frame_equal(changed.loc[g:], data.loc[g:], check_exact=True)
    x = features(bars, COSTS, STEP)
    assert x.iloc[g:g+WARMUP][list(FEATURES)].isna().all().all()
    assert x.risk.iloc[g+WARMUP] == first.risk.iloc[0]


def test_grid_alignment_overlapping_gaps_and_strict_order():
    bars = fixture(6200)
    bars.loc[80:140, "ts"] += 1  # even equal deltas here lie on a shifted grid
    bars.loc[150:, "ts"] += 2*STEP
    times = bars.ts.to_numpy()
    n = len(times)-WARMUP-HORIZON
    info = audit(times, STEP, partitions(n))["all"]
    expected = []
    for d in range(WARMUP, len(times)-HORIZON):
        interval = times[d-WARMUP:d+HORIZON+1]
        if (interval % STEP == 0).all() and (np.diff(interval) == STEP).all():
            expected.append(d)
    np.testing.assert_array_equal(samples(bars, COSTS, STEP).bar_index, expected)
    assert info["both"] > 0 and info["eligible"] == len(expected)
    assert info["excluded"] == info["lookback_gap"]+info["horizon_gap"]-info["both"]
    with pytest.raises(ValueError, match="unordered"):
        gap_flags(np.array([0, STEP, STEP]), STEP)


def test_sparse_positions_fills_and_confidence_blocks_keep_original_clock():
    bars = fixture(150)
    bars.loc[60:, "ts"] += STEP
    test = samples(bars, COSTS, STEP)
    # Extra exclusions here stress spacing even when fewer than five rows survive.
    test = test[test.bar_index.isin([54, 84, 88, 89, 95])]
    actions = np.full(len(test), 2)
    active, net, stress = position_returns(test, actions)
    np.testing.assert_array_equal(active, [True, True, False, True, True])
    np.testing.assert_array_equal(stress[active], test.long_stress[active])
    fills = audit_fills(bars, test, np.eye(3)[actions], COSTS, STEP)
    assert [f["bar_index"] for f in fills] == [54, 84, 89, 95]
    for i, fill in zip(np.flatnonzero(active), fills):
        j = fill["bar_index"]
        assert fill["decision"] == bars.ts.iloc[j] and fill["entry_time"] == bars.ts.iloc[j+1]
        assert fill["expiry_bar"] == bars.ts.iloc[j+HORIZON] and fill["net_r"] == net[i]
    fragmented = np.arange(1200).reshape(-1, 40) + 30*np.arange(30)[:, None]
    groups = blocks(fragmented.ravel())
    assert np.all(np.bincount(groups) == 40)
    assert lower_bound(np.ones(1200), groups) is None
    # Short residual fragments still contribute to the bound.
    delta = np.r_[np.ones(1000), -2000.]
    assert lower_bound(delta, blocks(np.arange(len(delta)))) < 0


def test_zero_spreads_use_floor_and_all_execution_bars_without_feature_leakage():
    bars = fixture(100).assign(spread=COSTS["floor_points"])
    reference = samples(bars, COSTS, STEP)
    bars.loc[60, "spread"] = 0
    bars.loc[70, "spread"] = 1
    data = samples(bars, COSTS, STEP)
    columns = [*FEATURES, "short", "long", "short_stress", "long_stress", "label"]
    pd.testing.assert_frame_equal(data[columns], reference[columns])
    assert data.bar_index[data.decision_zero_spread].tolist() == [60]
    assert data.bar_index[data.execution_zero_bars > 0].tolist() == list(range(55, 60))
    assert data.bar_index[data.execution_below_floor_bars > 0].tolist() == [*range(55, 60), *range(65, 70)]
    bars.loc[60, "spread"] = 200
    changed = samples(bars, COSTS, STEP)
    np.testing.assert_array_equal(matrix(data[data.bar_index < 60]), matrix(changed[changed.bar_index < 60]))
    assert changed.long.loc[59-WARMUP] != data.long.loc[59-WARMUP]


def test_execution_evidence_requires_complete_windows_in_each_partition():
    bars = fixture(129)
    bars.loc[::HORIZON, "spread"] = 0  # 80% positive bars but no fully reported execution
    info = dict(eligible=100)
    annotate(info, samples(bars, COSTS, STEP))
    assert info["execution_zero_spread"] == 100 and info["fully_reported"] == 0
    audits = dict(folds=[dict(fit=dict(info, fully_reported=50), calibration=dict(info, fully_reported=49),
                              validation=dict(info, fully_reported=100)), dict(holdout=info)])
    assert cost_failures(audits) == ["fold 1 calibration insufficient reported execution spreads",
                                     "fold 2 holdout insufficient reported execution spreads"]


def test_purges_class_floors_and_no_change_baseline():
    folds = partitions(10000)
    for train, calibration, validation in folds:
        assert train.stop-1+HORIZON < calibration.start
        assert calibration.stop-1+HORIZON < validation.start
    assert folds[-2][-1].stop-1+HORIZON < folds[-1][-1].start
    assert folds[-1][-1].stop == 10000 and folds[-1][-1].start == 8000
    with pytest.raises(ValueError, match="insufficient"):
        partitions(5999)
    with pytest.raises(ValueError, match="class coverage"):
        classes(np.arange(5000) % 2, 30)
    test = pd.DataFrame(dict(move6=[-2, 0, 2]))
    comparison = benchmarks(np.array([0, 0, 1, 2]), test)
    np.testing.assert_array_equal(comparison["majority"][0], [0.5, 0.25, 0.25])
    np.testing.assert_array_equal(comparison["flat"].argmax(axis=1), [1, 1, 1])
    np.testing.assert_array_equal(comparison["rule"].argmax(axis=1), [0, 1, 2])
    assert scores(np.arange(3), comparison["rule"])["brier"] == 0
    assert lower_bound(np.ones(900)) is None and lower_bound(np.zeros(1100)) == 0


@pytest.mark.parametrize("name", list(CANDIDATES))
def test_calibration_disjoint_and_frozen_json_parity(name):
    data = samples(fixture(), COSTS, STEP)
    train, cal = data.iloc[:900], data.iloc[905:1250]
    with pytest.raises(ValueError, match="overlapping"):
        fit(name, train, data.iloc[904:1250])
    with pytest.raises(ValueError, match="class coverage"):
        fit(name, train, cal.assign(label=1))
    model, meta = fit(name, train, cal)
    frozen = json.loads(encode(freeze(name, model, meta, cal)))
    x = matrix(data.iloc[-100:])
    np.testing.assert_allclose(predict(frozen, x), calibrated(model.predict_proba(x), meta["temperature"]),
                               atol=1e-12, rtol=1e-10)
    # Changing calibration labels cannot change the fitted classifier.
    adjusted, _ = fit(name, train, cal.assign(label=2-cal.label))
    np.testing.assert_array_equal(adjusted.predict_proba(x), model.predict_proba(x))


def test_fill_costs_short_ask_and_expiry():
    bars = fixture(6).assign(open=10000, high=10000, low=10000, close=10000, spread=10)
    bars.loc[0, "close"] = 20000
    for sign in (-1, 1):
        def fill(mult):
            return execute(bars, np.array([0]), np.array([100]), sign, COSTS, mult, step=STEP)
        base = fill(1)
        assert base["entry"][0] == (10012 if sign == 1 else 9998)
        assert base["outcome"][0] == "TIME" and base["exit_at"][0] == 5
        assert base["net_r"][0] == pytest.approx(-0.21)
        assert fill(2)["net_r"][0] == pytest.approx(-0.42)
    with pytest.raises(ValueError, match="horizon"):
        execute(bars.iloc[:-1], np.array([0]), np.array([100]), 1, COSTS, step=STEP)


def test_stop_first_gaps_and_target_caps():
    bars = fixture(6).assign(open=10000, high=10000, low=10000, close=10000, spread=10)
    bars.loc[2, ["high", "low"]] = [10400, 9600]
    for sign in (-1, 1):
        def fill():
            return execute(bars, np.array([0]), np.array([100]), sign, COSTS, step=STEP)
        assert fill()["outcome"][0] == "SL" and fill()["exit_at"][0] == 2
        bars.loc[2, "open"] = 10000-sign*300
        assert fill()["net_r"][0] < -3
        bars.loc[2, "open"] = 10000+sign*300
        assert fill()["outcome"][0] == "TP" and fill()["net_r"][0] == pytest.approx(1.91)
        bars.loc[2, "open"] = 10000


def test_abstention_and_nonoverlapping_paper_positions():
    actions = decide(np.array([[.54, .10, .36], [.1, .8, .1], [.6, .2, .2], [.1, .2, .7]]))
    np.testing.assert_array_equal(actions, [1, 1, 0, 2])
    test = samples(fixture(50), COSTS, STEP)
    active, net, stress = position_returns(test, np.zeros(len(test)))
    np.testing.assert_array_equal(np.flatnonzero(active), np.arange(0, len(test), HORIZON))
    np.testing.assert_array_equal(stress[active], test.short_stress[active])
    assert returns(net, active)["trades"] == active.sum()
    assert returns(np.array([-1., 2.]), np.ones(2, dtype=bool))["drawdown_pct"] == pytest.approx(.5)
