"""Fabricated CopyRates envelopes for storage mechanics ONLY. Never market evidence."""
import json
import re
import sqlite3
import time
from pathlib import Path

import numpy as np
import pytest

from app.config import TIMEFRAME_SECONDS
from research.jobs import snapshot, train
from research.store import CHUNK, PROVENANCE, SERIES, connect, coverage, ingest


@pytest.fixture
def db(tmp_path):
    home = tmp_path / "vfx-research"
    home.mkdir(mode=0o700)
    conn = connect(home)
    yield conn
    conn.close()


def synthetic(n=10, frame="M5", seed=4):
    rng = np.random.default_rng(seed)
    close = 120000 + rng.integers(-95, 96, n).cumsum()
    step = TIMEFRAME_SECONDS[frame]
    result = []
    for i, value in enumerate(close):
        c, o = int(value), int(close[i-1]) if i else 120000
        result.append([(round(time.time()/step)-n+i)*step, o/1e5, (max(o, c)+10)/1e5,
                       (min(o, c)-10)/1e5, c/1e5, 50+i%17, 0, 8])
    return result


def export(root, rows, key="EURUSD-M5", age=10):
    symbol, frame = SERIES[key]
    stamp = int(time.time())-age
    path = root / "VektorFXResearch" / f"{stamp}-123"
    path.mkdir(parents=True, exist_ok=True)
    header = dict(PROVENANCE, run=path.name, symbol=symbol, alias=symbol, frame=frame, digits=5,
                  anchor=rows[-1][0]+TIMEFRAME_SECONDS[frame])
    chunks = 0
    for start in range(0, len(rows), CHUNK):
        chunk = dict(header, index=chunks, shift=start+1, bars=rows[::-1][start:start+CHUNK][::-1])
        (path / f"{key}-{chunks}.json").write_text(json.dumps(chunk))
        chunks += 1
    meta = dict(header, requested=len(rows), copied=len(rows), chunks=chunks, limit=300001,
                server_now=header["anchor"]+2, captured_utc=stamp)
    (path / f"{key}-done.json").write_text(json.dumps(meta))
    return path


def change(path, name, **kwargs):
    file = path / f"EURUSD-M5-{name}.json"
    file.write_text(json.dumps(dict(json.loads(file.read_text()), **kwargs)))


def test_storage_replay_increment_conflict_and_coverage(tmp_path, db):
    rows = synthetic(2010)
    path = export(tmp_path, rows[:-3], age=40)
    assert db.execute("PRAGMA journal_mode").fetchone()[0] == "wal"
    assert ingest(db, path)["EURUSD-M5"]["status"] == "accepted"
    assert ingest(db, path)["EURUSD-M5"]["status"] == "replay"
    next_run = export(tmp_path, rows[-6:], age=30)
    assert "3 inserted, 3 identical" in ingest(db, next_run)["EURUSD-M5"]["detail"]
    info = coverage(db)
    assert len(info) == 25 and info["EURUSD-M5"]["count"] == len(rows)
    assert info["EURUSD-M5"]["first"] == rows[0][0] and not info["EURUSD-M5"]["gaps"]
    assert info["XAUUSD-H4"]["last_attempt"]["status"] == "missing"
    assert db.execute("SELECT count(*) FROM imports").fetchone()[0] == 2
    rows[0][-1] += 1
    conflict = export(tmp_path, rows)
    assert "conflicting revision" in ingest(db, conflict)["EURUSD-M5"]["detail"]
    assert db.execute("SELECT spread FROM bars ORDER BY ts LIMIT 1").fetchone()[0] == 8
    assert db.execute("SELECT count(*) FROM imports").fetchone()[0] == 2
    assert ingest(db, next_run)["EURUSD-M5"]["status"] == "replay"
    with pytest.raises(ValueError, match="conflict"):
        snapshot(db, "EURUSD-M5", 120)


