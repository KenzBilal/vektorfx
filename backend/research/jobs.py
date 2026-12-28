"""Isolated training, single-use holdouts and pinned offline paper scoring."""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd
import sklearn

from app.config import TIMEFRAME_SECONDS
from .eligibility import (CLASS_MIN, HORIZON, MIN_REPORTED, MIN_RETAINED, MIN_ROWS, TRADE_MIN,
                          WARMUP, annotate, audit, cost_failures, insufficient, window)
from .execution import FEATURES, audit_fills, contract, decide, features, levels, non_overlapping, samples
from .learning import (CANDIDATES, TEMPERATURES, assess, fit, freeze, matrix,
                       predict, select)
from .store import FIELDS, PROVENANCE, SERIES, encode, gap_digest, require, sha
from .validation import BLOCK, MIN_BLOCKS, failures, partitions

CAVEATS = dict(live_qualified=False, costs_uncertain=True,
               scores="Class scores describe labels on complete intervals. They do not estimate trade win rates",
               confidence="Approximate block bounds. Outages may hide adverse moves and cannot be foreseen",
               execution="Bar spreads are proxies. Slippage, fees and executable fills are unverified")


def version():
    here = Path(__file__).resolve().parent
    sources = [*sorted(here.glob("*.py")), here.parent / "app/config.py"]
    return dict(schema=2, python=sys.version.split()[0], numpy=np.__version__, pandas=pd.__version__,
                sklearn=sklearn.__version__, code=sha(encode({p.name: sha(p.read_bytes()) for p in sources})))


def fingerprint(bars):
    return sha(bars.loc[:, list(FIELDS)].to_numpy(dtype="<i8").tobytes())


def current_import(db, key, max_age):
    require(key in SERIES, "unsupported market")
    attempt = db.execute("SELECT * FROM audit WHERE series=? ORDER BY id DESC LIMIT 1", (key,)).fetchone()
    require(attempt and attempt["status"] in ("accepted", "replay"), "latest export missing or rejected")
    conflict = db.execute("SELECT 1 FROM audit WHERE series=? AND detail LIKE 'conflicting revision%'", (key,))
    require(not conflict.fetchone(), "conflict requires independent archive review")
    latest = db.execute("SELECT * FROM imports WHERE series=? AND run=?", (key, attempt["run"])).fetchone()
    require(latest and 0 <= time.time()-latest["captured"] <= max_age, "stale or future capture")
    symbol, frame = SERIES[key]
    meta = json.loads(latest["manifest"])
    expected = dict(PROVENANCE, symbol=symbol, alias=symbol, frame=frame, captured_utc=latest["captured"],
                    anchor=latest["anchor"], digits=latest["digits"], run=latest["run"])
    require(len(latest["sha"]) == 64 and all(meta.get(k) == value for k, value in expected.items()),
            "untrusted provenance")
    return meta, latest["sha"]


def snapshot(db, key, max_age):
    with db:
        db.execute("BEGIN")
        meta, digest = current_import(db, key, max_age)
        rows = db.execute("SELECT ts,open,high,low,close,ticks,volume,spread FROM bars WHERE series=? ORDER BY ts", (key,))
        bars = pd.DataFrame.from_records(rows, columns=FIELDS)
    frame = meta["frame"]
    require(len(bars) and bars.ts.iloc[-1] + TIMEFRAME_SECONDS[frame] == meta["anchor"], "latest closed bar missing")
    return bars, meta, digest


def reserve(db, key, through, first, dataset, digest):
    # Commit BEFORE testing. Even a crash must not make this tail eligible again.
    with db:
        db.execute("BEGIN IMMEDIATE")
        previous = db.execute("SELECT max(through) FROM trials WHERE series=?", (key,)).fetchone()[0]
        require(previous is None or first > previous, "holdout already consumed, wait for a disjoint tail")
        require(current_import(db, key, 7*86400)[1] == digest, "export changed during selection")
        db.execute("INSERT INTO trials(series,through,dataset) VALUES(?,?,?)", (key, through, dataset))


