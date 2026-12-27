"""Read only fixed VektorFX FILE_COMMON snapshots. Independent of the private app."""

import asyncio
import json
import logging
import math
import os
import re
import secrets
import sqlite3
import stat
import time
from pathlib import Path

from .config import PAIRS, TIMEFRAME_SECONDS as PERIOD, STALE_QUOTE_SEC
from .market_data import MarketDataHub

MAX_BYTES = 65536
INVALID = (ValueError, TypeError, KeyError, OverflowError, OSError, RecursionError)


def require(condition):
    if not condition:
        raise ValueError("Invalid snapshot")


def unique(items):
    result = dict(items)
    require(len(result) == len(items))
    return result


def integer(value, low, high):
    require(type(value) is int and low <= value <= high)
    return value


def price(value):
    require(type(value) in (int, float) and math.isfinite(value) and 0 < value < 1e9)
    return value


def load(path, now):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        require(stat.S_ISREG(os.fstat(fd).st_mode))
        data = stream.read(MAX_BYTES + 1)
    require(len(data) <= MAX_BYTES)
    doc = json.loads(data.decode("ascii"), object_pairs_hook=unique)
    require(isinstance(doc, dict))
    integer(doc["version"], 1, 1)
    integer(doc["generation"], 0, 2**53 - 1)
    integer(doc["utc"], 1_000_000_001, now + 3)
    integer(doc["offset"], -720, 840)
    return doc


def quote(row, doc, now, state):
    require(isinstance(row, list))
    alias, digits, stamp, bid, ask, session = row
    require(re.fullmatch(r"[A-Za-z0-9._#+-]{1,32}", alias))
    integer(digits, 0, 8)
    require(price(ask) >= price(bid))
    require(session in ("open", "closed", "unknown"))
    utc_ms = integer(stamp, 1, 2**53 - 1) - doc["offset"] * 60000
    require(1_000_000_001_000 <= utc_ms <= (min(now, doc["utc"]) + 3) * 1000)
    age = max(0, now - utc_ms / 1000)
    if state == "connected":
        if session == "closed":
            state = "market closed"
        else:
            state = "fresh" if age <= min(STALE_QUOTE_SEC, 30) else "stale"
    return {
        "alias": alias, "digits": digits, "bid": bid, "ask": ask,
        "session": session, "state": state,
        "utc_ms": utc_ms, "age_seconds": round(age, 1),
    }


def history(path, symbol, frame, header, current, now):
    doc = load(path, now)
    require(doc["symbol"] == symbol and doc["frame"] == frame and doc["alias"] == current["alias"])
    require(doc["generation"] == header["generation"] and doc["offset"] == header["offset"])
    require(isinstance(doc["bars"], list) and 1 <= len(doc["bars"]) <= 260)
    bars = []
    previous = 1_000_000_000
    for row in doc["bars"]:
        require(isinstance(row, list))
        stamp, op, hi, lo, close, volume = row
        start = integer(stamp, 1, 2**53 - 1) - doc["offset"] * 60
        require((not bars or start - previous >= PERIOD[frame]) and previous < start and start + PERIOD[frame] <= min(now, doc["utc"]))
        require(price(lo) <= price(op) <= price(hi) and lo <= price(close) <= hi)
        integer(volume, 0, 2**53 - 1)
        bars.append(dict(time=stamp, open=op, high=hi, low=lo, close=close, volume=volume))
        previous = start
    # A recently rewritten file can still contain old history.
    behind = now - previous >= PERIOD[frame] * 2 + 30
    stale = now - doc["utc"] > 60 or behind
    return {"state": "stale" if stale else "available", "exported_at": doc["utc"], "bars": bars}


class SpoolReader:
    """One local writer. HTTP reads never trigger file I/O or replay ingestion."""

    def __init__(self, root: Path, hub: MarketDataHub):
        self.root = root
        self.hub = hub
        self.previous = {}
        self.snapshots = {}

    def refresh(self):
        now = time.time()
        base = {"source": "MT5", "transport": "FILE_COMMON", "as_of": int(now),
                "state": "waiting", "quotes": {}}
        histories = {}
        try:
            doc = load(self.root / "quotes.json", now)
            state = doc["state"]
            require(state in ("connected", "disconnected", "clock_error"))
            require(isinstance(doc["pairs"], dict) and doc["pairs"].keys() <= set(PAIRS))
            require(state == "connected" or not doc["pairs"])
            if now - doc["utc"] > 12:
                state = "stale"
            quotes = {s: quote(row, doc, now, state) for s, row in doc["pairs"].items()}
            require(len({q["alias"] for q in quotes.values()}) == len(quotes))
            base.update(state=state, exported_at=doc["utc"], offset_minutes=doc["offset"])
            if state == "connected":
                self.ingest(doc, quotes, histories, now)
                base["quotes"] = quotes
        except FileNotFoundError:
            pass
        except INVALID:
            histories.clear()
            base["state"] = "invalid"
        self.hub.set_spool_state(base["state"], base["quotes"], histories)
        self.snapshots = {(s, tf): dict(base, symbol=s, timeframe=tf,
                          history=histories.get((s, tf), {"state": "waiting", "bars": []}))
                          for s in PAIRS for tf in PERIOD}

    def ingest(self, doc, quotes, histories, now):
        offset = doc["offset"] * 60
        for sym, q in quotes.items():
            meta = dict(broker_symbol=q["alias"], digits=q["digits"], server_utc_offset_sec=offset)
            # The wire timestamp is broker milliseconds. The hub subtracts the offset once.
            self.hub.ingest_mt5_tick(dict(meta, symbol=sym, time=doc["pairs"][sym][2] // 1000,
                                          bid=q["bid"], ask=q["ask"], session=q["session"],
                                          exported_at=doc["utc"]))
            for tf in PERIOD:
                key = (sym, tf)
                try:
                    series = history(self.root / f"{sym}-{tf}.json", sym, tf, doc, q, now)
                    identity = (doc["generation"], meta, series["bars"])
                    previous, revision = self.previous.get(key, (None, None))
                    if previous != identity:
                        self.hub.ingest_mt5_bars(sym, tf, series["bars"], meta)
                        revision = secrets.token_hex(8)
                        self.previous[key] = identity, revision
                    # Only publish this generation's validated closed bars.
                    bars, source, _ = self.hub.get_bars_strict(sym, tf, limit=len(series["bars"]), closed_only=True)
                    require(source == "MT5" and bars is not None)
                    require(bars.time.tolist() == [b["time"] - offset for b in series["bars"]])
                    histories[key] = dict(series, bars=bars.to_dict("records"), revision=revision)
                except FileNotFoundError:
                    continue
                except INVALID:
                    histories[key] = {"state": "invalid", "bars": []}

    async def run(self):
        while True:
            await asyncio.sleep(2)
            try:
                await asyncio.to_thread(self.refresh)
            except sqlite3.Error:
                logging.exception("MT5 storage unavailable")
                self.hub.set_spool_state("invalid", {})
                self.snapshots = {}