@pytest.mark.parametrize("name,patch", [
    ("done", {"alias": "USDJPY"}), ("0", {"broker": "different"}), ("0", {"basis": "UTC"}),
    ("done", {"version": True}), ("0", {"symbol": "XAUUSD"}), ("0", {"shift": 0}),
    ("done", {"source": "DEMO"}), ("done", {"source": "CSV"}), ("0", {"frame": "H1"}),
    ("done", {"digits": 3}), ("done", {"requested": 11}), ("done", {"limit": 10}),
    ("done", {"captured_utc": 4102444800}), ("done", {"unknown": "reject"}),
])
def test_strict_metadata(tmp_path, db, name, patch):
    path = export(tmp_path, synthetic())
    change(path, name, **patch)
    assert ingest(db, path)["EURUSD-M5"]["status"] == "rejected"
    assert db.execute("SELECT count(*) FROM bars").fetchone()[0] == 0


@pytest.mark.parametrize("column,value", [(0, 0), (1, -1), (1, 1.123456), (2, 0.01), (3, 3),
                                          (4, float("nan")), (5, 0), (6, False), (7, -1)])
def test_malformed_rows_rollback_later_chunk(tmp_path, db, column, value):
    rows = synthetic(2005)
    rows[1][column] = value
    path = export(tmp_path, rows)
    assert ingest(db, path)["EURUSD-M5"]["status"] == "rejected"
    assert db.execute("SELECT count(*) FROM bars").fetchone()[0] == 0


@pytest.mark.parametrize("kind", ["duplicate", "reverse", "off-grid", "anchor", "partial", "symlink", "hardlink"])
def test_timestamp_and_file_boundaries(tmp_path, db, kind):
    rows = synthetic()
    if kind == "duplicate":
        rows[1] = rows[0]
    elif kind == "reverse":
        rows[1], rows[2] = rows[2], rows[1]
    elif kind == "off-grid":
        rows[1][0] += 1
    elif kind == "anchor":
        rows[1][0] = rows[-1][0]+300
    path = export(tmp_path, rows)
    file = path / "EURUSD-M5-0.json"
    if kind in ("symlink", "hardlink", "partial"):
        target = file.rename(tmp_path / "fixture")
        if kind == "symlink":
            file.symlink_to(target)
        if kind == "hardlink":
            file.hardlink_to(target)
    assert ingest(db, path)["EURUSD-M5"]["status"] == "rejected"


def test_gaps_stale_small_and_isolation(tmp_path, db):
    rows = synthetic()
    del rows[3]
    path = export(tmp_path, rows, age=300)
    ingest(db, path)
    info = coverage(db)["EURUSD-M5"]
    assert info["gaps"] == [dict(prev=rows[2][0], ts=rows[3][0], empty_slots=1)]
    assert info["gaps_sha256"]
    with pytest.raises(ValueError, match="stale"):
        snapshot(db, "EURUSD-M5", 120)
    with pytest.raises(ValueError, match="insufficient history"):
        train(db, "EURUSD-M5")
    with pytest.raises(ValueError, match="missing"):
        train(db, "AUDUSD-M5")
    with pytest.raises(ValueError):
        ingest(db, tmp_path)
    (path / "unexpected.csv").touch()
    with pytest.raises(ValueError, match="unexpected file"):
        ingest(db, path)


def test_script_is_read_only_and_research_only():
    script = (Path(__file__).parents[2]/"mt5_bridge/VektorFX_Research.mq5").read_text()
    assert "void OnStart()" in script and "VektorFXResearch" in script and "FILE_COMMON" in script
    assert "int shift = 1 + copied - overlap" in script and "CopyRates(s,tf,shift,count+overlap,rates)" in script
    assert "SERIES_SYNCHRONIZED" in script and "TERMINAL_MAXBARS" in script
    assert not re.search(r"OnTick|OnTimer|OnInit|OrderSend|CTrade|#import|#include|WebRequest|Socket|"
                         r"FILE_REWRITE|ACCOUNT_(?!SERVER|TRADE_ALLOWED)|ServerUtc|VektorFX\\", script)
    assert 'TerminalInfoString(TERMINAL_PATH)' in script and 'TerminalInfoString(TERMINAL_DATA_PATH)' in script
    assert 'if(!DedicatedResearchTerminal())' in script
    assert '!AccountInfoInteger(ACCOUNT_TRADE_ALLOWED)' in script
    assert 'SymbolSelect(s,true)' in script


