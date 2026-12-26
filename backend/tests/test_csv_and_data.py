from __future__ import annotations

import pandas as pd
import pytest

from app.config import PAIR_SPECS
from app.market_data import (
    MarketDataHub,
    check_timeframe_cadence,
    is_bar_closed,
    is_fx_market_closed_utc,
    to_unix_seconds,
    validate_ohlcv_rows,
)


def test_to_unix_seconds_pandas3_microsecond_safety() -> None:
    s = pd.Series(["2026-01-01T00:00:00Z", "2026-01-01T01:00:00Z"])
    dt = pd.to_datetime(s, utc=True)
    epoch = to_unix_seconds(dt)
    # 2026-01-01T00:00:00Z == 1767225600 (NOT 1767225!)
    assert int(epoch.iloc[0]) == 1_767_225_600
    assert int(epoch.iloc[1]) == 1_767_229_200


def test_validate_ohlcv_rejects_bad_and_dedups() -> None:
    bad_ohlc = pd.DataFrame(
        {
            "time": [1_767_225_600, 1_767_229_200],
            "open": [1.10, 1.11],
            "high": [1.09, 1.12],  # high < open
            "low": [1.08, 1.10],
            "close": [1.095, 1.115],
            "volume": [10.0, 10.0],
        }
    )
    clean_bad, bad_stats = validate_ohlcv_rows(bad_ohlc, "EURUSD", min_rows=1)
    assert len(clean_bad) == 1
    assert bad_stats["dropped_invalid"] == 1
    with pytest.raises(ValueError):
        validate_ohlcv_rows(bad_ohlc, "EURUSD", min_rows=2)

    dup = pd.DataFrame(
        {
            "time": [1_767_229_200, 1_767_225_600, 1_767_229_200],
            "open": [1.11, 1.10, 1.11],
            "high": [1.12, 1.11, 1.12],
            "low": [1.10, 1.09, 1.10],
            "close": [1.115, 1.105, 1.118],
            "volume": [10.0, 10.0, 15.0],
        }
    )
    clean, stats = validate_ohlcv_rows(dup, "EURUSD", min_rows=2)
    assert len(clean) == 2
    assert stats["dropped_duplicates"] == 1
    assert list(clean["time"]) == [1_767_225_600, 1_767_229_200]
    assert float(clean.iloc[-1]["close"]) == 1.118


def test_cadence_and_market_hours_and_proxy_note() -> None:
    # XAUUSD Yahoo proxy must explicitly warn GC=F futures != spot XAUUSD
    assert PAIR_SPECS["XAUUSD"].yahoo_is_proxy is True
    assert "futures" in (PAIR_SPECS["XAUUSD"].yahoo_proxy_note or "").lower()

    # M5 bars passed as H1 should flag cadence mismatch
    m5 = pd.DataFrame({"time": [1_767_225_600 + i * 300 for i in range(10)]})
    cad = check_timeframe_cadence(m5, "H1")
    assert cad["mismatch"] is True

    # Saturday 12:00 UTC is closed; Wednesday 12:00 UTC is open
    sat_ts = pd.Timestamp("2026-01-03T12:00:00Z").timestamp()
    wed_ts = pd.Timestamp("2026-01-07T12:00:00Z").timestamp()
    assert is_fx_market_closed_utc(sat_ts) is True
    assert is_fx_market_closed_utc(wed_ts) is False
    assert is_bar_closed(1_767_225_600, "H1", now_ts=1_767_225_600 + 3601) is True
    assert is_bar_closed(1_767_225_600, "H1", now_ts=1_767_225_600 + 1800) is False


def test_get_bars_strict_never_silently_falls_back_to_demo(isolated_db, monkeypatch: pytest.MonkeyPatch) -> None:
    hub = MarketDataHub(demo_seed=123, restore_from_db=False)

    # MT5 mode without ingested bars -> returns None (MT5), NOT DEMO
    hub.data_mode = "MT5"
    df, src, fresh = hub.get_bars_strict("EURUSD", "H1")
    assert df is None
    assert src == "MT5"
    assert fresh["is_synthetic"] is False
    assert fresh["error"]

    # CSV mode without uploaded CSV -> returns None (CSV), NOT DEMO
    df_csv, src_csv, fresh_csv = hub.get_bars_strict("EURUSD", "H1", use_csv=True)
    assert df_csv is None
    assert src_csv == "CSV"
    assert fresh_csv["is_synthetic"] is False

    # MARKET mode when upstream fails -> returns None (MARKET), NOT DEMO
    hub.data_mode = "MARKET"
    monkeypatch.setattr(hub, "_fetch_market_feed", lambda s, t: None)
    df_mkt, src_mkt, fresh_mkt = hub.get_bars_strict("EURUSD", "H1")
    assert df_mkt is None
    assert src_mkt == "MARKET"
    assert fresh_mkt["is_synthetic"] is False


def test_csv_ingest_mt5_format_and_sqlite_persistence(isolated_db) -> None:
    lines = ["<DATE>\t<TIME>\t<OPEN>\t<HIGH>\t<LOW>\t<CLOSE>\t<TICKVOL>"]
    base = pd.Timestamp("2026-01-05T00:00:00Z")
    for i in range(60):
        ts = base + pd.Timedelta(hours=i)
        o = 1.1000 + i * 0.0001
        lines.append(f"{ts.strftime('%Y.%m.%d')}\t{ts.strftime('%H:%M:%S')}\t{o:.5f}\t{o+0.0005:.5f}\t{o-0.0005:.5f}\t{o+0.0002:.5f}\t120")
    raw = "\n".join(lines).encode("utf-8")

    hub1 = MarketDataHub(demo_seed=1, restore_from_db=False)
    info = hub1.ingest_csv("EURUSD", "H1", raw)
    assert info["rows"] == 60
    assert info["first_time"] == int(base.timestamp())

    # Empty CSV rejected
    with pytest.raises(ValueError):
        hub1.ingest_csv("EURUSD", "H1", b"")

    # Reload into fresh hub -> persisted CSV bars restored from SQLite
    hub2 = MarketDataHub(demo_seed=2, restore_from_db=True)
    df2 = hub2.get_csv_bars("EURUSD", "H1")
    assert df2 is not None and len(df2) == 60
    assert int(df2.iloc[0]["time"]) == int(base.timestamp())


def test_mt5_server_utc_offset_normalization(isolated_db) -> None:
    hub = MarketDataHub(demo_seed=9, restore_from_db=False)
    hub.data_mode = "MT5"
    raw_server_ts = 1_767_236_400  # e.g. UTC+3 broker clock
    bars = [
        {
            "time": raw_server_ts + i * 3600,
            "open": 1.10,
            "high": 1.11,
            "low": 1.09,
            "close": 1.105,
            "volume": 50.0,
        }
        for i in range(5)
    ]
    res = hub.ingest_mt5_bars(
        "EURUSD",
        "H1",
        bars,
        meta={"broker_symbol": "EURUSDm", "server_utc_offset_sec": 10800},
    )
    assert res["ingested"] == 5
    df, src, fresh = hub.get_bars_strict("EURUSD", "H1")
    assert src == "MT5"
    assert df is not None
    assert int(df.iloc[0]["time"]) == raw_server_ts - 10800
    assert fresh["broker_symbol"] == "EURUSDm"


def test_demo_hub_uses_independent_default_seeds(isolated_db) -> None:
    h1 = MarketDataHub(restore_from_db=False)
    h2 = MarketDataHub(restore_from_db=False)
    assert h1._demo_seed != h2._demo_seed
