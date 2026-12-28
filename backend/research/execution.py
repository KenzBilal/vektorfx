"""Causal single-series features and a shared five-bar bid/ask paper contract."""
from __future__ import annotations

import math

import numpy as np
import pandas as pd

from app.config import PAIR_SPECS
from .eligibility import HORIZON, WARMUP, gap_flags, runs
from .store import require

RISK_FRACTION = 0.005
THRESHOLD = 0.55
REWARD = 2
FEATURES = ("move1", "move3", "move6", "move24", "body", "wick", "range_ratio",
            "breakout", "efficiency", "tick_ratio", "spread_ratio", "vol_ratio")


def contract(symbol, digits):
    spec = PAIR_SPECS[symbol]
    points = 10**digits
    return dict(horizon=HORIZON, reward_r=REWARD, risk_fraction=RISK_FRACTION,
                floor_points=math.ceil(round(spec.base_spread_pips * spec.pip_size * points, 9)),
                slip_each_points=math.ceil(round(spec.default_slippage_pips * spec.pip_size * points, 9)),
                # Explicit conservative assumption for USD-quoted contracts, USD 7/lot round trip.
                fee_points=7 * points / spec.contract_size, min_risk=round(4 * spec.pip_size * points),
                threshold=THRESHOLD, stress_multiplier=2, spread_policy="max(reported, fixed floor)",
                zero_spread="unverified", costs_uncertain=True, execution_verified=False)


def trailing_sum(values, size):
    # Bounded arithmetic, even for very large ticks. No accumulator state from an older run.
    return sum(values.shift(i) for i in range(size))


def features(bars, costs, step):
    """All prices are integer broker points. No clock features, centering or backfill."""
    c, o, h, low = (bars[k].astype(float) for k in ("close", "open", "high", "low"))
    delta = c.diff()
    tr = np.maximum(h, c.shift()) - np.minimum(low, c.shift())
    atr = (trailing_sum(tr, WARMUP) / WARMUP).clip(lower=1)
    span = (h - low).clip(lower=1)
    path = trailing_sum(delta.abs(), WARMUP).clip(lower=1)
    ceiling, floor = h.rolling(WARMUP).max(), low.rolling(WARMUP).min()
    x = pd.DataFrame(index=bars.index)
    for lag in (1, 3, 6, 24):
        x[f"move{lag}"] = c.diff(lag) / atr
    x["body"] = (c - o) / span
    x["wick"] = (np.minimum(o, c) - low - (h - np.maximum(o, c))) / span
    x["range_ratio"] = tr / atr
    x["breakout"] = (c - floor) / (ceiling - floor).clip(lower=1)
    x["efficiency"] = c.diff(WARMUP).abs() / path
    x["tick_ratio"] = bars["ticks"] / (trailing_sum(bars["ticks"].astype(float), WARMUP) / WARMUP)
    x["spread_ratio"] = bars["spread"].clip(lower=costs["floor_points"]) / atr
    x["vol_ratio"] = (trailing_sum(tr, 6) / 6) / atr
    x["risk"] = np.ceil(1.5 * atr).clip(lower=costs["min_risk"])
    ids = runs(bars.ts.to_numpy(), step)
    ready = np.zeros(len(bars), dtype=bool)
    ready[WARMUP:] = ids[WARMUP:] == ids[:-WARMUP]
    x.loc[~ready] = np.nan
    x["trend"] = x["efficiency"] >= 0.35
    return x


def decide(probabilities):
    """Class 0 short, 1 abstain, 2 long. A class score is not a win rate."""
    best = probabilities.argmax(axis=1)
    return np.where(probabilities.max(axis=1) >= THRESHOLD, best, 1)


def non_overlapping(actions, positions):
    # Lock through expiry, even after an early exit. Stress uses the exact same entries.
    sides = np.ones(len(actions), dtype=int)
    next_free = 0
    for i in np.flatnonzero(actions != 1):
        if positions[i] >= next_free:
            sides[i] = actions[i]
            next_free = positions[i] + HORIZON
    return sides


def levels(entry, direction, risk):
    return entry - direction*risk, entry + direction*REWARD*risk


