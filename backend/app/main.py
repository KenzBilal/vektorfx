"""FastAPI server & WebSocket hub for VektorFX."""

from __future__ import annotations

import asyncio
import json
import os
import time
from contextlib import asynccontextmanager
from typing import Any, Dict, List, Optional, Set

import httpx
from fastapi import FastAPI, File, Header, HTTPException, Query, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field

from .analysis import compute_usd_strength_and_correlation
from .config import DEFAULT_BRIDGE_KEY, MT5_BRIDGE_DIR, PAIRS, PAIR_SPECS, TIMEFRAMES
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


hub = MarketDataHub()
ws_clients: Set[WebSocket] = set()
_bg_task: Optional[asyncio.Task] = None


def _check_bridge_key(x_api_key: Optional[str]) -> None:
    expected = (get_settings().get("bridge_key") or DEFAULT_BRIDGE_KEY or "").strip()
    if expected and (x_api_key or "").strip() != expected:
        raise HTTPException(status_code=401, detail="Invalid X-API-Key for MT5 bridge.")


def _validate_symbol(symbol: str) -> str:
    sym = symbol.upper().strip()
    if sym not in PAIR_SPECS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported pair '{sym}'. This workspace tracks only: {', '.join(PAIRS)}.",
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


async def _send_webhook(message: str) -> None:
    cfg = get_settings()
    url = str(cfg.get("webhook_url", "")).strip()
    if not cfg.get("webhook_enabled") or not url:
        return
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            if "discord" in url.lower():
                await client.post(url, json={"content": message})
            else:
                await client.post(url, json={"text": message, "content": message})
    except Exception:
        pass


async def _check_alerts(quotes: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    qmap = {q["symbol"]: q for q in quotes}
    triggered_events: List[Dict[str, Any]] = []
    for alert in list_alerts(active_only=True):
        sym = alert["symbol"]
        q = qmap.get(sym)
        if not q or alert["target_value"] is None:
            continue
        price = float(q["mid"])
        target = float(alert["target_value"])
        cond = alert["condition"]
        hit = (cond == "PRICE_ABOVE" and price >= target) or (cond == "PRICE_BELOW" and price <= target)
        if hit:
            trigger_alert(alert["id"])
            spec = PAIR_SPECS[sym]
            msg = (
                f"VektorFX Alert: {sym} hit {price:.{spec.digits}f} "
                f"({'≥' if cond == 'PRICE_ABOVE' else '≤'} {target:.{spec.digits}f})"
            )
            triggered_events.append({"alert_id": alert["id"], "symbol": sym, "message": msg, "price": price})
            asyncio.create_task(_send_webhook(msg))
    return triggered_events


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
    """Broadcasts live ticks every ~1.2s in DEMO mode, or heartbeats MT5 status."""
    tick_idx = 0
    while True:
        try:
            tick_idx += 1
            if hub.data_mode == "DEMO":
                hub.advance_demo_tick()
            quotes = hub.get_quotes()
            alerts_hit = await _check_alerts(quotes)
            payload: Dict[str, Any] = {
                "type": "tick",
                "timestamp": int(time.time()),
                "source": hub.get_active_source_label(),
                "quotes": quotes,
                "alerts_triggered": alerts_hit,
            }
            # Periodically include compact bar updates for the active candles
            if tick_idx % 2 == 0:
                latest_bars: Dict[str, Dict[str, Any]] = {}
                for sym in PAIRS:
                    df, _ = hub.get_bars(sym, "M5", limit=2)
                    if not df.empty:
                        row = df.iloc[-1]
                        spec = PAIR_SPECS[sym]
                        latest_bars[sym] = {
                            "time": int(row["time"]),
                            "open": round(float(row["open"]), spec.digits),
                            "high": round(float(row["high"]), spec.digits),
                            "low": round(float(row["low"]), spec.digits),
                            "close": round(float(row["close"]), spec.digits),
                            "volume": int(row["volume"]),
                        }
                payload["latest_m5"] = latest_bars

            await _broadcast(payload)
        except Exception:
            pass
        await asyncio.sleep(1.2)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global _bg_task
    init_db()
    saved = get_settings()
    mode = str(saved.get("data_mode", "DEMO")).upper()
    if mode in ("DEMO", "MARKET", "MT5"):
        hub.data_mode = mode
    _bg_task = asyncio.create_task(_ticker_loop())
    try:
        yield
    finally:
        if _bg_task:
            _bg_task.cancel()


app = FastAPI(title="VektorFX API", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ------------------------------------------------------------------
# Pydantic models
# ------------------------------------------------------------------
class MT5TickIn(BaseModel):
    symbol: str
    bid: float
    ask: float
    time: Optional[int] = None
    volume: Optional[int] = 1
    broker: Optional[str] = None
    account: Optional[str] = None
    client: Optional[str] = None


class MT5BarIn(BaseModel):
    time: int
    open: float
    high: float
    low: float
    close: float
    volume: Optional[float] = 100
    tick_volume: Optional[float] = None


class MT5BarsPayload(BaseModel):
    symbol: str
    timeframe: str
    bars: List[MT5BarIn]
    broker: Optional[str] = None
    account: Optional[str] = None
    client: Optional[str] = None


class MT5BatchIngest(BaseModel):
    broker: Optional[str] = None
    account: Optional[str] = None
    client: Optional[str] = None
    ticks: Optional[List[MT5TickIn]] = None
    bars_sets: Optional[List[MT5BarsPayload]] = None


class SignalCreate(BaseModel):
    symbol: str
    timeframe: str
    bias: str
    confidence: float
    entry: float
    sl: float
    tp1: float
    tp2: float
    tp3: float
    rr: float
    thesis: List[str] | str = Field(default_factory=list)
    source: str = "DEMO"


class SignalStatusUpdate(BaseModel):
    status: str
    pnl_r: Optional[float] = None


class AlertCreate(BaseModel):
    symbol: str
    condition: str  # PRICE_ABOVE | PRICE_BELOW
    target_value: float
    message: Optional[str] = ""


class SettingsUpdate(BaseModel):
    data_mode: Optional[str] = None
    webhook_url: Optional[str] = None
    webhook_enabled: Optional[bool] = None
    bridge_key: Optional[str] = None
    account_balance: Optional[float] = None
    risk_pct: Optional[float] = None


# ------------------------------------------------------------------
# Core API Endpoints
# ------------------------------------------------------------------
@app.get("/api/health")
def health() -> Dict[str, Any]:
    return {
        "status": "ok",
        "pairs": PAIRS,
        "timeframes": TIMEFRAMES,
        "data_mode": hub.data_mode,
        "active_source": hub.get_active_source_label(),
        "timestamp": int(time.time()),
    }


@app.get("/api/pairs")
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
                "contract_size": spec.contract_size,
                "accent": spec.accent,
                "description": spec.description,
                "quote": quotes[sym],
            }
        )
    return {"pairs": items, "timeframes": TIMEFRAMES, "source": hub.get_active_source_label()}


