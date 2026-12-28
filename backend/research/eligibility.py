"""Fixed native-time policy. All split bounds refer to unfiltered candidate ordinals."""
from __future__ import annotations

import numpy as np

from .store import require

WARMUP = 24
HORIZON = 5
MIN_ROWS = 6000
MIN_RETAINED = 0.5
MIN_REPORTED = 0.5
CLASS_MIN = dict(fit=80, calibration=30, validation=30, holdout=30)
TRADE_MIN = dict(validation=30, holdout=100)


def runs(times, step):
    """Equal IDs at two endpoints certify every intervening edge, including alignment."""
    delta = np.diff(times)
    require(step > 0 and np.all(delta > 0), "invalid interval or unordered native history")
    off_grid = times % step != 0
    return np.r_[0, np.cumsum((delta != step) | off_grid[1:] | off_grid[:-1])]


def gap_flags(times, step):
    ids = runs(times, step)
    d = np.arange(WARMUP, len(times)-HORIZON)
    return ids[d-WARMUP] != ids[d], ids[d] != ids[d+HORIZON]


def window(data, rows):
    # .loc is inclusive. The sparse index is d-WARMUP, even after filtering.
    return data.loc[rows.start:rows.stop-1]


def audit(times, step, splits):
    """Preflight uses timestamps only, including for the still-sealed final interval."""
    past, future = gap_flags(times, step)

    def describe(rows):
        left, right = past[rows], future[rows]
        excluded = int((left | right).sum())
        return dict(start=rows.start, stop=rows.stop, first=int(times[WARMUP+rows.start]),
                    last=int(times[WARMUP+rows.stop-1]), candidates=len(left),
                    eligible=len(left)-excluded, excluded=excluded,
                    lookback_gap=int(left.sum()), horizon_gap=int(right.sum()),
                    both=int((left & right).sum()))

    folds = []
    for i, (fit, cal, evaluation) in enumerate(splits):
        role = "holdout" if i == len(splits)-1 else "validation"
        folds.append(dict(fit=describe(fit), calibration=describe(cal), **{role: describe(evaluation)}))
    return dict(all=describe(slice(0, len(past))), folds=folds)


def annotate(info, data):
    """Only called when the corresponding outcomes are open for evaluation."""
    require(len(data) == info["eligible"], "eligibility mismatch")
    info.update(classes=np.bincount(data.label, minlength=3).tolist(),
                decision_zero_spread=int(data.decision_zero_spread.sum()),
                execution_zero_spread=int((data.execution_zero_bars > 0).sum()),
                execution_below_floor=int((data.execution_below_floor_bars > 0).sum()),
                fully_reported=int((data.execution_zero_bars == 0).sum()))


def insufficient(audits):
    reasons = []
    if audits["all"]["eligible"] < MIN_ROWS:
        reasons.append(f"insufficient eligible history (need {MIN_ROWS})")
    for i, fold in enumerate(audits["folds"], 1):
        for role, info in fold.items():
            if info["eligible"] < MIN_RETAINED*info["candidates"]:
                reasons.append(f"fold {i} {role} insufficient contiguous coverage")
            if "classes" in info and min(info["classes"]) < CLASS_MIN[role]:
                reasons.append(f"fold {i} {role} insufficient class coverage (need {CLASS_MIN[role]} each)")
    return reasons


def cost_failures(audits):
    return [f"fold {i} {role} insufficient reported execution spreads"
            for i, fold in enumerate(audits["folds"], 1) for role, info in fold.items()
            if info["fully_reported"] < MIN_REPORTED*info["eligible"]]
