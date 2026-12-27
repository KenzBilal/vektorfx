"""Exercise the Python exporter with a fake terminal and in-memory transport."""

import runpy
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest


@pytest.fixture
def connector(monkeypatch):
    mt5 = Mock()
    monkeypatch.setitem(sys.modules, "MetaTrader5", mt5)
    script = Path(__file__).parents[2] / "mt5_bridge/mt5_windows_connector.py"
    return mt5, runpy.run_path(str(script))


def test_explicit_gold_alias_is_scoped_and_does_not_fall_back(connector):
    mt5, module = connector
    mt5.symbol_select.side_effect = lambda alias, _: alias in ("GOLD#", "EURUSD", "XAUUSD")
    resolve = module["resolve_symbol"]
    assert resolve("XAUUSD", "", "GOLD#") == "GOLD#"
    assert resolve("XAUUSD", "", "missing") is None
    assert resolve("EURUSD", "", "GOLD#") == "EURUSD"


def test_verified_history_filters_drift_and_old_offset_and_preserves_tick_age(connector, monkeypatch):
    mt5, module = connector
    now = 1800000000
    monkeypatch.setattr("time.time", lambda: now)
    client = Mock()
    client.post.return_value.status_code = 200
    symbols = {"XAUUSD": "GOLD#"}
    mt5.copy_rates_from_pos.return_value = [
        dict(time=now+7200-i*300, open=2100, high=2101, low=2099, close=2100.123, tick_volume=1)
        for i in range(30, 0, -1)
    ] + [dict(time=now+7200-299)]
    module["push_bars"](client, "", {}, symbols, 31, {}, 7200, now-900)
    series, quarter = client.post.call_args.kwargs["json"]["bars_sets"]
    assert quarter["timeframe"] == "M15" and len(quarter["bars"]) == 1
    assert series["timeframe"] == "M5"
    assert [b["time"]-7200 for b in series["bars"]] == [now-900, now-600, now-300]
    mt5.symbol_info.return_value.digits = 3
    mt5.symbol_info_tick.return_value = SimpleNamespace(time=now-7200, bid=2100.123, ask=2100.234)
    module["push_ticks"](client, "", {}, symbols, {}, 0)
    tick, = client.post.call_args.kwargs["json"]["ticks"]
    assert tick["digits"] == 3 and tick["time"] == now-7200 and tick["server_utc_offset_sec"] == 0
