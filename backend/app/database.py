"""SQLite persistence for signals, alerts, and user preferences."""

from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
from typing import Any, Dict, List, Optional

from .config import DATA_DIR, DB_PATH


_lock = threading.Lock()


def _connect() -> sqlite3.Connection:
    os.makedirs(DATA_DIR, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    with _lock:
        conn = _connect()
        try:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS signals (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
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
                """
            )
            defaults = {
                "data_mode": "DEMO",
                "webhook_url": "",
                "webhook_enabled": "false",
                "bridge_key": "",
                "account_balance": "10000",
                "risk_pct": "1.0",
            }
            for k, v in defaults.items():
                conn.execute(
                    "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)", (k, v)
                )
            conn.commit()
        finally:
            conn.close()


def get_settings() -> Dict[str, Any]:
    with _lock:
        conn = _connect()
        try:
            rows = conn.execute("SELECT key, value FROM settings").fetchall()
            out = {r["key"]: r["value"] for r in rows}
            out["webhook_enabled"] = out.get("webhook_enabled", "false").lower() == "true"
            out["account_balance"] = float(out.get("account_balance", 10000))
            out["risk_pct"] = float(out.get("risk_pct", 1.0))
            return out
        finally:
            conn.close()


def update_settings(updates: Dict[str, Any]) -> Dict[str, Any]:
    with _lock:
        conn = _connect()
        try:
            for k, v in updates.items():
                if v is None:
                    continue
                val = str(v).lower() if isinstance(v, bool) else str(v)
                conn.execute(
                    "INSERT INTO settings (key, value) VALUES (?, ?) "
                    "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    (k, val),
                )
            conn.commit()
        finally:
            conn.close()
    return get_settings()


def save_signal(sig: Dict[str, Any]) -> Dict[str, Any]:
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
                    (symbol, timeframe, bias, confidence, entry, sl, tp1, tp2, tp3, rr, status, thesis, source, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?, ?, ?)
                """,
                (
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
            row = conn.execute(
                "SELECT * FROM signals WHERE id = ?", (cur.lastrowid,)
            ).fetchone()
            return _row_to_signal(row)
        finally:
            conn.close()


def list_signals(symbol: Optional[str] = None, limit: int = 50) -> List[Dict[str, Any]]:
    with _lock:
        conn = _connect()
        try:
            if symbol:
                rows = conn.execute(
                    "SELECT * FROM signals WHERE symbol = ? ORDER BY created_at DESC LIMIT ?",
                    (symbol, limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM signals ORDER BY created_at DESC LIMIT ?", (limit,)
                ).fetchall()
            return [_row_to_signal(r) for r in rows]
        finally:
            conn.close()


def update_signal_status(
    signal_id: int, status: str, pnl_r: Optional[float] = None
) -> Optional[Dict[str, Any]]:
    now = int(time.time())
    with _lock:
        conn = _connect()
        try:
            conn.execute(
                "UPDATE signals SET status = ?, pnl_r = ?, updated_at = ? WHERE id = ?",
                (status, pnl_r, now, signal_id),
            )
            conn.commit()
            row = conn.execute("SELECT * FROM signals WHERE id = ?", (signal_id,)).fetchone()
            return _row_to_signal(row) if row else None
        finally:
            conn.close()


def delete_signal(signal_id: int) -> bool:
    with _lock:
        conn = _connect()
        try:
            cur = conn.execute("DELETE FROM signals WHERE id = ?", (signal_id,))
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


def create_alert(alert: Dict[str, Any]) -> Dict[str, Any]:
    now = int(time.time())
    with _lock:
        conn = _connect()
        try:
            cur = conn.execute(
                """
                INSERT INTO alerts (symbol, condition, target_value, message, active, triggered, created_at)
                VALUES (?, ?, ?, ?, 1, 0, ?)
                """,
                (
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


def list_alerts(active_only: bool = False) -> List[Dict[str, Any]]:
    with _lock:
        conn = _connect()
        try:
            if active_only:
                rows = conn.execute(
                    "SELECT * FROM alerts WHERE active = 1 ORDER BY created_at DESC"
                ).fetchall()
            else:
                rows = conn.execute("SELECT * FROM alerts ORDER BY created_at DESC LIMIT 100").fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()


def trigger_alert(alert_id: int) -> None:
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


def delete_alert(alert_id: int) -> bool:
    with _lock:
        conn = _connect()
        try:
            cur = conn.execute("DELETE FROM alerts WHERE id = ?", (alert_id,))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()
