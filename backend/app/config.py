"""Configuration and broker-accurate specifications for VektorFX.

Only the five requested USD-quoted instruments are tracked and analyzed:
AUDUSD, EURUSD, GBPUSD, NZDUSD, XAUUSD.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Dict, List


@dataclass(frozen=True)
class PairSpec:
    symbol: str
    display_name: str
    category: str
    base_currency: str
    quote_currency: str
    digits: int
    pip_size: float
    point_size: float
    tick_size: float
    contract_size: float
    volume_min: float
    volume_max: float
    volume_step: float
    base_price: float
    base_spread_pips: float
    default_slippage_pips: float
    commission_per_lot_rt: float
    base_volatility_h1: float
    yahoo_ticker: str
    yahoo_is_proxy: bool
    yahoo_proxy_note: str
    accent: str
    description: str


# Exact 5 pairs requested — do not add extra pairs.
PAIRS: List[str] = ["AUDUSD", "EURUSD", "GBPUSD", "NZDUSD", "XAUUSD"]

PAIR_SPECS: Dict[str, PairSpec] = {
    "AUDUSD": PairSpec(
        symbol="AUDUSD",
        display_name="AUD / USD",
        category="Major FX",
        base_currency="AUD",
        quote_currency="USD",
        digits=5,
        pip_size=0.0001,
        point_size=0.00001,
        tick_size=0.00001,
        contract_size=100_000.0,
        volume_min=0.01,
        volume_max=100.0,
        volume_step=0.01,
        base_price=0.66420,
        base_spread_pips=0.9,
        default_slippage_pips=0.2,
        commission_per_lot_rt=0.0,
        base_volatility_h1=0.00145,
        yahoo_ticker="AUDUSD=X",
        yahoo_is_proxy=True,
        yahoo_proxy_note="Delayed third-party Yahoo Finance FX feed (not broker bid/ask).",
        accent="#38BDF8",
        description="Australian Dollar vs US Dollar",
    ),
    "EURUSD": PairSpec(
        symbol="EURUSD",
        display_name="EUR / USD",
        category="Major FX",
        base_currency="EUR",
        quote_currency="USD",
        digits=5,
        pip_size=0.0001,
        point_size=0.00001,
        tick_size=0.00001,
        contract_size=100_000.0,
        volume_min=0.01,
        volume_max=100.0,
        volume_step=0.01,
        base_price=1.08450,
        base_spread_pips=0.6,
        default_slippage_pips=0.2,
        commission_per_lot_rt=0.0,
        base_volatility_h1=0.00130,
        yahoo_ticker="EURUSD=X",
        yahoo_is_proxy=True,
        yahoo_proxy_note="Delayed third-party Yahoo Finance FX feed (not broker bid/ask).",
        accent="#6366F1",
        description="Euro vs US Dollar",
    ),
    "GBPUSD": PairSpec(
        symbol="GBPUSD",
        display_name="GBP / USD",
        category="Major FX",
        base_currency="GBP",
        quote_currency="USD",
        digits=5,
        pip_size=0.0001,
        point_size=0.00001,
        tick_size=0.00001,
        contract_size=100_000.0,
        volume_min=0.01,
        volume_max=100.0,
        volume_step=0.01,
        base_price=1.27380,
        base_spread_pips=0.9,
        default_slippage_pips=0.2,
        commission_per_lot_rt=0.0,
        base_volatility_h1=0.00175,
        yahoo_ticker="GBPUSD=X",
        yahoo_is_proxy=True,
        yahoo_proxy_note="Delayed third-party Yahoo Finance FX feed (not broker bid/ask).",
        accent="#10B981",
        description="British Pound vs US Dollar",
    ),
    "NZDUSD": PairSpec(
        symbol="NZDUSD",
        display_name="NZD / USD",
        category="Major FX",
        base_currency="NZD",
        quote_currency="USD",
        digits=5,
        pip_size=0.0001,
        point_size=0.00001,
        tick_size=0.00001,
        contract_size=100_000.0,
        volume_min=0.01,
        volume_max=100.0,
        volume_step=0.01,
        base_price=0.60840,
        base_spread_pips=1.1,
        default_slippage_pips=0.2,
        commission_per_lot_rt=0.0,
        base_volatility_h1=0.00150,
        yahoo_ticker="NZDUSD=X",
        yahoo_is_proxy=True,
        yahoo_proxy_note="Delayed third-party Yahoo Finance FX feed (not broker bid/ask).",
        accent="#A78BFA",
        description="New Zealand Dollar vs US Dollar",
    ),
    "XAUUSD": PairSpec(
        symbol="XAUUSD",
        display_name="XAU / USD",
        category="Spot Gold",
        base_currency="XAU",
        quote_currency="USD",
        digits=2,
        pip_size=0.10,
        point_size=0.01,
        tick_size=0.01,
        contract_size=100.0,
        volume_min=0.01,
        volume_max=50.0,
        volume_step=0.01,
        base_price=2648.50,
        base_spread_pips=1.8,
        default_slippage_pips=0.5,
        commission_per_lot_rt=0.0,
        base_volatility_h1=0.00320,
        # IMPORTANT: Yahoo Finance has no reliable spot XAUUSD intraday ticker.
        # GC=F is COMEX Gold Futures — NEVER label it as spot XAUUSD.
        yahoo_ticker="GC=F",
        yahoo_is_proxy=True,
        yahoo_proxy_note="COMEX Gold Futures proxy (GC=F), NOT spot XAUUSD. Basis and hours differ from broker spot gold.",
        accent="#F59E0B",
        description="Gold Spot vs US Dollar",
    ),
}

TIMEFRAMES: List[str] = ["M5", "M15", "H1", "H4", "D1"]

TIMEFRAME_SECONDS: Dict[str, int] = {
    "M5": 300,
    "M15": 900,
    "H1": 3600,
    "H4": 14400,
    "D1": 86400,
}

YAHOO_TIMEFRAME_MAP: Dict[str, Dict[str, str]] = {
    "M5": {"interval": "5m", "period": "5d"},
    "M15": {"interval": "15m", "period": "30d"},
    "H1": {"interval": "60m", "period": "180d"},
    "H4": {"interval": "60m", "period": "365d"},  # resampled to 4H
    "D1": {"interval": "1d", "period": "5y"},
}

# Common broker symbol aliases (prefixes/suffixes vary across MT5 brokers)
DEFAULT_SYMBOL_SUFFIXES: List[str] = ["", "m", ".m", ".r", ".a", "pro", ".pro", "#", ".i", "micro", "_i"]

DATA_DIR = os.path.abspath(
    os.environ.get("VEKTORFX_DATA_DIR", os.path.join(os.path.dirname(__file__), "..", "..", "data"))
)
MT5_BRIDGE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "mt5_bridge"))
DB_PATH = os.environ.get("VEKTORFX_DB_PATH", os.path.join(DATA_DIR, "vektorfx.db"))

STALE_QUOTE_SEC = int(os.environ.get("VEKTORFX_STALE_QUOTE_SEC", "45"))
STALE_BAR_MULT = int(os.environ.get("VEKTORFX_STALE_BAR_MULT", "3"))
MAX_CSV_BYTES = int(os.environ.get("VEKTORFX_MAX_CSV_BYTES", str(5 * 1024 * 1024)))
MAX_INGEST_BARS_PER_SET = int(os.environ.get("VEKTORFX_MAX_INGEST_BARS", "2500"))
MAX_INGEST_TICKS = int(os.environ.get("VEKTORFX_MAX_INGEST_TICKS", "50"))
