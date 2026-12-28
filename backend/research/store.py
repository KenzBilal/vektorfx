"""Strict, append-only ingestion of VektorFX_Research runs into a private WAL."""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
import sqlite3
import stat
import time
from pathlib import Path

from app.config import PAIRS, TIMEFRAME_SECONDS

CHUNK = 2000
CAP = 500_000  # per series. Stop, never evict evidence automatically.
MAX_BYTES = 512 * 1024
PROVENANCE = dict(version=1, broker="MetaQuotes-Demo", source="MT5_COPYRATES_BID", basis="BROKER_NATIVE")
FIELDS = ("ts", "open", "high", "low", "close", "ticks", "volume", "spread")
SERIES = {f"{s}-{f}": (s, f) for s in PAIRS for f in TIMEFRAME_SECONDS}

SCHEMA = """
BEGIN IMMEDIATE;
PRAGMA application_id=1447446577;
PRAGMA user_version=1;
CREATE TABLE imports (
    series TEXT, run TEXT, digits INTEGER, manifest TEXT, sha TEXT, captured INTEGER,
    anchor INTEGER, added INTEGER, PRIMARY KEY(series,run)
);
CREATE TABLE bars (
    series TEXT, ts INTEGER, open INTEGER, high INTEGER, low INTEGER, close INTEGER,
    ticks INTEGER, volume INTEGER, spread INTEGER, run TEXT,
    PRIMARY KEY(series,ts), FOREIGN KEY(series,run) REFERENCES imports(series,run)
) WITHOUT ROWID;
CREATE TRIGGER bars_immutable BEFORE UPDATE ON bars BEGIN
    SELECT RAISE(ABORT,'immutable history');
END;
CREATE TRIGGER bars_retained BEFORE DELETE ON bars BEGIN
    SELECT RAISE(ABORT,'immutable history');
END;
CREATE TRIGGER seal_import BEFORE UPDATE ON imports WHEN old.sha <> '' BEGIN
    SELECT RAISE(ABORT,'sealed import');
END;
CREATE TABLE audit (
    id INTEGER PRIMARY KEY, at INTEGER, series TEXT, run TEXT, status TEXT, detail TEXT
);
CREATE TABLE trials (
    series TEXT, through INTEGER, dataset TEXT, report TEXT, artifact BLOB, sha TEXT,
    PRIMARY KEY(series,through)
);
COMMIT;
"""


def require(condition, message):
    if not condition:
        raise ValueError(message)


def encode(value):
    return json.dumps(value, allow_nan=False, sort_keys=True, separators=(",", ":")).encode("ascii")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def external(path: Path):
    path = path.absolute()
    require(path == path.resolve(strict=True) and not path.is_relative_to(Path(__file__).resolve().parents[2]),
            "use an external, non-symlink directory")
    info = path.stat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o022,
            "expected an owned directory without other writers")
    return path


def connect(home: Path):
    home = external(home)
    require(home.name == "vfx-research" and not home.stat().st_mode & 0o077, "expected private vfx-research (0700)")
    path = home / "history.sqlite3"
    for item in home.iterdir():
        info = item.lstat()
        require(item.name in {path.name, path.name + "-wal", path.name + "-shm"}
                and stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == os.getuid(),
                "unexpected file in research home")
    new = not path.exists()
    db = sqlite3.connect(path, timeout=10)
    db.row_factory = sqlite3.Row
    if not new:
        require(db.execute("PRAGMA application_id").fetchone()[0] == 1447446577
                and db.execute("PRAGMA user_version").fetchone()[0] == 1, "unknown database")
    require(db.execute("PRAGMA journal_mode=WAL").fetchone()[0] == "wal", "WAL unavailable")
    db.execute("PRAGMA foreign_keys=ON")
    db.execute("PRAGMA synchronous=FULL")
    if new:
        db.executescript(SCHEMA)
    return db


def unique_fields(items):
    obj = dict(items)
    require(len(obj) == len(items), "duplicate JSON fields")
    return obj


def read_json(directory, name):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == os.getuid()
                and not info.st_mode & 0o022 and 0 < info.st_size <= MAX_BYTES, "unsafe export file")
        raw = stream.read(MAX_BYTES + 1)
        require(len(raw) == info.st_size, "changed file length")
    try:
        obj = json.loads(raw.decode("ascii"), object_pairs_hook=unique_fields)
    except (ValueError, RecursionError):
        raise ValueError("invalid JSON") from None
    require(type(obj) is dict, "expected an object")
    return obj, sha(raw)