def test_offline_end_to_end_no_edge_and_holdout_burn(tmp_path, db, monkeypatch):
    from research import jobs
    from research.execution import HORIZON, WARMUP
    from research.validation import partitions

    rows = synthetic(7300)
    splits = partitions(len(rows)-WARMUP-HORIZON)
    split = splits[-1][-1].start
    # Include a break at the exact nominal holdout boundary and one inside it.
    for gap in (100, 3200, 3800, 5200, WARMUP+split, 6800):
        for row in rows[:gap]:
            row[0] -= 300
    path = export(tmp_path, rows)
    assert ingest(db, path)["EURUSD-M5"]["status"] == "accepted"
    gaps = coverage(db)["EURUSD-M5"]["gaps_sha256"]
    select = jobs.select
    original_samples = jobs.samples

    def sealed(bars, *args, **kwargs):
        reserved = db.execute("SELECT count(*) FROM trials").fetchone()[0]
        if reserved:
            assert bars.ts.iloc[0] == rows[split][0] and kwargs["offset"] == split
        else:
            assert len(bars) == WARMUP+split
        return original_samples(bars, *args, **kwargs)

    def guard(development, folds):
        assert development.end.max() == rows[WARMUP+split-1][0]
        assert db.execute("SELECT count(*) FROM trials").fetchone()[0] == 0
        return select(development, folds)

    monkeypatch.setattr(jobs, "select", guard)
    monkeypatch.setattr(jobs, "samples", sealed)
    report = train(db, "EURUSD-M5")
    assert report["status"] == "ABSTAIN" and report["artifact_sha256"] is None
    assert report["holdout_consumed"] and report["gaps_sha256"] == gaps
    assert report["dataset_sha256"] == jobs.fingerprint(snapshot(db, "EURUSD-M5", 120)[0])
    assert report["usable"] == len(rows)-WARMUP-HORIZON-6*(WARMUP+HORIZON)
    assert db.execute("SELECT count(*) FROM bars").fetchone()[0] == len(rows)
    assert "paired gain uncertain" in report["reasons"]
    assert report["holdout"]["start"] == rows[WARMUP+split+WARMUP][0]
    assert report["holdout"]["through"] == rows[-1][0]
    assert report["holdout"]["calibration"]["through"] < report["holdout"]["start"]
    assert set(report["validation"]) == {"forest", "boost"}
    for windows in report["validation"].values():
        assert len(windows) == 3 and windows[-1]["through"] < report["holdout"]["start"]
        for w in windows:
            assert w["fit"]["through"] < w["calibration"]["first"]
            assert w["calibration"]["through"] < w["start"]
            assert set(w["comparisons"]) == {"majority", "rule", "flat"}
            assert all(k in w["model"] for k in ("accuracy", "brier", "log_loss", "base", "stress"))
        for fold, slices, result in zip(report["eligibility"]["folds"], splits, [*windows, report["holdout"]]):
            for role, span in zip(("fit", "calibration", "holdout" if "holdout" in fold else "validation"), slices):
                info = fold[role]
                assert (info["start"], info["stop"]) == (span.start, span.stop)
                assert info["first"] == rows[WARMUP+span.start][0]
                assert info["last"] == rows[WARMUP+span.stop-1][0]
                assert info["excluded"] == info["lookback_gap"]+info["horizon_gap"]-info["both"]
                assert info["eligible"] + info["excluded"] == span.stop-span.start
                metrics = result[role] if role in ("fit", "calibration") else result
                assert metrics["n"] == info["eligible"] == info["fully_reported"]
                assert metrics["classes"] == info["classes"]
    with pytest.raises(ValueError, match="consumed"):
        train(db, "EURUSD-M5")
    with pytest.raises(ValueError, match="trusted"):
        jobs.paper(db, "EURUSD-M5", "0"*64)


