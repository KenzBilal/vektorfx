"""Manual loopback smoke of the real Arch launcher. Uses temporary fixtures only."""

import json
import os
import pty
import re
import select
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import httpx


LAUNCHER = Path(__file__).resolve().parents[2] / "mt5_bridge" / "arch.sh"


def terminal_smoke(root: Path):
    # Never allow this test to reach a real Wine executable.
    prefix = root / ".local/share/vektorfx-mt5"
    terminal = prefix / "drive_c/Program Files/MetaTrader 5/terminal64.exe"
    terminal.parent.mkdir(parents=True)
    terminal.touch()
    (prefix / "system.reg").touch()
    stub = root / "wine"
    stub.write_text('#!/bin/sh\nprintf "%s\\n" "$WINEPREFIX" "$PWD" "$@"\n')
    stub.chmod(0o700)
    env = dict(HOME=str(root), PATH=f"{root}:/usr/bin")
    output = subprocess.check_output([LAUNCHER, "terminal"], env=env, cwd=root, text=True)
    assert output.splitlines() == [str(prefix), str(terminal.parent), str(terminal), "/portable"]
    print("terminal /portable (stub) passed")


def ui_smoke(root: Path):
    env = dict(HOME=str(root), PATH=os.environ["PATH"], TMPDIR=str(root))
    with subprocess.Popen([LAUNCHER, "ui"], env=env, cwd=root) as process:
        try:
            deadline = time.monotonic() + 15
            with httpx.Client(base_url="http://127.0.0.1:5173", trust_env=False) as client:
                while process.poll() is None and time.monotonic() < deadline:
                    try:
                        page = client.get("/").raise_for_status()
                        assert "/src/main.tsx" in page.text
                        assert "MarketView" in client.get("/src/main.tsx").raise_for_status().text
                        assert "readBacktest" in client.get("/src/components/MarketView.tsx").raise_for_status().text
                        print("ui passed")
                        return
                    except httpx.ConnectError:
                        time.sleep(0.2)
            raise RuntimeError("UI startup failed. Check dependencies and port 5173.")
        finally:
            process.terminate()


def smoke(root: Path, origin: str, *args: str):
    spool = root / "VektorFX"
    spool.mkdir(exist_ok=True)
    db = root / "market.db"
    now = int(time.time())
    hour = now - now % 3600
    header = dict(version=1, utc=now, generation=7, offset=120)
    quotes = spool / "quotes.json"
    quotes.write_text(json.dumps(dict(header, state="connected", pairs={
        "XAUUSD": ["GOLD#", 3, (now+7200)*1000, 2111.133, 2111.222, "open"]
    })))
    (spool / "XAUUSD-H1.json").write_text(json.dumps(dict(
        header, symbol="XAUUSD", alias="GOLD#", frame="H1",
        bars=[[hour+7200-i*3600, 2111.011, 2112, 2100, 2111.111-i/100, 222]
              for i in range(90, 0, -1)],
    )))
    env = dict(HOME=str(root), PATH=os.environ["PATH"], VIRTUAL_ENV=sys.prefix, TMPDIR=str(root),
               VEKTORFX_COMMON_FILES=str(root), VEKTORFX_READER_DB=str(db))
    pid, master = pty.fork()
    if not pid:
        os.execve(LAUNCHER, [str(LAUNCHER), *args], env)
    try:
        output = b""
        deadline = time.monotonic() + 10
        while b"Uvicorn running" not in output:
            if time.monotonic() > deadline:
                raise RuntimeError("Reader startup timeout")
            if select.select([master], [], [], 1)[0]:
                try:
                    output += os.read(master, 4096)
                except OSError as exc:
                    raise RuntimeError("Reader exited. Check dependencies and availability of port 8767.") from exc
        token = re.search(rb"maximum\): ([a-zA-Z_0-9-]{43})", output)[1].decode()
        headers = {"Origin": origin}
        with httpx.Client(base_url="http://127.0.0.1:8767", trust_env=False) as client:
            url = "/v1/market/XAUUSD/H1"
            if args[0] == "remote-reader":
                pre = client.options(url, headers=headers | {
                    "Access-Control-Request-Method": "GET",
                    "Access-Control-Request-Headers": "authorization,ngrok-skip-browser-warning",
                })
                assert pre.status_code == 204 and pre.headers["access-control-allow-origin"] == origin
                assert "ngrok-skip-browser-warning" in pre.headers["access-control-allow-headers"]
                headers["ngrok-skip-browser-warning"] = "1"
            assert client.get(url, headers=headers).status_code == 401
            headers["Authorization"] = "Bearer " + token
            body = client.get(url, headers=headers).raise_for_status().json()
            assert body["quotes"]["XAUUSD"]["utc_ms"] == now * 1000
            assert body["history"]["bars"][-1]["time"] == hour - 3600
            result = client.get("/v1/analyze/XAUUSD/H1", headers=headers).raise_for_status().json()
            assert result["revision"] == body["history"]["revision"]
            assert result["freshness"]["last_closed_candle_at"] == hour - 3600
            assert result["source"] == "MT5" and result["prediction"]["probabilities"] is None
            assert client.get("/v1/backtest/XAUUSD/H1/2/55", headers=headers).status_code == 503
            assert client.get("/api/health", headers=headers).status_code == 404
            assert client.post("/api/mt5/ingest", headers=headers).status_code == 404
            with sqlite3.connect(db) as conn:
                row = conn.execute("SELECT source,time,broker_symbol FROM market_bars ORDER BY time DESC").fetchone()
                assert row == ("MT5", hour-3600, "GOLD#")
            quotes.write_text(json.dumps(dict(header, state="disconnected", pairs={})))
            time.sleep(3)
            assert client.get(url, headers=headers).json()["state"] == "disconnected"
        print(args[0], "passed")
    finally:
        os.kill(pid, signal.SIGINT)
        os.waitpid(pid, 0)
        os.close(master)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        terminal_smoke(Path(tmp))
        ui_smoke(Path(tmp))
        smoke(Path(tmp), "http://127.0.0.1:5173", "reader")
        remote = "https://fixture.vercel.app"
        smoke(Path(tmp), remote, "remote-reader", remote)