def execute(bars, indices, risk, direction, costs, multiplier=1, *, step):
    """One unit per decision. Bid OHLC, per-bar spread as ask proxy, adverse slippage both ways."""
    require(direction in (-1, 1) and multiplier in (1, 2), "invalid execution scenario")
    require(len(indices) and indices.min() >= 0 and indices.max()+HORIZON < len(bars)
            and np.all(risk > 0), "incomplete horizon or invalid risk")
    ids = runs(bars.ts.to_numpy(), step)
    require(np.all(ids[indices] == ids[indices+HORIZON]), "nonconsecutive execution horizon")
    spread = np.maximum(bars.spread.to_numpy(), costs["floor_points"]) * multiplier
    slip = costs["slip_each_points"] * multiplier
    fee = costs["fee_points"] * multiplier
    o, h, low, c = (bars[k].to_numpy(dtype=float) for k in ("open", "high", "low", "close"))
    first = indices + 1
    entry = o[first] + (spread[first] if direction == 1 else 0) + direction*slip
    stop, target = levels(entry, direction, risk)
    # A short must be covered at ask, including at stops and expiry.
    if direction == -1:
        o, h, low, c = (a + spread for a in (o, h, low, c))
    exit_at = indices + HORIZON
    price = c[exit_at].copy()
    outcome = np.full(len(indices), "TIME")
    for offset in range(1, HORIZON+1):
        j = indices + offset
        adverse, favorable = (low[j], h[j]) if direction == 1 else (h[j], low[j])
        gap_stop = direction*(o[j]-stop) <= 0
        gap_target = direction*(o[j]-target) >= 0
        hit_stop = (direction*(adverse-stop) <= 0) & ~gap_target
        hit_target = direction*(favorable-target) >= 0
        hit = (outcome == "TIME") & (hit_stop | hit_target)
        # Stop gaps slip through. Limit fills get no favorable gap improvement.
        fill = np.where(gap_stop, o[j], np.where(hit_stop, stop, target))
        price[hit] = fill[hit]
        exit_at[hit] = j[hit]
        outcome[hit] = np.where(hit_stop[hit], "SL", "TP")
    price -= direction*slip
    return dict(entry=entry, stop=stop, target=target, exit=price, exit_at=exit_at,
                outcome=outcome, net_r=(direction*(price-entry)-fee)/risk)


def samples(bars, costs, step, *, offset=0):
    """Build labels only for complete intervals. Offset is the slice's raw bar origin."""
    past, future = gap_flags(bars.ts.to_numpy(), step)
    indices = WARMUP + np.flatnonzero(~(past | future))
    require(len(indices), "no contiguous decision intervals")
    x = features(bars, costs, step)
    decision = x.iloc[indices].copy()
    risk = decision.risk.to_numpy()
    for side, sign in (("short", -1), ("long", 1)):
        for mult, suffix in ((1, ""), (2, "_stress")):
            decision[side + suffix] = execute(bars, indices, risk, sign, costs, mult, step=step)["net_r"]
    # Neither profitable, or both profitable from opposing intrabar paths, is ambiguous.
    buy, sell = decision.long > 0, decision.short > 0
    decision["label"] = np.select([sell & ~buy, buy & ~sell], [0, 2], default=1)
    decision["ts"] = bars.ts.iloc[indices]
    decision["end"] = bars.ts.to_numpy()[indices + HORIZON]
    decision["bar_index"] = indices + offset
    decision.index = indices + offset - WARMUP
    spread = bars.spread.to_numpy()
    decision["decision_zero_spread"] = spread[indices] == 0
    # Measure all five future bars independent of model, side or early exit.
    for name, mask in (("zero", spread == 0), ("below_floor", spread < costs["floor_points"])):
        count = np.cumsum(mask)
        decision[f"execution_{name}_bars"] = count[indices+HORIZON] - count[indices]
    require(np.isfinite(decision.to_numpy(dtype=float)).all(), "nonfinite features or outcomes")
    return decision


def audit_fills(bars, test, probabilities, costs, step):
    """Reconcile the last ten holdout fills with the exact outcomes used for labels."""
    sides = non_overlapping(decide(probabilities), test.bar_index.to_numpy())
    fills = []
    times = bars.ts.to_numpy()
    for i in np.flatnonzero(sides != 1)[-10:]:
        sign = int(sides[i])-1
        side = "long" if sign == 1 else "short"
        risk = int(test.risk.iloc[i])
        j = int(test.bar_index.iloc[i])
        require(times[j] == test.ts.iloc[i] and times[j+HORIZON] == test.end.iloc[i], "fill index mismatch")
        fill = execute(bars, np.array([j]), np.array([risk]), sign, costs, step=step)
        require(fill["net_r"][0] == test[side].iloc[i], "fill reconciliation failed")
        fills.append(dict(side=side, decision=int(times[j]), bar_index=j, entry_time=int(times[j+1]),
                          execution_zero_bars=int(test.execution_zero_bars.iloc[i]),
                          exit_bar=int(times[fill["exit_at"][0]]), expiry_bar=int(times[j+HORIZON]),
                          risk_points=risk, entry_points=float(fill["entry"][0]), stop_points=float(fill["stop"][0]),
                          target_points=float(fill["target"][0]), exit_points=float(fill["exit"][0]),
                          outcome=str(fill["outcome"][0]), net_r=float(fill["net_r"][0])))
    return fills