@pytest.mark.parametrize("spread", [0, 6])
def test_synthetic_cycle_exercises_artifact_pinning_and_forward_only(tmp_path, db, monkeypatch, spread):
    """Deliberately predictable repeating fixture. Exercises gates without overriding them."""
    from research.jobs import paper

    key = "EURUSD-H4"
    step = TIMEFRAME_SECONDS["H4"]
    now = 1800000000
    monkeypatch.setattr(time, "time", lambda: now)
    rows = synthetic(8001, "H4")
    pattern = [140]*15 + [0]*10 + [-140]*15 + [0]*10
    o = 120000
    for i, row in enumerate(rows):
        phase = i % len(pattern)
        c = o + pattern[phase]
        row[1:6] = [o/1e5, (max(o, c)+10)/1e5, (min(o, c)-10)/1e5, c/1e5, 100+10*phase]
        row[-1] = spread
        o = c
    ingest(db, export(tmp_path, rows[:-1], key, age=40))
    result = train(db, key)
    assert not result["live_qualified"] and result["costs_uncertain"]
    assert not result["contract"]["execution_verified"] and "do not estimate trade win" in result["scores"]
    assert "Outages" in result["confidence"]
    assert result["policy"]["min_fully_reported_fraction"] == 0.5
    assert result["contract"]["floor_points"] == 6 and result["contract"]["stress_multiplier"] == 2
    if not spread:
        # Same economics as the reported floor case. Missing evidence alone must block it.
        assert result["status"] == "ABSTAIN" and result["zero_spreads"] == 8000
        assert result["holdout"]["fully_reported_trades"] == 0
        assert result["reasons"] and all("reported execution spreads" in r for r in result["reasons"])
        for fold in result["eligibility"]["folds"]:
            for info in fold.values():
                assert info["execution_zero_spread"] == info["decision_zero_spread"] == info["eligible"]
                assert info["fully_reported"] == 0
        assert db.execute("SELECT artifact FROM trials").fetchone()[0] is None
        with pytest.raises(ValueError, match="consumed"):
            train(db, key)
        return
    assert result["status"] == "PAPER_ONLY" and not result["reasons"]
    fills = result["holdout"]["recent_fills"]
    assert len(fills) == 10
    for fill in fills:
        assert fill["decision"] < fill["entry_time"] <= fill["exit_bar"] <= fill["expiry_bar"]
        assert abs(fill["stop_points"]-fill["entry_points"]) == fill["risk_points"]
    pin = result["artifact_sha256"]
    with pytest.raises(ValueError, match="incompatible"):
        paper(db, key, pin)
    ingest(db, export(tmp_path, rows[-10:], key))
    with pytest.raises(ValueError, match="trusted"):
        paper(db, key, "0"*64)
    with pytest.raises(ValueError, match="trusted"):
        paper(db, "GBPUSD-H4", pin)
    forward = paper(db, key, pin)
    assert forward["status"] == "PAPER_ONLY" and forward["as_of_native"] == rows[-1][0]
    assert forward["costs_uncertain"] and not forward["live_qualified"]
    assert forward["stop_offset_points"] * -2 == forward["target_offset_points"]
    assert forward["contract"] == result["contract"]
    now += 111
    with pytest.raises(ValueError, match="stale"):
        paper(db, key, pin)

    # A missing bar right after the old prefix. Wait for exactly 25 new consecutive bars.
    fresh = [row.copy() for row in rows[-25:]]
    for i, row in enumerate(fresh):
        row[0] = rows[-1][0]+(i+2)*step
    now = fresh[-2][0]+step
    assert ingest(db, export(tmp_path, fresh[:-1], key))[key]["status"] == "accepted"
    with pytest.raises(ValueError, match="warmup"):
        paper(db, key, pin)
    now += step
    assert ingest(db, export(tmp_path, fresh, key))[key]["status"] == "accepted"
    assert paper(db, key, pin)["as_of_native"] == fresh[-1][0]
    now += 109  # 119 seconds since capture plus two server seconds at capture
    with pytest.raises(ValueError, match="late"):
        paper(db, key, pin)
    now += step
    newest = [fresh[-1][0]+step, *fresh[-1][1:-1], 0]
    assert ingest(db, export(tmp_path, [newest], key))[key]["status"] == "accepted"
    with pytest.raises(ValueError, match="unverified current spread"):
        paper(db, key, pin)
    # Complete envelope, but the newest closed bar before the forming anchor is absent.
    now += step
    path = export(tmp_path, [newest], key)
    for file in path.glob(f"{key}-*.json"):
        obj = json.loads(file.read_text())
        obj["anchor"] += step
        if "server_now" in obj:
            obj["server_now"] += step
        file.write_text(json.dumps(obj))
    assert ingest(db, path)[key]["status"] == "accepted"
    with pytest.raises(ValueError, match="latest closed bar missing"):
        paper(db, key, pin)
    db.execute("UPDATE trials SET artifact=?", (b"{}",))
    with pytest.raises(ValueError, match="trusted"):
        paper(db, key, pin)