def integer(value, low=0, high=2**63-1):
    require(type(value) is int and low <= value <= high, "invalid integer or range")
    return value


def bar_values(row, digits, step, newer):
    require(type(row) is list and len(row) == 8, "invalid row schema")
    ts = integer(row[0], 631152000, newer - step)
    require(ts % step == 0, "off-grid broker timestamp")
    prices = []
    for value in row[1:5]:
        require(type(value) in (int, float) and 0 < value < 10**7 and math.isfinite(value), "bad price")
        scaled = value * 10**digits
        require(abs(scaled-round(scaled)) < 1e-5 and round(scaled) > 0, "price precision mismatch")
        prices.append(round(scaled))
    o, h, low, c = prices
    require(low <= min(o, c) <= max(o, c) <= h, "invalid OHLC")
    return (ts, *prices, integer(row[5], 1), integer(row[6]), integer(row[7], 0, 1_000_000))


def import_series(db, directory, names, run, key):
    symbol, frame = SERIES[key]
    step = TIMEFRAME_SECONDS[frame]
    summary = f"{key}-done.json"
    require(summary in names, "missing completion record")
    meta, digest = read_json(directory, summary)
    fixed = dict(PROVENANCE, run=run, symbol=symbol, alias=symbol, frame=frame)
    require(set(meta) == fixed.keys() | {"digits", "anchor", "requested", "limit", "copied", "chunks",
                                          "server_now", "captured_utc"}
            and all(meta[k] == v for k, v in fixed.items()), "wrong manifest provenance or schema")
    integer(meta["version"], 1, 1)
    digits = integer(meta["digits"])
    require(digits in ((2, 3) if symbol == "XAUUSD" else (4, 5)), "invalid digits")
    captured = integer(meta["captured_utc"], int(run.split("-")[0]), int(time.time()) + 5)
    require(captured-int(run.split("-")[0]) <= 86400, "implausible capture duration")
    server = integer(meta["server_now"], 946684800, 4102444800)
    # Plausibility bound only. Never infer an offset or convert a bar to UTC.
    require(abs(server-captured) <= 15*3600, "implausible server clock at capture")
    anchor = integer(meta["anchor"], server-step+1, server)
    require(anchor % step == 0, "invalid native anchor")
    requested = integer(meta["requested"], 1, 300000)
    limit = integer(meta["limit"], 2)
    copied = integer(meta["copied"], 1, requested)
    require(copied == requested and copied < limit,
            f"incomplete export ({copied}/{requested}, terminal limit {limit})")
    chunks = integer(meta["chunks"], 1, 150)
    require(chunks == math.ceil(copied/CHUNK) and names == {summary} | {
        f"{key}-{i}.json" for i in range(chunks)}, "unexpected or missing chunks")
    header = dict(fixed, digits=digits, anchor=anchor)
    previous = db.execute("SELECT * FROM imports WHERE series=? ORDER BY captured DESC LIMIT 1", (key,)).fetchone()
    if previous:
        require(previous["digits"] == digits, "precision change")
        require(previous["run"] == run or (captured > previous["captured"] and anchor >= previous["anchor"]),
                "stale or reordered run")

    # Validate inside one transaction. Later malformed chunks roll back earlier inserts.
    reuse = previous and previous["run"] == run
    if not reuse:
        db.execute("INSERT INTO imports VALUES(?,?,?,?,?,?,?,0)",
                   (key, run, digits, encode(meta).decode(), "", captured, anchor))
    added = 0
    newer = anchor
    hashes = [digest]
    for i in range(chunks):
        block, digest = read_json(directory, f"{key}-{i}.json")
        rows = block.pop("bars", None)
        require(encode(block) == encode(dict(header, index=i, shift=1+i*CHUNK)), "wrong chunk provenance or order")
        require(type(rows) is list and len(rows) == min(CHUNK, copied-i*CHUNK), "short chunk")
        values = [bar_values(row, digits, step, newer) for row in rows]
        require(all(a[0] < b[0] for a, b in zip(values, values[1:])), "duplicate or unordered timestamp")
        newer = values[0][0]
        existing = {r["ts"]: tuple(r[k] for k in FIELDS) for r in db.execute(
            "SELECT * FROM bars WHERE series=? AND ts BETWEEN ? AND ?", (key, newer, values[-1][0]))}
        fresh = []
        for row in values:
            if row[0] in existing:
                require(row == existing[row[0]], f"conflicting revision at {row[0]}")
            else:
                fresh.append((key, *row, run))
        require(not reuse or not fresh, "changed replay")
        db.executemany("INSERT INTO bars VALUES(?,?,?,?,?,?,?,?,?,?)", fresh)
        added += len(fresh)
        hashes.append(digest)

    count = db.execute("SELECT count(*) FROM bars WHERE series=? AND ts>=? AND ts<?",
                       (key, newer, anchor)).fetchone()[0]
    require(count == copied, "conflicting revision omits existing bars")
    digest = sha(encode(hashes))
    if reuse:
        require(previous["sha"] == digest, "changed run hash")
    else:
        require(db.execute("SELECT count(*) FROM bars WHERE series=?", (key,)).fetchone()[0] <= CAP,
                "retention limit, archive before continuing")
        db.execute("UPDATE imports SET added=?,sha=? WHERE series=? AND run=?", (added, digest, key, run))
    return "replay" if reuse else "accepted", f"{added} inserted, {copied-added} identical, sha256 {digest}"