@app.get("/api/overview")
def get_overview(timeframe: str = Query("H1")) -> Dict[str, Any]:
    tf = _validate_tf(timeframe)
    quotes = {q["symbol"]: q for q in hub.get_quotes()}
    bars_map = {}
    cards = []

    for sym in PAIRS:
        df, src = hub.get_bars(sym, tf, limit=240)
        bars_map[sym] = df
        analysis = analyze_symbol(sym, tf, df, src, include_bars=False)
        spark = [round(float(x), PAIR_SPECS[sym].digits) for x in df["close"].tail(28).tolist()]
        cards.append(
            {
                "symbol": sym,
                "display_name": PAIR_SPECS[sym].display_name,
                "category": PAIR_SPECS[sym].category,
                "accent": PAIR_SPECS[sym].accent,
                "digits": PAIR_SPECS[sym].digits,
                "source": src,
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
        "updated_at": int(time.time()),
        "cards": cards,
        "usd_strength": strength_corr,
    }


@app.get("/api/analyze/{symbol}")
def analyze_pair(
    symbol: str,
    timeframe: str = Query("H1"),
    limit: int = Query(220, ge=80, le=500),
    use_csv: bool = Query(False),
) -> Dict[str, Any]:
    sym = _validate_symbol(symbol)
    tf = _validate_tf(timeframe)

    if use_csv:
        csv_df = hub.get_csv_bars(sym, tf)
        if csv_df is not None:
            return analyze_symbol(sym, tf, csv_df.tail(limit).reset_index(drop=True), "CSV", include_bars=True)

    df, src = hub.get_bars(sym, tf, limit=limit)
    res = analyze_symbol(sym, tf, df, src, include_bars=True)
    res["quote"] = hub.get_quote(sym)
    return res


@app.get("/api/mtf/{symbol}")
def multi_timeframe_matrix(symbol: str) -> Dict[str, Any]:
    sym = _validate_symbol(symbol)
    rows = []
    bull_count = 0
    bear_count = 0
    for tf in TIMEFRAMES:
        df, src = hub.get_bars(sym, tf, limit=200)
        res = analyze_symbol(sym, tf, df, src, include_bars=False)
        bias = res["prediction"]["bias"]
        if "BUY" in bias:
            bull_count += 1
        elif "SELL" in bias:
            bear_count += 1
        rows.append(
            {
                "timeframe": tf,
                "source": src,
                "bias": bias,
                "confidence": res["prediction"]["confidence"],
                "composite_score": res["prediction"]["composite_score"],
                "rsi": res["indicators"]["rsi"],
                "adx": res["indicators"]["adx"],
                "structure": res["smc"]["structure_trend"],
                "p_up": res["prediction"]["probabilities"]["up"],
                "p_down": res["prediction"]["probabilities"]["down"],
            }
        )
    alignment = "STRONG BULLISH" if bull_count >= 4 else (
        "STRONG BEARISH" if bear_count >= 4 else (
            "LEANING BULLISH" if bull_count > bear_count else (
                "LEANING BEARISH" if bear_count > bull_count else "MIXED"
            )
        )
    )
    return {"symbol": sym, "alignment": alignment, "bull_count": bull_count, "bear_count": bear_count, "rows": rows}


@app.get("/api/backtest/{symbol}")
def backtest_pair(
    symbol: str,
    timeframe: str = Query("H1"),
    rr_target: float = Query(2.0, ge=1.0, le=5.0),
    min_confidence: float = Query(55.0, ge=45.0, le=90.0),
    use_csv: bool = Query(False),
) -> Dict[str, Any]:
    sym = _validate_symbol(symbol)
    tf = _validate_tf(timeframe)
    if use_csv:
        csv_df = hub.get_csv_bars(sym, tf)
        if csv_df is not None:
            return run_walk_forward_backtest(sym, tf, csv_df, "CSV", rr_target=rr_target, min_confidence=min_confidence)
    df, src = hub.get_bars(sym, tf, limit=320)
    return run_walk_forward_backtest(sym, tf, df, src, rr_target=rr_target, min_confidence=min_confidence)


# ------------------------------------------------------------------
# CSV Import (MT5 Exported History)
# ------------------------------------------------------------------
@app.post("/api/csv/upload")
async def upload_csv(
    symbol: str = Query(...),
    timeframe: str = Query("H1"),
    file: UploadFile = File(...),
) -> Dict[str, Any]:
    sym = _validate_symbol(symbol)
    tf = _validate_tf(timeframe)
    raw = await file.read()
    try:
        info = hub.ingest_csv(sym, tf, raw)
        return {"ok": True, **info}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.delete("/api/csv")
def clear_csv(symbol: Optional[str] = Query(None)) -> Dict[str, Any]:
    hub.clear_csv(symbol)
    return {"ok": True}


# ------------------------------------------------------------------
# MT5 Live Bridge Endpoints
# ------------------------------------------------------------------
@app.get("/api/mt5/status")
def mt5_status() -> Dict[str, Any]:
    return hub.get_mt5_status()


@app.post("/api/mt5/tick")
async def mt5_tick(payload: MT5TickIn, x_api_key: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    _check_bridge_key(x_api_key)
    q = hub.ingest_mt5_tick(payload.model_dump())
    if q is None:
        raise HTTPException(status_code=400, detail=f"Pair not tracked. Allowed: {', '.join(PAIRS)}")
    return {"ok": True, "quote": q}


@app.post("/api/mt5/bars")
async def mt5_bars(payload: MT5BarsPayload, x_api_key: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    _check_bridge_key(x_api_key)
    meta = {"broker": payload.broker, "account": payload.account, "client": payload.client}
    count = hub.ingest_mt5_bars(payload.symbol, payload.timeframe, [b.model_dump() for b in payload.bars], meta=meta)
    if count == 0:
        raise HTTPException(status_code=400, detail="No valid bars ingested (check symbol & timeframe).")
    return {"ok": True, "ingested": count, "symbol": payload.symbol.upper(), "timeframe": payload.timeframe.upper()}


@app.post("/api/mt5/ingest")
async def mt5_batch_ingest(payload: MT5BatchIngest, x_api_key: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    _check_bridge_key(x_api_key)
    meta = {"broker": payload.broker, "account": payload.account, "client": payload.client}
    ticks_ok = 0
    bars_ok = 0
    if payload.ticks:
        for t in payload.ticks:
            d = t.model_dump()
            d.update({k: v for k, v in meta.items() if v})
            if hub.ingest_mt5_tick(d):
                ticks_ok += 1
    if payload.bars_sets:
        for bs in payload.bars_sets:
            bars_ok += hub.ingest_mt5_bars(
                bs.symbol, bs.timeframe, [b.model_dump() for b in bs.bars], meta=meta
            )
    return {"ok": True, "ticks_ingested": ticks_ok, "bars_ingested": bars_ok}


@app.get("/api/mt5/download/{filename}")
def download_bridge_file(filename: str):
    allowed = {"VektorFX_Bridge.mq5", "mt5_windows_connector.py"}
    if filename not in allowed:
        raise HTTPException(status_code=404, detail="File not found.")
    path = os.path.join(MT5_BRIDGE_DIR, filename)
    if not os.path.exists(path):
        raise HTTPException(status_code=404, detail="Bridge file missing on server.")
    return FileResponse(path, filename=filename, media_type="text/plain")


# ------------------------------------------------------------------
# Signals Journal
# ------------------------------------------------------------------
@app.get("/api/signals")
def api_list_signals(symbol: Optional[str] = Query(None), limit: int = Query(50, ge=1, le=200)) -> Dict[str, Any]:
    sym = _validate_symbol(symbol) if symbol else None
    items = list_signals(symbol=sym, limit=limit)
    return {"signals": items}


@app.post("/api/signals")
def api_create_signal(payload: SignalCreate) -> Dict[str, Any]:
    sym = _validate_symbol(payload.symbol)
    tf = _validate_tf(payload.timeframe)
    data = payload.model_dump()
    data["symbol"] = sym
    data["timeframe"] = tf
    saved = save_signal(data)
    return {"signal": saved}


@app.patch("/api/signals/{signal_id}")
def api_update_signal(signal_id: int, payload: SignalStatusUpdate) -> Dict[str, Any]:
    updated = update_signal_status(signal_id, payload.status.upper(), payload.pnl_r)
    if not updated:
        raise HTTPException(status_code=404, detail="Signal not found.")
    return {"signal": updated}


@app.delete("/api/signals/{signal_id}")
def api_delete_signal(signal_id: int) -> Dict[str, Any]:
    if not delete_signal(signal_id):
        raise HTTPException(status_code=404, detail="Signal not found.")
    return {"ok": True}


# ------------------------------------------------------------------
# Alerts & Webhooks
# ------------------------------------------------------------------
@app.get("/api/alerts")
def api_list_alerts() -> Dict[str, Any]:
    return {"alerts": list_alerts(active_only=False)}


@app.post("/api/alerts")
def api_create_alert(payload: AlertCreate) -> Dict[str, Any]:
    sym = _validate_symbol(payload.symbol)
    if payload.condition not in ("PRICE_ABOVE", "PRICE_BELOW"):
        raise HTTPException(status_code=400, detail="Condition must be PRICE_ABOVE or PRICE_BELOW.")
    alert = create_alert(
        {
            "symbol": sym,
            "condition": payload.condition,
            "target_value": payload.target_value,
            "message": payload.message or "",
        }
    )
    return {"alert": alert}


@app.delete("/api/alerts/{alert_id}")
def api_delete_alert(alert_id: int) -> Dict[str, Any]:
    if not delete_alert(alert_id):
        raise HTTPException(status_code=404, detail="Alert not found.")
    return {"ok": True}


@app.post("/api/alerts/test-webhook")
async def test_webhook() -> Dict[str, Any]:
    cfg = get_settings()
    url = str(cfg.get("webhook_url", "")).strip()
    if not url:
        raise HTTPException(status_code=400, detail="Please enter a Telegram/Discord webhook URL first.")
    try:
        async with httpx.AsyncClient(timeout=6.0) as client:
            if "discord" in url.lower():
                r = await client.post(url, json={"content": "✅ VektorFX webhook test successful!"})
            else:
                r = await client.post(url, json={"text": "✅ VektorFX webhook test successful!"})
        return {"ok": r.status_code < 400, "status_code": r.status_code}
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Webhook test failed: {exc}")


# ------------------------------------------------------------------
# Settings & Mode Switching
# ------------------------------------------------------------------
@app.get("/api/settings")
def api_get_settings() -> Dict[str, Any]:
    s = get_settings()
    s["active_source"] = hub.get_active_source_label()
    return s


@app.post("/api/settings")
def api_update_settings(payload: SettingsUpdate) -> Dict[str, Any]:
    updates = payload.model_dump(exclude_none=True)
    if "data_mode" in updates:
        mode = str(updates["data_mode"]).upper()
        if mode not in ("DEMO", "MARKET", "MT5"):
            raise HTTPException(status_code=400, detail="data_mode must be DEMO, MARKET, or MT5.")
        updates["data_mode"] = mode
        hub.data_mode = mode
    s = update_settings(updates)
    s["active_source"] = hub.get_active_source_label()
    return s


# ------------------------------------------------------------------
# WebSocket Live Stream
# ------------------------------------------------------------------
@app.websocket("/ws/stream")
async def ws_stream(websocket: WebSocket) -> None:
    await websocket.accept()
    ws_clients.add(websocket)
    try:
        # Send immediate snapshot on connect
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
            # Keep connection open and handle optional client pings
            msg = await websocket.receive_text()
            if msg == "ping":
                await websocket.send_text(json.dumps({"type": "pong", "ts": int(time.time())}))
    except WebSocketDisconnect:
        ws_clients.discard(websocket)
    except Exception:
        ws_clients.discard(websocket)