@pytest.mark.parametrize("cause", ["total", "validation", "development_classes", "holdout_classes"])
def test_gap_and_class_floors_fail_closed_and_audit_sealed_tail(tmp_path, db, cause):
    from research.eligibility import HORIZON, WARMUP
    from research.validation import partitions

    key = "EURUSD-M5"
    rows = synthetic(8000)
    splits = partitions(len(rows)-WARMUP-HORIZON)
    start = WARMUP + splits[-1][-1].start
    if cause in ("total", "validation"):
        for i, row in enumerate(rows):
            if cause == "total":
                row[0] -= ((len(rows)-i)//60)*300
            else:
                # Only the first validation fold loses a majority of its decisions.
                span = splits[0][-1]
                remaining = max(0, span.stop-max(span.start, i-WARMUP))
                row[0] -= (remaining//40)*300
    else:
        for row in rows[start if cause == "holdout_classes" else 0:]:
            row[1:5] = [1.2]*4
    assert ingest(db, export(tmp_path, rows))[key]["status"] == "accepted"
    result = train(db, key)
    assert result["status"] == "ABSTAIN" and result["artifact_sha256"] is None
    assert result["holdout_consumed"] == (cause == "holdout_classes")
    holdout = result["eligibility"]["folds"][-1]["holdout"]
    if cause == "total":
        assert result["usable"] < 6000 and "insufficient eligible history" in result["reasons"][0]
    elif cause == "validation":
        assert result["usable"] > 6000 and "fold 1 validation insufficient" in result["reasons"][0]
    else:
        assert "class coverage" in result["reasons"][0]
    if cause == "holdout_classes":
        assert holdout["classes"] == [0, holdout["eligible"], 0]
        saved = db.execute("SELECT report,artifact FROM trials").fetchone()
        assert json.loads(saved["report"])["reasons"] == result["reasons"] and saved["artifact"] is None
        with pytest.raises(ValueError, match="consumed"):
            train(db, key)
    else:
        assert "classes" not in holdout and "fully_reported" not in holdout
        assert db.execute("SELECT count(*) FROM trials").fetchone()[0] == 0


def test_duplicate_keys_omissions_and_retention(tmp_path, db, monkeypatch):
    rows = synthetic(12)
    path = export(tmp_path, rows, age=50)
    file = path / "EURUSD-M5-0.json"
    file.write_text('{"version":1,' + file.read_text()[1:])
    assert ingest(db, path)["EURUSD-M5"]["status"] == "rejected"
    monkeypatch.setattr("research.store.CAP", 10)
    assert "retention" in ingest(db, export(tmp_path, rows, age=40))["EURUSD-M5"]["detail"]
    assert coverage(db)["EURUSD-M5"]["count"] == 0
    assert ingest(db, export(tmp_path, rows[-10:], age=30))["EURUSD-M5"]["status"] == "accepted"
    del rows[5]
    assert "omits" in ingest(db, export(tmp_path, rows[-9:]))["EURUSD-M5"]["detail"]


def test_25_series_run_and_no_cross_series_state(tmp_path, db, monkeypatch):
    now = int(time.time())
    monkeypatch.setattr(time, "time", lambda: now)
    for key, (symbol, frame) in SERIES.items():
        rows = synthetic(7, frame)
        if symbol == "XAUUSD":
            for row in rows:
                row[1:5] = [2100., 2101., 2099., 2100.5]
        path = export(tmp_path, rows, key)
        if symbol == "XAUUSD":
            for file in path.glob(f"{key}-*.json"):
                file.write_text(json.dumps(dict(json.loads(file.read_text()), digits=2)))
    results = ingest(db, path)
    assert len(results) == 25 and all(item["status"] == "accepted" for item in results.values())
    for key, info in coverage(db).items():
        assert info["count"] == 7
        assert info["last_export"]["symbol"] == SERIES[key][0]
        assert info["last_export"]["frame"] == SERIES[key][1]
        assert info["last_export"]["basis"] == "BROKER_NATIVE"

def test_sqlite_disallows_in_place_history_mutation(tmp_path, db):
    ingest(db, export(tmp_path, synthetic()))
    for statement in ("UPDATE bars SET close=1", "DELETE FROM bars", "UPDATE imports SET sha='other'"):
        with pytest.raises(sqlite3.IntegrityError):
            db.execute(statement)