def ingest(db, path: Path):
    path = external(path)
    require(path.parent.name == "VektorFXResearch" and re.fullmatch(r"[1-9][0-9]{9}-[0-9]{1,20}", path.name),
            "expected a VektorFXResearch run directory")
    external(path.parent)
    directory = os.open(path, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        files = {key: set() for key in SERIES}
        for name in os.listdir(directory):
            match = re.fullmatch(r"([A-Z]{6}-[A-Z][0-9]+)-(?:done|[0-9]{1,3})\.json(?:\.part)?", name)
            require(match and match[1] in SERIES, "unexpected file in dedicated export")
            files[match[1]].add(name)
        result = {}
        for key, names in files.items():
            with db:
                db.execute("BEGIN IMMEDIATE")
                try:
                    status, detail = import_series(db, directory, names, path.name, key)
                except (ValueError, OSError) as exc:
                    db.rollback()
                    status = "rejected" if names else "missing"
                    detail = str(exc) if isinstance(exc, ValueError) else "cannot safely open chunk"
                db.execute("INSERT INTO audit(at,series,run,status,detail) VALUES(?,?,?,?,?)",
                           (int(time.time()), key, path.name, status, detail))
                result[key] = dict(status=status, detail=detail)
        return result
    finally:
        os.close(directory)


def gap_digest(pairs, step):
    gaps = [[int(a), int(b)] for a, b in pairs if b-a != step]
    return sha(encode(gaps)) if gaps else None


def coverage(db):
    report = {}
    for key, (_, frame) in SERIES.items():
        step = TIMEFRAME_SECONDS[frame]
        attempt = db.execute("SELECT * FROM audit WHERE series=? ORDER BY id DESC LIMIT 1", (key,)).fetchone()
        latest = db.execute("SELECT * FROM imports WHERE series=? ORDER BY captured DESC LIMIT 1", (key,)).fetchone()
        item = report[key] = dict(count=0, last_attempt=dict(attempt) if attempt else None)
        if not latest:
            continue
        stats = db.execute("SELECT count(*),min(ts),max(ts),sum(spread=0) FROM bars WHERE series=?", (key,)).fetchone()
        gaps = db.execute("""
            SELECT prev,ts,(ts-prev)/?-1 AS empty_slots FROM
            (SELECT ts,lag(ts) OVER (ORDER BY ts) AS prev FROM bars WHERE series=?)
            WHERE ts-prev>? ORDER BY ts
        """, (step, key, step))
        gaps = [dict(g) for g in gaps]
        item.update(count=stats[0], first=stats[1], last=stats[2], zero_spreads=stats[3],
                    gaps=gaps, gaps_sha256=gap_digest(((g["prev"], g["ts"]) for g in gaps), step),
                    last_export=json.loads(latest["manifest"]),
                    last_export_sha256=latest["sha"], trailing_slots=(latest["anchor"]-stats[2])//step-1,
                    age_seconds=int(time.time())-latest["captured"])
    return report
