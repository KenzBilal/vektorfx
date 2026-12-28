"""Local CLI only. No network, trading bridge, service or implicit data path."""
import argparse
import json
import os
import sqlite3
from contextlib import closing
from pathlib import Path

from .store import SERIES, connect, coverage, ingest, require


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(prog="python -m research")
    parser.add_argument("--home", required=True, type=Path)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("ingest").add_argument("run", type=Path)
    commands.add_parser("coverage")
    for name in ("train", "report", "paper"):
        cmd = commands.add_parser(name)
        cmd.add_argument("series", choices=SERIES)
        if name == "paper":
            cmd.add_argument("--sha256", required=True)
    args = parser.parse_args()
    try:
        with closing(connect(args.home)) as db:
            if args.command == "ingest":
                result = ingest(db, args.run)
                success = all(i["status"] in ("accepted", "replay") for i in result.values())
            elif args.command == "coverage":
                result, success = coverage(db), True
            elif args.command == "report":
                row = db.execute("SELECT report FROM trials WHERE series=? ORDER BY through DESC LIMIT 1",
                                 (args.series,)).fetchone()
                require(row and row["report"], "no completed evaluation")
                result, success = json.loads(row["report"]), True
            else:
                from .jobs import paper, train
                result = (train(db, args.series) if args.command == "train"
                          else paper(db, args.series, args.sha256))
                success = result["status"] == "PAPER_ONLY"
        print(json.dumps(result, indent=2, allow_nan=False))
        return 0 if success else 2
    except (ValueError, OSError, sqlite3.Error) as exc:
        print(json.dumps(dict(status="ABSTAIN", reason=str(exc) if isinstance(exc, ValueError)
                              else "unsafe or unavailable local storage")))
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
