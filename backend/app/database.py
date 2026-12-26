"""SQLite persistence with workspace isolation, safe migrations, and bar storage."""

from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
from typing import Any, Dict, List, Optional

import pandas as pd

from . import config


_lock = threading.Lock()
_initialized_path: Optional[str] = None


def _connect() -> sqlite3.Connection:
    db_path = config.DB_PATH
    os.makedirs(os.path.dirname(db_path) or ".", exist_ok=True)
    conn = sqlite3.connect(db_path, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA busy_timeout=5000;")
    return conn


def _has_column(conn: sqlite3.Connection, table: str, column: str) -> bool:
    cols = conn.execute(f"PRAGMA table_info({table})").fetchall()
    return any(c["name"] == column for c in cols)


def ensure_db() -> None:
    global _initialized_path
    if _initialized_path == config.DB_PATH and os.path.exists(config.DB_PATH):
        return
    init_db()


def init_db() -> None:
    global _initialized_path
    with _lock:
        conn = _connect()
        try:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS signals (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    workspace_id TEXT NOT NULL DEFAULT 'default',
                    symbol TEXT NOT NULL,
                    timeframe TEXT NOT NULL,
                    bias TEXT NOT NULL,
                    confidence REAL NOT NULL,
                    entry REAL NOT NULL,
                    sl REAL NOT NULL,
                    tp1 REAL NOT NULL,
                    tp2 REAL NOT NULL,
                    tp3 REAL NOT NULL,
                    rr REAL NOT NULL,
                    status TEXT NOT NULL DEFAULT 'OPEN',
                    pnl_r REAL,
                    thesis TEXT NOT NULL,
                    source TEXT NOT NULL DEFAULT 'DEMO',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS alerts (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    workspace_id TEXT NOT NULL DEFAULT 'default',
                    symbol TEXT NOT NULL,
                    condition TEXT NOT NULL,
                    target_value REAL,
                    message TEXT NOT NULL,
                    active INTEGER NOT NULL DEFAULT 1,
                    triggered INTEGER NOT NULL DEFAULT 0,
                    triggered_at INTEGER,
                    created_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS workspace_settings (
                    workspace_id TEXT NOT NULL,
                    key TEXT NOT NULL,
                    value TEXT NOT NULL,
                    PRIMARY KEY (workspace_id, key)
                );

                CREATE TABLE IF NOT EXISTS market_bars (
                    source TEXT NOT NULL,
                    symbol TEXT NOT NULL,
                    timeframe TEXT NOT NULL,
                    time INTEGER NOT NULL,
                    open REAL NOT NULL,
                    high REAL NOT NULL,
                    low REAL NOT NULL,
                    close REAL NOT NULL,
                    volume INTEGER NOT NULL,
                    broker_symbol TEXT NOT NULL DEFAULT '',
                    PRIMARY KEY (source, symbol, timeframe, time)
                );

                CREATE INDEX IF NOT EXISTS idx_bars_lookup
                    ON market_bars (source, symbol, timeframe, time);
                """
            )
            # Safe additive migrations for older SQLite DBs
            if not _has_column(conn, "signals", "workspace_id"):
                conn.execute("ALTER TABLE signals ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'default'")
            if not _has_column(conn, "alerts", "workspace_id"):
                conn.execute("ALTER TABLE alerts ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'default'")

            defaults = {
                "data_mode": "DEMO",
                "webhook_url": "",
                "webhook_enabled": "false",
                "account_balance": "10000",
                "risk_pct": "1.0",
                "account_currency": "USD",
            }
            for k, v in defaults.items():
                conn.execute(
                    "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)", (k, v)
                )
            conn.commit()
            _initialized_path = config.DB_PATH
        finally:
            conn.close()


def get_global_settings() -> Dict[str, Any]:
    ensure_db()
    with _lock:
        conn = _connect()
        try:
            rows = conn.execute("SELECT key, value FROM settings").fetchall()
            out: Dict[str, Any] = {r["key"]: r["value"] for r in rows}
            out["webhook_enabled"] = str(out.get("webhook_enabled", "false")).lower() == "true"
            out["account_balance"] = float(out.get("account_balance", 10000))
            out["risk_pct"] = float(out.get("risk_pct", 1.0))
            out["account_currency"] = str(out.get("account_currency", "USD")).upper()
            return out
        finally:
            conn.close()


def get_settings(workspace_id: str = "default") -> Dict[str, Any]:
    ensure_db()
    base = get_global_settings()
    if workspace_id == "default":
        return base
    # Only the selected feed is global. Never inherit the default webhook or balance.
    base = {"data_mode": base["data_mode"], "webhook_url": "", "webhook_enabled": False,
            "account_balance": 10000.0, "risk_pct": 1.0, "account_currency": "USD"}
    with _lock:
        conn = _connect()
        try:
            rows = conn.execute(
                "SELECT key, value FROM workspace_settings WHERE workspace_id = ?",
                (workspace_id,),
            ).fetchall()
            for r in rows:
                k, v = r["key"], r["value"]
                if k == "webhook_enabled":
                    base[k] = str(v).lower() == "true"
                elif k in ("account_balance", "risk_pct"):
                    base[k] = float(v)
                else:
                    base[k] = v
            return base
        finally:
            conn.close()


def update_settings(updates: Dict[str, Any], workspace_id: str = "default") -> Dict[str, Any]:
    ensure_db()
    with _lock:
        conn = _connect()
        try:
            for k, v in updates.items():
                if v is None:
                    continue
                val = str(v).lower() if isinstance(v, bool) else str(v)
                if workspace_id == "default" or k == "data_mode":
                    conn.execute(
                        "INSERT INTO settings (key, value) VALUES (?, ?) "
                        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                        (k, val),
                    )
                else:
                    conn.execute(
                        "INSERT INTO workspace_settings (workspace_id, key, value) VALUES (?, ?, ?) "
                        "ON CONFLICT(workspace_id, key) DO UPDATE SET value = excluded.value",
                        (workspace_id, k, val),
                    )
            conn.commit()
        finally:
            conn.close()
    return get_settings(workspace_id)


def persist_bars(
    source: str,
    symbol: str,
    timeframe: str,
    df: pd.DataFrame,
    broker_symbol: str = "",
    keep_limit: int = 2500,
) -> None:
    if df is None or df.empty:
        return
    ensure_db()
    rows = [
        (
            source,
            symbol,
            timeframe,
            int(r.time),
            float(r.open),
            float(r.high),
            float(r.low),
            float(r.close),
            int(r.volume),
            broker_symbol,
        )
        for r in df.itertuples(index=False)
    ]
    with _lock:
        conn = _connect()
        try:
            conn.executemany(
                """
                INSERT INTO market_bars
                    (source, symbol, timeframe, time, open, high, low, close, volume, broker_symbol)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(source, symbol, timeframe, time) DO UPDATE SET
                    open=excluded.open,
                    high=excluded.high,
                    low=excluded.low,
                    close=excluded.close,
                    volume=excluded.volume,
                    broker_symbol=CASE WHEN excluded.broker_symbol != '' THEN excluded.broker_symbol ELSE market_bars.broker_symbol END
                """,
                rows,
            )
            conn.execute(
                """
                DELETE FROM market_bars
                WHERE source = ? AND symbol = ? AND timeframe = ?
                  AND time NOT IN (
                    SELECT time FROM market_bars
                    WHERE source = ? AND symbol = ? AND timeframe = ?
                    ORDER BY time DESC LIMIT ?
                  )
                """,
                (source, symbol, timeframe, source, symbol, timeframe, keep_limit),
            )
            conn.commit()
        finally:
            conn.close()


def load_persisted_bars(source: Optional[str] = None) -> List[Dict[str, Any]]:
    ensure_db()
    with _lock:
        conn = _connect()
        try:
            if source:
                rows = conn.execute(
                    "SELECT source, symbol, timeframe, time, open, high, low, close, volume, broker_symbol "
                    "FROM market_bars WHERE source = ? ORDER BY time ASC",
                    (source,),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT source, symbol, timeframe, time, open, high, low, close, volume, broker_symbol "
                    "FROM market_bars ORDER BY time ASC"
                ).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()


def delete_persisted_bars(source: str, symbol: Optional[str] = None) -> None:
    ensure_db()
    with _lock:
        conn = _connect()
        try:
            if symbol:
                conn.execute(
                    "DELETE FROM market_bars WHERE source = ? AND symbol = ?",
                    (source, symbol),
                )
            else:
                conn.execute("DELETE FROM market_bars WHERE source = ?", (source,))
            conn.commit()
        finally:
            conn.close()


def save_signal(sig: Dict[str, Any], workspace_id: str = "default") -> Dict[str, Any]:
    ensure_db()
    now = int(time.time())
    thesis = sig.get("thesis", "")
    if isinstance(thesis, list):
        thesis = json.dumps(thesis)
    with _lock:
        conn = _connect()
        try:
            cur = conn.execute(
                """
                INSERT INTO signals
                    (workspace_id, symbol, timeframe, bias, confidence, entry, sl, tp1, tp2, tp3, rr, status, thesis, source, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?, ?, ?)
                """,
                (
                    workspace_id,
                    sig["symbol"],
                    sig["timeframe"],
                    sig["bias"],
                    float(sig["confidence"]),
                    float(sig["entry"]),
                    float(sig["sl"]),
                    float(sig["tp1"]),
                    float(sig["tp2"]),
                    float(sig["tp3"]),
                    float(sig["rr"]),
                    str(thesis),
                    str(sig.get("source", "DEMO")),
                    now,
                    now,
                ),
            )
            conn.commit()
            row = conn.execute("SELECT * FROM signals WHERE id = ?", (cur.lastrowid,)).fetchone()
            return _row_to_signal(row)
        finally:
            conn.close()


def list_signals(
    symbol: Optional[str] = None, limit: int = 50, workspace_id: str = "default"
) -> List[Dict[str, Any]]:
    ensure_db()
    with _lock:
        conn = _connect()
        try:
            if symbol:
                rows = conn.execute(
                    "SELECT * FROM signals WHERE workspace_id = ? AND symbol = ? ORDER BY created_at DESC LIMIT ?",
                    (workspace_id, symbol, limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM signals WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?",
                    (workspace_id, limit),
                ).fetchall()
            return [_row_to_signal(r) for r in rows]
        finally:
            conn.close()


def update_signal_status(
    signal_id: int,
    status: str,
    pnl_r: Optional[float] = None,
    workspace_id: str = "default",
) -> Optional[Dict[str, Any]]:
    ensure_db()
    now = int(time.time())
    with _lock:
        conn = _connect()
        try:
            cur = conn.execute(
                "UPDATE signals SET status = ?, pnl_r = ?, updated_at = ? WHERE id = ? AND workspace_id = ?",
                (status, pnl_r, now, signal_id, workspace_id),
            )
            conn.commit()
            if cur.rowcount == 0:
                return None
            row = conn.execute("SELECT * FROM signals WHERE id = ?", (signal_id,)).fetchone()
            return _row_to_signal(row) if row else None
        finally:
            conn.close()


def delete_signal(signal_id: int, workspace_id: str = "default") -> bool:
    ensure_db()
    with _lock:
        conn = _connect()
        try:
            cur = conn.execute(
                "DELETE FROM signals WHERE id = ? AND workspace_id = ?",
                (signal_id, workspace_id),
            )
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()


def _row_to_signal(row: sqlite3.Row) -> Dict[str, Any]:
    d = dict(row)
    try:
        parsed = json.loads(d["thesis"])
        if isinstance(parsed, list):
            d["thesis"] = parsed
    except Exception:
        pass
    return d


def create_alert(alert: Dict[str, Any], workspace_id: str = "default") -> Dict[str, Any]:
    ensure_db()
    now = int(time.time())
    with _lock:
        conn = _connect()
        try:
            cur = conn.execute(
                """
                INSERT INTO alerts (workspace_id, symbol, condition, target_value, message, active, triggered, created_at)
                VALUES (?, ?, ?, ?, ?, 1, 0, ?)
                """,
                (
                    workspace_id,
                    alert["symbol"],
                    alert["condition"],
                    alert.get("target_value"),
                    alert.get("message", ""),
                    now,
                ),
            )
            conn.commit()
            row = conn.execute("SELECT * FROM alerts WHERE id = ?", (cur.lastrowid,)).fetchone()
            return dict(row)
        finally:
            conn.close()


def list_alerts(
    active_only: bool = False, workspace_id: Optional[str] = "default"
) -> List[Dict[str, Any]]:
    ensure_db()
    with _lock:
        conn = _connect()
        try:
            if workspace_id is None:
                if active_only:
                    rows = conn.execute(
                        "SELECT * FROM alerts WHERE active = 1 ORDER BY created_at DESC"
                    ).fetchall()
                else:
                    rows = conn.execute(
                        "SELECT * FROM alerts ORDER BY created_at DESC LIMIT 200"
                    ).fetchall()
            else:
                if active_only:
                    rows = conn.execute(
                        "SELECT * FROM alerts WHERE workspace_id = ? AND active = 1 ORDER BY created_at DESC",
                        (workspace_id,),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        "SELECT * FROM alerts WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 100",
                        (workspace_id,),
                    ).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()


def trigger_alert(alert_id: int) -> None:
    ensure_db()
    now = int(time.time())
    with _lock:
        conn = _connect()
        try:
            conn.execute(
                "UPDATE alerts SET triggered = 1, active = 0, triggered_at = ? WHERE id = ?",
                (now, alert_id),
            )
            conn.commit()
        finally:
            conn.close()


def delete_alert(alert_id: int, workspace_id: str = "default") -> bool:
    ensure_db()
    with _lock:
        conn = _connect()
        try:
            cur = conn.execute(
                "DELETE FROM alerts WHERE id = ? AND workspace_id = ?",
                (alert_id, workspace_id),
            )
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()