def train(db, key):
    bars, meta, digest = snapshot(db, key, 7*86400)
    costs = contract(meta["symbol"], meta["digits"])
    n = len(bars)-WARMUP-HORIZON
    splits = partitions(n)
    fit_rows, cal_rows, holdout = splits[-1]
    start = holdout.start
    through, first = int(bars.ts.iloc[-1]), int(bars.ts.iloc[WARMUP+start])
    previous = db.execute("SELECT max(through) FROM trials WHERE series=?", (key,)).fetchone()[0]
    require(previous is None or first > previous, "holdout already consumed, wait for a disjoint tail")
    step = TIMEFRAME_SECONDS[meta["frame"]]
    gaps = gap_digest(zip(bars.ts, bars.ts.iloc[1:]), step)
    audits = audit(bars.ts.to_numpy(), step, splits)
    policy = dict(step_seconds=step, warmup=WARMUP, horizon=HORIZON, purge=HORIZON,
                  gaps="exclude any nonconsecutive or off-grid edge, including weekends",
                  min_eligible=MIN_ROWS, min_retained_fraction=MIN_RETAINED, min_per_class=CLASS_MIN,
                  min_fully_reported_fraction=MIN_REPORTED, min_fully_reported_trades=TRADE_MIN,
                  min_full_blocks=MIN_BLOCKS)
    report = dict(status="ABSTAIN", series=key, export=meta, export_sha256=digest, **CAVEATS,
                  version=version(), features=list(FEATURES), contract=costs, gaps_sha256=gaps,
                  bars=len(bars), first=int(bars.ts.iloc[0]), through=through, usable=audits["all"]["eligible"],
                  candidates=CANDIDATES, temperatures=TEMPERATURES, policy=policy, eligibility=audits,
                  block_size=BLOCK, created_utc=int(time.time()), artifact_sha256=None,
                  holdout_consumed=False, reasons=insufficient(audits))
    if report["reasons"]:
        return report

    # Truncate raw input BEFORE making training labels. Final prices are inaccessible to selection.
    development = samples(bars.iloc[:WARMUP+start], costs, step)
    for fold, (fit_slice, cal_slice, validation_slice) in zip(audits["folds"], splits):
        annotate(fold["fit"], window(development, fit_slice))
        annotate(fold["calibration"], window(development, cal_slice))
        if "validation" in fold:
            annotate(fold["validation"], window(development, validation_slice))
    report["reasons"] = insufficient(audits)
    if report["reasons"]:
        return report
    winner, windows = select(development, splits[:-1])
    fit_data, cal_data = window(development, fit_rows), window(development, cal_rows)
    model, fit_meta = fit(winner, fit_data, cal_data)
    frozen = freeze(winner, model, fit_meta, cal_data)
    dataset = fingerprint(bars)
    reserve(db, key, through, first, dataset, digest)
    report.update(dataset_sha256=dataset, selected=winner, validation=windows, holdout_consumed=True,
                  zero_spreads=int((bars.spread == 0).sum()), model_sha256=sha(encode(frozen)))
    artifact = None
    try:
        # Only the 24 prior bars are reused for causal warmup. No refit on final observations.
        test = samples(bars.iloc[start:], costs, step, offset=start)
        annotate(audits["folds"][-1]["holdout"], test)
        reasons = insufficient(audits)
        require(not reasons, ", ".join(reasons))
        final, probs = assess(model, fit_meta, fit_data, test)
        final["recent_fills"] = audit_fills(bars, test, probs, costs, step)
        report["holdout"] = final
        reasons = failures(windows[winner], final) + cost_failures(audits)
        if through-report["first"] < 2*365*86400:
            reasons.append("less than two years across regimes")
        report["reasons"] = reasons
        if not reasons:
            report["status"] = "PAPER_ONLY"
            artifact = encode(dict(model=frozen, evidence=sha(encode(report))))
            report["artifact_sha256"] = sha(artifact)
    except ValueError as exc:
        report["reasons"] = [str(exc)]
    with db:
        db.execute("UPDATE trials SET report=?,artifact=?,sha=? WHERE series=? AND through=?",
                   (encode(report).decode(), artifact, report["artifact_sha256"], key, through))
    return report


def paper(db, key, pin):
    """Offline diagnostic on subsequent exports. Cannot authorize an API prediction."""
    trial = db.execute("SELECT * FROM trials WHERE series=? ORDER BY through DESC LIMIT 1", (key,)).fetchone()
    require(trial and trial["artifact"] and pin == trial["sha"] == sha(trial["artifact"]), "no trusted artifact")
    report = json.loads(trial["report"])
    artifact = json.loads(trial["artifact"])
    require(report["artifact_sha256"] == pin and report["status"] == "PAPER_ONLY" and report["series"] == key
            and report["version"] == version() and report["through"] == trial["through"]
            and report["dataset_sha256"] == trial["dataset"] and report["holdout_consumed"]
            and not report["reasons"] and report["model_sha256"] == sha(encode(artifact["model"]))
            and artifact["evidence"] == sha(encode(dict(report, artifact_sha256=None)))
            and 0 <= time.time()-report["created_utc"] <= 30*86400, "invalid or stale evidence")
    bars, meta, digest = snapshot(db, key, 120)
    costs = contract(meta["symbol"], meta["digits"])
    require(costs == report["contract"] and meta["digits"] == report["export"]["digits"]
            and meta["captured_utc"] > report["export"]["captured_utc"], "incompatible export")
    past = bars.ts <= trial["through"]
    require(not past.all() and fingerprint(bars[past]) == report["dataset_sha256"], "no new bar or revised prefix")
    step = TIMEFRAME_SECONDS[meta["frame"]]
    age_at_capture = meta["server_now"]-meta["anchor"]
    require(0 <= age_at_capture <= 120, "late paper observation")
    # Replay forward locks causally. Never inspect a future horizon to decide whether to score.
    x = features(bars, costs, step)
    require(pd.notna(x.risk.iloc[-1]), "incomplete contiguous paper warmup")
    require(bars.spread.iloc[-1] > 0, "unverified current spread")
    positions = np.flatnonzero(~past & x.risk.notna() & (bars.spread > 0))
    latest = x.iloc[positions]
    probabilities = predict(artifact["model"], matrix(latest))
    actions = non_overlapping(decide(probabilities), positions)
    require(current_import(db, key, 120)[1] == digest, "export changed during scoring")
    require(time.time()-meta["captured_utc"]+age_at_capture <= 120, "late paper observation")
    if actions[-1] == 1:
        return dict(status="ABSTAIN", reason="horizon locked or insufficient directional score", **CAVEATS)
    sign = int(actions[-1])-1
    stop, target = levels(0, sign, int(latest.risk.iloc[-1]))
    return dict(status="PAPER_ONLY", series=key, as_of_native=int(bars.ts.iloc[-1]), **CAVEATS,
                side="long" if sign > 0 else "short", class_scores=probabilities[-1].tolist(),
                entry="next open ask" if sign > 0 else "next open bid", contract=costs,
                stop_offset_points=stop, target_offset_points=target, artifact_sha256=pin)
