"""Predeclared baselines, non-overlapping paper returns and validation gates."""
from __future__ import annotations

import numpy as np

from .eligibility import CLASS_MIN, HORIZON, MIN_REPORTED, MIN_ROWS, TRADE_MIN
from .execution import RISK_FRACTION, decide, non_overlapping
from .store import require

BLOCK = 50
MIN_BLOCKS = 20


def partitions(n):
    """Development folds and final split before exclusions. Stops are exclusive."""
    require(n >= MIN_ROWS, f"insufficient history ({n} candidates, minimum {MIN_ROWS})")
    ranges = []
    for pct in (50, 60, 70, 80):
        start = n*pct//100
        end = n*(pct+10)//100-HORIZON if pct < 80 else n
        cal = (start-HORIZON)*4//5
        ranges.append((slice(0, cal-HORIZON), slice(cal, start-HORIZON), slice(start, end)))
    return ranges


def classes(y, minimum):
    counts = np.bincount(y, minlength=3)
    require(len(counts) == 3 and counts.min() >= minimum, f"insufficient class coverage (need {minimum} each)")
    return counts.tolist()


def negative_log(y, probs):
    return -np.log(probs[np.arange(len(y)), y].clip(1e-12, 1))


def scores(y, probs):
    require(probs.shape == (len(y), 3) and np.isfinite(probs).all() and (probs >= 0).all()
            and np.allclose(probs.sum(axis=1), 1), "invalid probabilities")
    correct = probs.argmax(axis=1) == y
    top = probs.max(axis=1)
    bins = []
    for bucket in np.unique(np.minimum((top*10).astype(int), 9)):
        mask = np.minimum((top*10).astype(int), 9) == bucket
        bins.append(dict(n=int(mask.sum()), score=float(top[mask].mean()), accuracy=float(correct[mask].mean())))
    return dict(accuracy=float(correct.mean()), brier=float(((probs-np.eye(3)[y])**2).sum(axis=1).mean()),
                log_loss=float(negative_log(y, probs).mean()), reliability=bins)


def benchmarks(train_y, test):
    # Majority argmax with empirical training frequencies for proper scores.
    prior = np.bincount(train_y, minlength=3) / len(train_y)
    rule = np.select([test.move6 < -1, test.move6 > 1], [0, 2], default=1)
    return dict(majority=np.tile(prior, (len(test), 1)), flat=np.tile([0., 1., 0.], (len(test), 1)),
                rule=np.eye(3)[rule])


def position_returns(test, actions):
    sides = non_overlapping(actions, test.bar_index.to_numpy())
    net = np.select([sides == 0, sides == 2], [test.short, test.long], default=0.)
    stress = np.select([sides == 0, sides == 2], [test.short_stress, test.long_stress], default=0.)
    return sides != 1, net, stress


def returns(net, active):
    trades = net[active]
    equity = np.r_[1., np.cumprod(np.maximum(0., 1 + trades*RISK_FRACTION))]
    drawdown = 1 - equity/np.maximum.accumulate(equity)
    losses = -trades[trades < 0].sum()
    return dict(trades=len(trades), sum_r=float(trades.sum()),
                profit_factor=float(trades[trades > 0].sum()/losses) if losses > 0 else None,
                mean_r=float(trades.mean()) if len(trades) else None,
                win_fraction=float((trades > 0).mean()) if len(trades) else None,
                return_pct=float(100*(equity[-1]-1)), drawdown_pct=float(100*drawdown.max()))


def blocks(positions):
    """Restart at each break. A short fragment never counts as a full block."""
    starts = np.r_[True, np.diff(positions) != 1]
    i = np.arange(len(positions))
    within_run = i - np.maximum.accumulate(np.where(starts, i, 0))
    return np.cumsum(within_run % BLOCK == 0) - 1


def lower_bound(delta, groups=None):
    """Approximate one-sided bound. Keep partial blocks with their actual weights."""
    if groups is None:
        groups = np.arange(len(delta)) // BLOCK
    sizes = np.bincount(groups)
    if (sizes == BLOCK).sum() < MIN_BLOCKS:
        return None
    residuals = np.bincount(groups, weights=delta-delta.mean())
    se = np.sqrt((residuals**2).sum()*len(sizes)/(len(sizes)-1)) / len(delta)
    return float(delta.mean() - 3.1*se)


def evaluate(test, train_y, raw, probs):
    y = test.label.to_numpy()
    groups = blocks(test.bar_index.to_numpy())
    result = dict(start=int(test.ts.iloc[0]), through=int(test.end.iloc[-1]), n=len(y),
                  classes=classes(y, CLASS_MIN["validation"]), uncalibrated=scores(y, raw), comparisons={},
                  full_blocks=int((np.bincount(groups) == BLOCK).sum()))
    active, net, stress = position_returns(test, decide(probs))
    result["fully_reported_trades"] = int((active & (test.execution_zero_bars.to_numpy() == 0)).sum())
    ll = negative_log(y, probs)
    result["model"] = dict(**scores(y, probs), base=returns(net, active), stress=returns(stress, active))
    for name, base in benchmarks(train_y, test).items():
        traded, pnl, stressed = position_returns(test, base.argmax(axis=1))
        result["comparisons"][name] = dict(
            **scores(y, base), base=returns(pnl, traded), stress=returns(stressed, traded),
            loss_gain_lower=lower_bound(negative_log(y, base)-ll, groups),
            net_gain_lower=lower_bound(net-pnl, groups), stress_gain_lower=lower_bound(stress-stressed, groups))
    trend = test.trend.to_numpy()
    result["regimes"] = {}
    for name, mask in (("trend", trend), ("range", ~trend)):
        result["regimes"][name] = dict(n=int(mask.sum()), base=returns(net, active & mask),
                                       stress=returns(stress, active & mask),
                                       scores=scores(y[mask], probs[mask]) if mask.any() else None)
    return result


def beats_baselines(window):
    model = window["model"]
    return all(model["log_loss"] < b["log_loss"] and model["brier"] < b["brier"]
               and model["accuracy"] > b["accuracy"] and model["stress"]["sum_r"] > b["stress"]["sum_r"]
               and model["base"]["sum_r"] > b["base"]["sum_r"]
               for b in window["comparisons"].values())


def failures(windows, final):
    reasons = []
    if sum(beats_baselines(w) for w in windows) < 2:
        reasons.append("unstable validation edge")
    if not beats_baselines(final):
        reasons.append("holdout fails baseline comparison")
    if any(b[k] is None or b[k] <= 0 for b in final["comparisons"].values()
           for k in ("loss_gain_lower", "net_gain_lower", "stress_gain_lower")):
        reasons.append("paired gain uncertain")
    for role, results in (("validation", windows), ("holdout", [final])):
        for i, w in enumerate(results, 1):
            name = f"validation fold {i}" if role == "validation" else role
            trades = w["model"]["base"]["trades"]
            if trades < TRADE_MIN[role]:
                reasons.append(f"too few non-overlapping positions in {name}")
            if w["fully_reported_trades"] < max(TRADE_MIN[role], MIN_REPORTED*trades):
                reasons.append(f"insufficient positions with reported execution spreads in {name}")
    if any(r["stress"]["trades"] < 20 or r["stress"]["sum_r"] <= 0 for r in final["regimes"].values()):
        reasons.append("weak regime coverage or stress result")
    if any(w["model"][scenario]["drawdown_pct"] > 20 for w in [*windows, final] for scenario in ("base", "stress")):
        reasons.append("paper drawdown exceeds 20%")
    return reasons
