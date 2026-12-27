"""FastAPI server & WebSocket hub for VektorFX (signals-only, hardened read/admin/bridge auth)."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from contextlib import asynccontextmanager, suppress
from enum import Enum
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

import httpx
from fastapi import Depends, FastAPI, File, HTTPException, Query, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from . import config
from .analysis import compute_usd_strength_and_correlation
from .config import MT5_BRIDGE_DIR, PAIRS, PAIR_SPECS, TIMEFRAMES
from .database import (
    create_alert,
    delete_alert,
    delete_signal,
    get_settings,
    init_db,
    list_alerts,
    list_signals,
    save_signal,
    trigger_alert,
    update_settings,
    update_signal_status,
)
from .market_data import MarketDataHub
from .predictor import analyze_symbol, run_walk_forward_backtest
from .risk import calculate_position_size
from .security import (
    RateLimiter,
    get_allowed_origins,
    get_bridge_key,
    get_workspace_id,
    require_admin_auth,
    require_bridge_auth,
    require_read_auth,
    read_role_conflict,
    validate_webhook_url,
)

logging.basicConfig(level=os.environ.get("VEKTORFX_LOG_LEVEL", "INFO"))
logger = logging.getLogger("vektorfx.api")

hub = MarketDataHub()
ws_clients: Set[WebSocket] = set()
_bg_task: Optional[asyncio.Task] = None

api_limiter = RateLimiter(max_requests=int(os.environ.get("VEKTORFX_MAX_REQ_PER_MIN", "180")), window_seconds=60.0)
ingest_limiter = RateLimiter(max_requests=int(os.environ.get("VEKTORFX_INGEST_MAX_PER_MIN", "120")), window_seconds=60.0)


class SignalStatus(str, Enum):
    OPEN = "OPEN"
    HIT_TP = "HIT_TP"
    HIT_SL = "HIT_SL"
    CLOSED = "CLOSED"
    CANCELLED = "CANCELLED"


def _validate_symbol(symbol: str) -> str:
    sym = symbol.upper().strip()
    if sym not in PAIR_SPECS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported pair '{sym}'. Allowed: {', '.join(PAIRS)}.",
        )
    return sym


def _validate_tf(timeframe: str) -> str:
    tf = timeframe.upper().strip()
    if tf not in TIMEFRAMES:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported timeframe '{tf}'. Allowed: {', '.join(TIMEFRAMES)}.",
        )
    return tf


def _mask_settings(s: Dict[str, Any]) -> Dict[str, Any]:
    out = dict(s)
    wh = str(out.pop("webhook_url", "") or "").strip()
    out.pop("bridge_key", None)
    out["webhook_url_configured"] = bool(wh)
    out["bridge_key_configured"] = bool(get_bridge_key())
    out["data_mode"] = hub.data_mode
    out["active_source"] = hub.get_active_source_label()
    return out


async def _send_webhook(message: str, workspace_id: str) -> None:
    cfg = get_settings(workspace_id)
    url = str(cfg.get("webhook_url", "")).strip()
    if not cfg.get("webhook_enabled") or not url:
        return
    try:
        safe_url = validate_webhook_url(url)
        async with httpx.AsyncClient(timeout=5.0, follow_redirects=False) as client:
            if "discord" in safe_url.lower():
                await client.post(safe_url, json={"content": message})
            else:
                await client.post(safe_url, json={"text": message, "content": message})
    except Exception as exc:
        logger.warning("Webhook delivery failed (workspace=%s): %s", workspace_id, exc)


async def _check_alerts(quotes: List[Dict[str, Any]]) -> None:
    qmap = {q["symbol"]: q for q in quotes if q.get("mid") is not None}
    workspace = os.environ.get("VEKTORFX_WORKSPACE_ID", "default")
    for alert in list_alerts(active_only=True, workspace_id=workspace):
        sym = alert["symbol"]
        q = qmap.get(sym)
        if not q or alert["target_value"] is None or q.get("is_stale") or q.get("market_closed"):
            continue
        price = float(q["mid"])
        target = float(alert["target_value"])
        cond = alert["condition"]
        hit = (cond == "PRICE_ABOVE" and price >= target) or (cond == "PRICE_BELOW" and price <= target)
        if hit:
            trigger_alert(alert["id"])
            digits = q.get("digits", PAIR_SPECS[sym].digits)
            msg = (
                f"VektorFX Alert ({q['source']}): {sym} hit {price:.{digits}f} "
                f"({'≥' if cond == 'PRICE_ABOVE' else '≤'} {target:.{digits}f})"
            )
            asyncio.create_task(_send_webhook(msg, workspace))


async def _broadcast(payload: Dict[str, Any]) -> None:
    if not ws_clients:
        return
    msg = json.dumps(payload)
    dead: List[WebSocket] = []
    for ws in list(ws_clients):
        try:
            await ws.send_text(msg)
        except Exception:
            dead.append(ws)
    for ws in dead:
        ws_clients.discard(ws)


async def _ticker_loop() -> None:
    tick_idx = 0
    while True:
        try:
            tick_idx += 1
            if hub.data_mode == "DEMO":
                hub.advance_demo_tick()
            quotes = hub.get_quotes()
            await _check_alerts(quotes)
            payload: Dict[str, Any] = {
                "type": "tick",
                "timestamp": int(time.time()),
                "source": hub.get_active_source_label(),
                "quotes": quotes,
            }
            if tick_idx % 2 == 0:
                latest_bars: Dict[str, Dict[str, Any]] = {}
                for sym in PAIRS:
                    df, _src, _fr = await asyncio.to_thread(hub.get_bars_strict, sym, "M5", 2)
                    if df is not None and not df.empty:
                        row = df.iloc[-1]
                        digits = _fr["digits"]
                        latest_bars[sym] = {
                            "time": int(row["time"]),
                            "open": round(float(row["open"]), digits),
                            "high": round(float(row["high"]), digits),
                            "low": round(float(row["low"]), digits),
                            "close": round(float(row["close"]), digits),
                            "volume": int(row["volume"]),
                        }
                payload["latest_m5"] = latest_bars
            await _broadcast(payload)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.exception("Ticker loop iteration error: %s", exc)
        await asyncio.sleep(1.5)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global _bg_task
    init_db()
    saved = get_settings("default")
    mode = str(saved.get("data_mode", "DEMO")).upper()
    if mode in ("DEMO", "MARKET", "MT5"):
        hub.data_mode = mode
    spool_task = None
    if root := os.environ.get("VEKTORFX_SPOOL_DIR"):
        from .spool import SpoolReader
        hub.data_mode = "MT5"
        reader = SpoolReader(Path(root), hub)
        reader.refresh()
        spool_task = asyncio.create_task(reader.run())
    _bg_task = asyncio.create_task(_ticker_loop())
    try:
        yield
    finally:
        for task in (_bg_task, spool_task):
            if task:
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task


app = FastAPI(title="VektorFX API", version="2.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=get_allowed_origins(),
    allow_credentials=False,
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-API-Key", "X-Admin-Token", "X-Read-Token", "X-Workspace-Id"],
)


@app.middleware("http")
async def rate_limit_middleware(request: Request, call_next):
    client_ip = request.client.host if request.client else "unknown"
    path = request.url.path
    if path.startswith("/api/mt5/") and request.method == "POST":
        if not ingest_limiter.check(f"ingest:{client_ip}"):
            from fastapi.responses import JSONResponse
            return JSONResponse(status_code=429, content={"detail": "Ingest rate limit exceeded."})
    elif path.startswith("/api/") and path != "/api/health":
        if not api_limiter.check(f"api:{client_ip}"):
            from fastapi.responses import JSONResponse
            return JSONResponse(status_code=429, content={"detail": "API rate limit exceeded."})
    return await call_next(request)


# ------------------------------------------------------------------
# Pydantic models
# ------------------------------------------------------------------
class MT5Input(BaseModel, extra="forbid", allow_inf_nan=False, strict=True):
    pass


class MT5TickIn(MT5Input):
    symbol: str
    digits: Optional[int] = Field(default=None, ge=0, le=8)
    bid: float = Field(gt=0)
    ask: float = Field(gt=0)
    time: Optional[int] = None
    volume: Optional[int] = Field(default=1, ge=0)
    broker: Optional[str] = None
    account: Optional[str] = None
    client: Optional[str] = None
    broker_symbol: Optional[str] = Field(default=None, min_length=1, max_length=40)
    server_utc_offset_sec: Optional[int] = Field(default=None, ge=-50400, le=50400)


class MT5BarIn(MT5Input):
    time: int = Field(gt=1_000_000_000)
    open: float = Field(gt=0)
    high: float = Field(gt=0)
    low: float = Field(gt=0)
    close: float = Field(gt=0)
    volume: Optional[float] = Field(default=0, ge=0)
    tick_volume: Optional[float] = Field(default=None, ge=0)


class MT5BarsPayload(MT5Input):
    symbol: str
    timeframe: str
    bars: List[MT5BarIn] = Field(min_length=1, max_length=config.MAX_INGEST_BARS_PER_SET)
    broker: Optional[str] = None
    account: Optional[str] = None
    client: Optional[str] = None
    broker_symbol: Optional[str] = Field(default=None, min_length=1, max_length=40)
    server_utc_offset_sec: Optional[int] = Field(default=None, ge=-50400, le=50400)


class MT5BatchIngest(MT5Input):
    broker: Optional[str] = None
    account: Optional[str] = None
    client: Optional[str] = None
    server_utc_offset_sec: Optional[int] = Field(default=None, ge=-50400, le=50400)
    ticks: Optional[List[MT5TickIn]] = Field(default=None, max_length=config.MAX_INGEST_TICKS)
    bars_sets: Optional[List[MT5BarsPayload]] = Field(default=None, max_length=25, alias="bars")
    model_config = {"populate_by_name": True}


class SignalCreate(BaseModel):
    symbol: str
    timeframe: str
    bias: str = Field(min_length=1, max_length=32)
    confidence: float = Field(ge=0, le=100)
    entry: float = Field(gt=0)
    sl: float = Field(gt=0)
    tp1: float = Field(gt=0)
    tp2: float = Field(gt=0)
    tp3: float = Field(gt=0)
    rr: float = Field(gt=0)
    thesis: List[str] | str = Field(default_factory=list)
    source: str = Field(default="DEMO", max_length=16)


class SignalStatusUpdate(BaseModel):
    status: SignalStatus
    pnl_r: Optional[float] = None


class AlertCreate(BaseModel):
    symbol: str
    condition: str
    target_value: float = Field(gt=0)
    message: Optional[str] = Field(default="", max_length=240)


class SettingsUpdate(BaseModel):
    data_mode: Optional[str] = None
    webhook_url: Optional[str] = None
    webhook_enabled: Optional[bool] = None
    account_balance: Optional[float] = Field(default=None, gt=0, le=100_000_000)
    risk_pct: Optional[float] = Field(default=None, gt=0, le=20)
    account_currency: Optional[str] = Field(default=None, min_length=3, max_length=3)


class RiskCalcRequest(BaseModel):
    symbol: str
    balance: float = Field(gt=0)
    risk_pct: float = Field(gt=0, le=20)
    stop_pips: float = Field(gt=0)
    account_currency: str = Field(default="USD", min_length=3, max_length=3)
    conversion_rate_quote_to_account: Optional[float] = Field(default=None, gt=0)
    spread_pips: Optional[float] = Field(default=None, ge=0)
    slippage_pips: Optional[float] = Field(default=None, ge=0)
    commission_per_lot_rt: Optional[float] = Field(default=None, ge=0)


# ------------------------------------------------------------------
# Public Health Check (no secrets, no private user data)
# ------------------------------------------------------------------
@app.get("/api/health")
def health() -> Dict[str, Any]:
    st = hub.get_mt5_status()
    return {
        "status": "ok",
        "version": "2.0.0",
        "pairs": PAIRS,
        "timeframes": TIMEFRAMES,
        "data_mode": hub.data_mode,
        "active_source": hub.get_active_source_label(),
        "mt5_connected": st["connected"],
        "market_closed": st["market_closed"],
        "timestamp": int(time.time()),
    }


# ------------------------------------------------------------------
# Authenticated Read-Only Market Data Endpoints
# ------------------------------------------------------------------
@app.get("/api/pairs", dependencies=[Depends(require_read_auth)])
def get_pairs() -> Dict[str, Any]:
    quotes = {q["symbol"]: q for q in hub.get_quotes()}
    items = []
    for sym in PAIRS:
        spec = PAIR_SPECS[sym]
        items.append(
            {
                "symbol": sym,
                "display_name": spec.display_name,
                "category": spec.category,
                "digits": spec.digits,
                "pip_size": spec.pip_size,
                "tick_size": spec.tick_size,
                "contract_size": spec.contract_size,
                "volume_min": spec.volume_min,
                "volume_max": spec.volume_max,
                "volume_step": spec.volume_step,
                "accent": spec.accent,
                "description": spec.description,
                "yahoo_proxy_note": spec.yahoo_proxy_note if hub.data_mode == "MARKET" else None,
                "quote": quotes[sym],
            }
        )
    return {"pairs": items, "timeframes": TIMEFRAMES, "source": hub.get_active_source_label()}


@app.get("/api/overview", dependencies=[Depends(require_read_auth)])
def get_overview(timeframe: str = Query("H1")) -> Dict[str, Any]:
    tf = _validate_tf(timeframe)
    quotes = {q["symbol"]: q for q in hub.get_quotes()}
    bars_map = {}
    cards = []

    for sym in PAIRS:
        spec = PAIR_SPECS[sym]
        df, src, freshness = hub.get_bars_strict(sym, tf, limit=260, closed_only=(src_is_live(hub.data_mode)))
        if df is None or df.empty:
            cards.append(
                {
                    "symbol": sym,
                    "display_name": spec.display_name,
                    "category": spec.category,
                    "accent": spec.accent,
                    "digits": spec.digits,
                    "source": src,
                    "unavailable": True,
                    "error": freshness.get("error"),
                    "freshness": freshness,
                    "quote": quotes[sym],
                    "sparkline": [],
                    "bias": "NEUTRAL",
                    "side": None,
                    "confidence": 0.0,
                    "probabilities": None,
                    "atr_pips": 0.0,
                    "rsi": 50.0,
                    "structure_trend": "NEUTRAL",
                    "nearest_support": None,
                    "nearest_resistance": None,
                    "trade_plan": None,
                }
            )
            continue

        bars_map[sym] = df
        analysis = analyze_symbol(sym, tf, df, src, include_bars=False, freshness=freshness, digits=freshness["digits"])
        spark = [round(float(x), analysis["digits"]) for x in df["close"].tail(28).tolist()]
        cards.append(
            {
                "symbol": sym,
                "display_name": spec.display_name,
                "category": spec.category,
                "accent": spec.accent,
                "digits": analysis["digits"],
                "source": src,
                "unavailable": False,
                "freshness": freshness,
                "quote": quotes[sym],
                "sparkline": spark,
                "bias": analysis["prediction"]["bias"],
                "side": analysis["prediction"]["side"],
                "confidence": analysis["prediction"]["confidence"],
                "probabilities": analysis["prediction"]["probabilities"],
                "atr_pips": analysis["indicators"]["atr_pips"],
                "rsi": analysis["indicators"]["rsi"],
                "structure_trend": analysis["smc"]["structure_trend"],
                "nearest_support": analysis["smc"]["nearest_support"],
                "nearest_resistance": analysis["smc"]["nearest_resistance"],
                "trade_plan": analysis["trade_plan"],
            }
        )

    strength_corr = compute_usd_strength_and_correlation(bars_map)
    return {
        "timeframe": tf,
        "source": hub.get_active_source_label(),
        "is_synthetic": hub.data_mode == "DEMO",
        "updated_at": int(time.time()),
        "cards": cards,
        "usd_strength": strength_corr,
    }


def src_is_live(mode: str) -> bool:
    return mode in ("MT5", "MARKET")


@app.get("/api/analyze/{symbol}", dependencies=[Depends(require_read_auth)])
def analyze_pair(
    request: Request,
    symbol: str,
    timeframe: str = Query("H1"),
    limit: int = Query(300, ge=80, le=1000),
    use_csv: bool = Query(False),
) -> Dict[str, Any]:
    if use_csv:
        require_admin_auth(request)
    sym = _validate_symbol(symbol)
    tf = _validate_tf(timeframe)
    df, src, freshness = hub.get_bars_strict(
        sym, tf, limit=limit, use_csv=use_csv, closed_only=(not use_csv and src_is_live(hub.data_mode))
    )
    if df is None or df.empty:
        raise HTTPException(
            status_code=503,
            detail=freshness.get("error") or f"No {src} data available for {sym} {tf}.",
        )
    res = analyze_symbol(sym, tf, df, src, include_bars=True, freshness=freshness, digits=freshness["digits"])
    res["quote"] = hub.get_quote(sym) if not use_csv else None
    return res


@app.get("/api/mtf/{symbol}", dependencies=[Depends(require_read_auth)])
def multi_timeframe_matrix(symbol: str) -> Dict[str, Any]:
    sym = _validate_symbol(symbol)
    rows = []
    bull_count = 0
    bear_count = 0
    for tf in TIMEFRAMES:
        df, src, freshness = hub.get_bars_strict(sym, tf, limit=260, closed_only=src_is_live(hub.data_mode))
        if df is None or df.empty:
            rows.append(
                {
                    "timeframe": tf,
                    "source": src,
                    "unavailable": True,
                    "error": freshness.get("error"),
                    "bias": "NEUTRAL",
                    "confidence": 0.0,
                    "composite_score": 0.0,
                    "rsi": 50.0,
                    "adx": 0.0,
                    "structure": "NEUTRAL",
                    "p_up": None,
                    "p_down": None,
                }
            )
            continue
        res = analyze_symbol(sym, tf, df, src, include_bars=False, freshness=freshness, digits=freshness["digits"])
        bias = res["prediction"]["bias"]
        if "BUY" in bias:
            bull_count += 1
        elif "SELL" in bias:
            bear_count += 1
        probs = res["prediction"]["probabilities"]
        rows.append(
            {
                "timeframe": tf,
                "source": src,
                "unavailable": False,
                "bias": bias,
                "confidence": res["prediction"]["confidence"],
                "composite_score": res["prediction"]["composite_score"],
                "rsi": res["indicators"]["rsi"],
                "adx": res["indicators"]["adx"],
                "structure": res["smc"]["structure_trend"],
                "p_up": probs["up"] if probs else None,
                "p_down": probs["down"] if probs else None,
            }
        )
    alignment = (
        "STRONG BULLISH" if bull_count >= 4
        else "STRONG BEARISH" if bear_count >= 4
        else "LEANING BULLISH" if bull_count > bear_count
        else "LEANING BEARISH" if bear_count > bull_count
        else "MIXED"
    )
    return {"symbol": sym, "alignment": alignment, "bull_count": bull_count, "bear_count": bear_count, "rows": rows}


@app.get("/api/backtest/{symbol}", dependencies=[Depends(require_read_auth)])
def backtest_pair(
    request: Request,
    symbol: str,
    timeframe: str = Query("H1"),
    rr_target: float = Query(2.0, ge=1.0, le=5.0),
    min_confidence: float = Query(55.0, ge=45.0, le=90.0),
    slippage_pips: Optional[float] = Query(None, ge=0.0, le=10.0),
    commission_per_lot_rt: Optional[float] = Query(None, ge=0.0, le=50.0),
    use_csv: bool = Query(False),
) -> Dict[str, Any]:
    if use_csv:
        require_admin_auth(request)
    sym = _validate_symbol(symbol)
    tf = _validate_tf(timeframe)
    df, src, freshness = hub.get_bars_strict(sym, tf, limit=1500, use_csv=use_csv, closed_only=not use_csv)
    if df is None or df.empty:
        return {
            "symbol": sym,
            "timeframe": tf,
            "source": src,
            "is_synthetic": False,
            "error": freshness.get("error") or f"No {src} history loaded for {sym} {tf}.",
            "metrics": {},
            "equity_curve": [],
            "trades": [],
            "feature_importance": [],
            "folds": [],
            "limitations": ["Never substitutes synthetic DEMO data when CSV/MT5/MARKET history is missing."],
        }
    return run_walk_forward_backtest(
        sym,
        tf,
        df,
        src,
        rr_target=rr_target,
        min_confidence=min_confidence,
        slippage_pips=slippage_pips,
        commission_per_lot_rt=commission_per_lot_rt,
        digits=freshness["digits"],
    )


@app.post("/api/risk/calculate", dependencies=[Depends(require_read_auth)])
def api_risk_calculate(payload: RiskCalcRequest) -> Dict[str, Any]:
    sym = _validate_symbol(payload.symbol)
    try:
        res = calculate_position_size(
            symbol=sym,
            balance=payload.balance,
            risk_pct=payload.risk_pct,
            stop_pips=payload.stop_pips,
            account_currency=payload.account_currency,
            conversion_rate_quote_to_account=payload.conversion_rate_quote_to_account,
            spread_pips=payload.spread_pips,
            slippage_pips=payload.slippage_pips,
            commission_per_lot_rt=payload.commission_per_lot_rt,
        )
        return res.to_dict()
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


# ------------------------------------------------------------------
# CSV Import (Admin-protected, size-limited, strict validation)
# ------------------------------------------------------------------
@app.post("/api/csv/upload", dependencies=[Depends(require_admin_auth)])
async def upload_csv(
    symbol: str = Query(...),
    timeframe: str = Query("H1"),
    file: UploadFile = File(...),
) -> Dict[str, Any]:
    sym = _validate_symbol(symbol)
    tf = _validate_tf(timeframe)
    raw = await file.read(config.MAX_CSV_BYTES + 1)
    if len(raw) > config.MAX_CSV_BYTES:
        raise HTTPException(status_code=413, detail=f"CSV exceeds {config.MAX_CSV_BYTES // (1024*1024)} MB limit.")
    try:
        info = hub.ingest_csv(sym, tf, raw)
        return {"ok": True, **info}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.delete("/api/csv", dependencies=[Depends(require_admin_auth)])
def clear_csv(symbol: Optional[str] = Query(None)) -> Dict[str, Any]:
    hub.clear_csv(_validate_symbol(symbol) if symbol else None)
    return {"ok": True}


# ------------------------------------------------------------------
# MT5 Live Bridge Endpoints (Read-only ingest; NEVER executes orders)
# ------------------------------------------------------------------
@app.get("/api/mt5/status", dependencies=[Depends(require_read_auth)])
def mt5_status() -> Dict[str, Any]:
    return hub.get_mt5_status()


@app.post("/api/mt5/tick", dependencies=[Depends(require_bridge_auth)])
async def mt5_tick(payload: MT5TickIn) -> Dict[str, Any]:
    try:
        q = hub.ingest_mt5_tick(payload.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    if q is None:
        raise HTTPException(status_code=400, detail=f"Pair not tracked. Allowed: {', '.join(PAIRS)}")
    return {"ok": True, "quote": q}


@app.post("/api/mt5/bars", dependencies=[Depends(require_bridge_auth)])
async def mt5_bars(payload: MT5BarsPayload) -> Dict[str, Any]:
    meta = {
        "broker": payload.broker,
        "account": payload.account,
        "client": payload.client,
        "broker_symbol": payload.broker_symbol,
        "server_utc_offset_sec": payload.server_utc_offset_sec,
    }
    try:
        res = hub.ingest_mt5_bars(payload.symbol, payload.timeframe, [b.model_dump() for b in payload.bars], meta=meta)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"ok": True, **res, "symbol": payload.symbol.upper(), "timeframe": payload.timeframe.upper()}


@app.post("/api/mt5/ingest", dependencies=[Depends(require_bridge_auth)])
async def mt5_batch_ingest(payload: MT5BatchIngest | MT5TickIn | MT5BarsPayload) -> Dict[str, Any]:
    if isinstance(payload, MT5TickIn):
        payload = MT5BatchIngest(ticks=[payload])
    elif isinstance(payload, MT5BarsPayload):
        payload = MT5BatchIngest(bars_sets=[payload])
    if not payload.ticks and not payload.bars_sets:
        raise HTTPException(status_code=400, detail="Missing MT5 ticks or bar sets.")
    meta = {
        "broker": payload.broker,
        "account": payload.account,
        "client": payload.client,
        "server_utc_offset_sec": payload.server_utc_offset_sec,
    }
    ticks_ok = 0
    bars_ok = 0
    errors: List[str] = []
    if payload.ticks:
        for t in payload.ticks:
            d = t.model_dump()
            for k, v in meta.items():
                if v is not None and d.get(k) is None:
                    d[k] = v
            try:
                if hub.ingest_mt5_tick(d):
                    ticks_ok += 1
                else:
                    errors.append("Unsupported tick symbol.")
            except ValueError as exc:
                errors.append(str(exc))
    if payload.bars_sets:
        for bs in payload.bars_sets:
            bmeta = dict(meta)
            if bs.broker_symbol:
                bmeta["broker_symbol"] = bs.broker_symbol
            if bs.server_utc_offset_sec is not None:
                bmeta["server_utc_offset_sec"] = bs.server_utc_offset_sec
            try:
                r = hub.ingest_mt5_bars(bs.symbol, bs.timeframe, [b.model_dump() for b in bs.bars], meta=bmeta)
                bars_ok += r["ingested"]
            except ValueError as exc:
                errors.append(f"{bs.symbol} {bs.timeframe}: {exc}")
    result = {"ok": not errors, "ticks_ingested": ticks_ok, "bars_ingested": bars_ok, "errors": errors}
    if errors:
        raise HTTPException(status_code=400, detail=result)
    return result


@app.get("/api/mt5/download/{filename}", dependencies=[Depends(require_read_auth)])
def download_bridge_file(filename: str):
    allowed = {"VektorFX_Bridge.mq5", "mt5_windows_connector.py"}
    if filename not in allowed:
        raise HTTPException(status_code=404, detail="File not found.")
    path = os.path.join(MT5_BRIDGE_DIR, filename)
    if not os.path.exists(path):
        raise HTTPException(status_code=404, detail="Bridge file missing on server.")
    return FileResponse(path, filename=filename, media_type="text/plain")


# ------------------------------------------------------------------
# Private Workspace-Scoped Signals Journal (Admin auth required)
# ------------------------------------------------------------------
@app.get("/api/signals", dependencies=[Depends(require_admin_auth)])
def api_list_signals(
    request: Request, symbol: Optional[str] = Query(None), limit: int = Query(50, ge=1, le=200)
) -> Dict[str, Any]:
    sym = _validate_symbol(symbol) if symbol else None
    ws_id = get_workspace_id(request)
    return {"signals": list_signals(symbol=sym, limit=limit, workspace_id=ws_id)}


@app.post("/api/signals", dependencies=[Depends(require_admin_auth)])
def api_create_signal(request: Request, payload: SignalCreate) -> Dict[str, Any]:
    sym = _validate_symbol(payload.symbol)
    tf = _validate_tf(payload.timeframe)
    if payload.bias.upper() == "NEUTRAL":
        raise HTTPException(status_code=400, detail="Cannot save a NEUTRAL signal as a trade setup.")
    ws_id = get_workspace_id(request)
    data = payload.model_dump()
    data["symbol"] = sym
    data["timeframe"] = tf
    return {"signal": save_signal(data, workspace_id=ws_id)}


@app.patch("/api/signals/{signal_id}", dependencies=[Depends(require_admin_auth)])
def api_update_signal(request: Request, signal_id: int, payload: SignalStatusUpdate) -> Dict[str, Any]:
    ws_id = get_workspace_id(request)
    updated = update_signal_status(signal_id, payload.status.value, payload.pnl_r, workspace_id=ws_id)
    if not updated:
        raise HTTPException(status_code=404, detail="Signal not found.")
    return {"signal": updated}


@app.delete("/api/signals/{signal_id}", dependencies=[Depends(require_admin_auth)])
def api_delete_signal(request: Request, signal_id: int) -> Dict[str, Any]:
    ws_id = get_workspace_id(request)
    if not delete_signal(signal_id, workspace_id=ws_id):
        raise HTTPException(status_code=404, detail="Signal not found.")
    return {"ok": True}


# ------------------------------------------------------------------
# Private Workspace-Scoped Alerts & SSRF-Safe Webhooks (Admin auth)
# ------------------------------------------------------------------
@app.get("/api/alerts", dependencies=[Depends(require_admin_auth)])
def api_list_alerts(request: Request) -> Dict[str, Any]:
    ws_id = get_workspace_id(request)
    return {"alerts": list_alerts(active_only=False, workspace_id=ws_id)}


@app.post("/api/alerts", dependencies=[Depends(require_admin_auth)])
def api_create_alert(request: Request, payload: AlertCreate) -> Dict[str, Any]:
    sym = _validate_symbol(payload.symbol)
    if payload.condition not in ("PRICE_ABOVE", "PRICE_BELOW"):
        raise HTTPException(status_code=400, detail="Condition must be PRICE_ABOVE or PRICE_BELOW.")
    ws_id = get_workspace_id(request)
    alert = create_alert(
        {
            "symbol": sym,
            "condition": payload.condition,
            "target_value": payload.target_value,
            "message": payload.message or "",
        },
        workspace_id=ws_id,
    )
    return {"alert": alert}


@app.delete("/api/alerts/{alert_id}", dependencies=[Depends(require_admin_auth)])
def api_delete_alert(request: Request, alert_id: int) -> Dict[str, Any]:
    ws_id = get_workspace_id(request)
    if not delete_alert(alert_id, workspace_id=ws_id):
        raise HTTPException(status_code=404, detail="Alert not found.")
    return {"ok": True}


@app.post("/api/alerts/test-webhook", dependencies=[Depends(require_admin_auth)])
async def test_webhook(request: Request) -> Dict[str, Any]:
    ws_id = get_workspace_id(request)
    cfg = get_settings(ws_id)
    url = str(cfg.get("webhook_url", "")).strip()
    if not url:
        raise HTTPException(status_code=400, detail="No webhook URL configured.")
    try:
        safe_url = validate_webhook_url(url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    try:
        async with httpx.AsyncClient(timeout=6.0, follow_redirects=False) as client:
            if "discord" in safe_url.lower():
                r = await client.post(safe_url, json={"content": "✅ VektorFX webhook test successful!"})
            else:
                r = await client.post(safe_url, json={"text": "✅ VektorFX webhook test successful!"})
        return {"ok": r.status_code < 400, "status_code": r.status_code}
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Webhook test failed: {exc}")


# ------------------------------------------------------------------
# Settings (Admin auth required, secrets ALWAYS masked on read)
# ------------------------------------------------------------------
@app.get("/api/settings", dependencies=[Depends(require_admin_auth)])
def api_get_settings(request: Request) -> Dict[str, Any]:
    ws_id = get_workspace_id(request)
    return _mask_settings(get_settings(ws_id))


@app.post("/api/settings", dependencies=[Depends(require_admin_auth)])
def api_update_settings(request: Request, payload: SettingsUpdate) -> Dict[str, Any]:
    ws_id = get_workspace_id(request)
    updates = payload.model_dump(exclude_none=True)
    if "data_mode" in updates:
        mode = str(updates["data_mode"]).upper()
        if mode not in ("DEMO", "MARKET", "MT5"):
            raise HTTPException(status_code=400, detail="data_mode must be DEMO, MARKET, or MT5.")
        if os.environ.get("VEKTORFX_SPOOL_DIR") and mode != "MT5":
            raise HTTPException(status_code=400, detail="File spool requires MT5 mode.")
        updates["data_mode"] = mode
    if "webhook_url" in updates:
        try:
            updates["webhook_url"] = validate_webhook_url(str(updates["webhook_url"]))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
    if "account_currency" in updates:
        updates["account_currency"] = str(updates["account_currency"]).upper()
    saved = update_settings(updates, workspace_id=ws_id)
    if "data_mode" in updates:
        hub.data_mode = updates["data_mode"]
    return _mask_settings(saved)


# ------------------------------------------------------------------
# WebSocket Live Stream (origin + optional read token checked)
# ------------------------------------------------------------------
@app.websocket("/ws/stream")
async def ws_stream(websocket: WebSocket) -> None:
    from .security import _const_eq, env_bool, get_admin_token, get_read_token, is_insecure_dev, is_loopback_client

    origins = websocket.headers.getlist("origin")
    if read_role_conflict() or websocket.scope["query_string"] or (origins and (len(origins) != 1 or origins[0] not in get_allowed_origins())):
        await websocket.close(code=1008)
        return

    read_tok = get_read_token()
    admin_tok = get_admin_token()
    if not (read_tok or admin_tok or (is_insecure_dev() and is_loopback_client(websocket))
            or env_bool("VEKTORFX_PUBLIC_READ_ONLY")):
        await websocket.close(code=1008)
        return
    await websocket.accept()
    if read_tok or admin_tok:
        auth = websocket.headers.get("authorization", "")
        try:
            # Browsers cannot set Authorization on the handshake. Never put a token in a URL.
            if not auth:
                auth = await asyncio.wait_for(websocket.receive_text(), timeout=5)
            token = auth[7:] if auth.lower().startswith("bearer ") else ""
            if not (_const_eq(token, read_tok) or _const_eq(token, admin_tok)):
                await websocket.close(code=1008)
                return
        except WebSocketDisconnect:
            return
        except (TimeoutError, KeyError, TypeError):
            await websocket.close(code=1008)
            return

    ws_clients.add(websocket)
    try:
        await websocket.send_text(
            json.dumps(
                {
                    "type": "snapshot",
                    "timestamp": int(time.time()),
                    "source": hub.get_active_source_label(),
                    "quotes": hub.get_quotes(),
                }
            )
        )
        while True:
            msg = await websocket.receive_text()
            if msg == "ping":
                await websocket.send_text(json.dumps({"type": "pong", "ts": int(time.time())}))
    except WebSocketDisconnect:
        ws_clients.discard(websocket)
    except Exception:
        ws_clients.discard(websocket)
