"""Dedicated market data process. Never mount the private backend here."""

import argparse
import asyncio
import re
import secrets
import threading
import time
from contextlib import asynccontextmanager, suppress
from pathlib import Path

import pandas as pd
import uvicorn
from fastapi import FastAPI, Request, Response
from fastapi.responses import JSONResponse

from .config import STALE_QUOTE_SEC
from .market_data import MarketDataHub
from .predictor import MIN_BACKTEST_BARS, analyze_symbol, run_walk_forward_backtest
from .spool import PAIRS, PERIOD, SpoolReader

LOCAL = "http://127.0.0.1:5173"
VERCEL = r"https://[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app"
SERIES = rf"(?:{'|'.join(PAIRS)})/(?:{'|'.join(PERIOD)})"
ROUTES = re.compile(
    rf"/v1/(?:(?:market|analyze)/{SERIES}|backtest/{SERIES}/"
    r"(?:[1-4](?:\.[0-9]{1,2})?|5(?:\.00?)?)/(?:4[5-9]|[5-8][0-9]|90))"
)


def usable(snapshot, minimum):
    if not snapshot or snapshot["state"] != "connected":
        return False
    quote = snapshot["quotes"].get(snapshot["symbol"])
    history = snapshot["history"]
    now = time.time()
    return (
        snapshot["source"] == "MT5" and snapshot["transport"] == "FILE_COMMON"
        and 0 <= now - snapshot["as_of"] <= 6 and now - snapshot["exported_at"] <= 12
        and quote is not None and quote["state"] == "fresh" and quote["session"] == "open"
        and now - quote["utc_ms"] / 1000 <= min(STALE_QUOTE_SEC, 30)
        and history["state"] == "available" and now - history["exported_at"] <= 60
        and minimum <= len(history["bars"]) <= 260
        and now - history["bars"][-1]["time"] < 2 * PERIOD[snapshot["timeframe"]] + 30
    )


def create_app(root: Path, origin: str, token: str | None = None):
    remote = origin != LOCAL
    if (remote and not re.fullmatch(VERCEL, origin)) or not (token and re.fullmatch(r"[\w-]{43}", token, re.ASCII)):
        raise ValueError("Expected one exact HTTPS Vercel origin and a session token")
    expires = time.monotonic() + 8 * 3600
    workers = threading.BoundedSemaphore(2)

    @asynccontextmanager
    async def lifespan(app):
        hub = MarketDataHub()
        hub.data_mode = "MT5"
        reader = SpoolReader(root, hub)
        reader.refresh()
        app.state.reader = reader
        task = asyncio.create_task(reader.run())
        try:
            yield
        finally:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task

    app = FastAPI(openapi_url=None, redirect_slashes=False, lifespan=lifespan)

    @app.middleware("http")
    async def authorize(request: Request, call_next):
        headers = request.headers
        if headers.getlist("origin") != [origin]:
            return Response(status_code=403)
        cors = {"Access-Control-Allow-Origin": origin, "Vary": "Origin", "Cache-Control": "no-store"}
        if request.url.query or not ROUTES.fullmatch(request.url.path):
            return Response(status_code=404, headers=cors)
        if request.method == "OPTIONS":
            allowed = ["Authorization"]
            if remote:
                allowed.append("ngrok-skip-browser-warning")
            requested = {name.strip().lower() for line in headers.getlist("access-control-request-headers")
                         for name in line.split(",")}
            if (headers.getlist("access-control-request-method") != ["GET"]
                    or not requested.issubset(name.lower() for name in allowed)):
                return Response(status_code=403, headers=cors)
            cors.update({"Access-Control-Allow-Methods": "GET", "Access-Control-Allow-Headers": ", ".join(allowed)})
            if remote:
                cors["Access-Control-Max-Age"] = "600"
            return Response(status_code=204, headers=cors)
        if request.method != "GET":
            return Response(status_code=405, headers=cors)
        auth = headers.getlist("authorization")
        if (time.monotonic() >= expires or len(auth) != 1
                or not secrets.compare_digest(auth[0].encode(), f"Bearer {token}".encode())):
            return Response(status_code=401, headers=cors)
        result = await call_next(request)
        result.headers.update(cors)
        return result

    @app.get("/v1/market/{symbol}/{frame}")
    def market(symbol: str, frame: str):
        if symbol not in PAIRS or frame not in PERIOD:
            return Response(status_code=404)
        snapshot = app.state.reader.snapshots.get((symbol, frame))
        if not snapshot or not 0 <= time.time() - snapshot["as_of"] <= 6:
            return Response(status_code=503)
        return JSONResponse(snapshot)

    def project(symbol, frame, rr=None, confidence=None):
        if symbol not in PAIRS or frame not in PERIOD:
            return Response(status_code=404)
        key = symbol, frame
        snapshot = app.state.reader.snapshots.get(key)
        minimum = MIN_BACKTEST_BARS if rr is not None else 80
        if not usable(snapshot, minimum) or not workers.acquire(blocking=False):
            return Response(status_code=503)
        try:
            # Use exactly the validated export, never the hub's longer persisted tail.
            history = snapshot["history"]
            df = pd.DataFrame(history["bars"])
            if rr is None:
                result = analyze_symbol(symbol, frame, df, "MT5", include_bars=True)
            else:
                result = run_walk_forward_backtest(symbol, frame, df, "MT5",
                                                   rr_target=rr, min_confidence=confidence)
        finally:
            workers.release()

        # Fitting can outlast a refresh, session, disconnect or bar rollover.
        current = app.state.reader.snapshots.get(key)
        if time.monotonic() >= expires:
            return Response(status_code=401)
        if not usable(current, minimum) or current["history"]["revision"] != history["revision"]:
            return Response(status_code=503)
        quote = current["quotes"][symbol]
        bars, source, freshness = app.state.reader.hub.get_bars_strict(
            symbol, frame, limit=len(df), closed_only=True)
        if (source != "MT5" or bars is None or not bars.equals(df) or not freshness["is_live"]
                or freshness["broker_symbol"] != quote["alias"]):
            return Response(status_code=503)
        if rr is None:
            # Keep the broker's chart precision even when the model uses fewer digits.
            result["digits"] = quote["digits"]
            result["price"] = history["bars"][-1]["close"]
            for enriched, raw in zip(result["bars"], history["bars"], strict=True):
                enriched.update(raw)
        return JSONResponse(dict(result, freshness=freshness, transport="FILE_COMMON",
                                 revision=history["revision"], as_of=current["as_of"]))

    @app.get("/v1/analyze/{symbol}/{frame}")
    def analyze(symbol: str, frame: str):
        return project(symbol, frame)

    @app.get("/v1/backtest/{symbol}/{frame}/{rr}/{confidence}")
    def backtest(symbol: str, frame: str, rr: float, confidence: int):
        if not 1 <= rr <= 5 or not 45 <= confidence <= 90:
            return Response(status_code=404)
        return project(symbol, frame, rr, confidence)

    return app


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("spool", type=Path)
    parser.add_argument("--vercel-origin")
    args = parser.parse_args()
    origin = args.vercel_origin
    if origin == LOCAL:
        parser.error("Remote mode requires an exact Vercel origin")
    token = secrets.token_urlsafe(32)
    app = create_app(args.spool, LOCAL if origin is None else origin, token)
    with open("/dev/tty", "w") as tty:
        print("Read-only session token (8h maximum):", token, file=tty)
    uvicorn.run(app, host="127.0.0.1", port=8767,
                proxy_headers=False, access_log=False, ws="none")


if __name__ == "__main__":
    main()
