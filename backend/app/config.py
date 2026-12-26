"""Configuration and specifications for VektorFX.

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
    digits: int
    pip_size: float
    point_size: float
    contract_size: float
    base_price: float
    base_spread_pips: float
    base_volatility_h1: float
    yahoo_ticker: str
    accent: str
    description: str


# Exact 5 pairs requested by the user — do not add extra pairs.
PAIRS: List[str] = ["AUDUSD", "EURUSD", "GBPUSD", "NZDUSD", "XAUUSD"]

PAIR_SPECS: Dict[str, PairSpec] = {
    "AUDUSD": PairSpec(
        symbol="AUDUSD",
        display_name="AUD / USD",
        category="Major FX",
        digits=5,
        pip_size=0.0001,
        point_size=0.00001,
        contract_size=100_000.0,
        base_price=0.66420,
        base_spread_pips=0.9,
        base_volatility_h1=0.00145,
        yahoo_ticker="AUDUSD=X",
        accent="#38BDF8",
        description="Australian Dollar vs US Dollar",
    ),
    "EURUSD": PairSpec(
        symbol="EURUSD",
        display_name="EUR / USD",
        category="Major FX",
        digits=5,
        pip_size=0.0001,
        point_size=0.00001,
        contract_size=100_000.0,
        base_price=1.08450,
        base_spread_pips=0.6,
        base_volatility_h1=0.00130,
        yahoo_ticker="EURUSD=X",
        accent="#6366F1",
        description="Euro vs US Dollar",
    ),
    "GBPUSD": PairSpec(
        symbol="GBPUSD",
        display_name="GBP / USD",
        category="Major FX",
        digits=5,
        pip_size=0.0001,
        point_size=0.00001,
        contract_size=100_000.0,
        base_price=1.27380,
        base_spread_pips=0.9,
        base_volatility_h1=0.00175,
        yahoo_ticker="GBPUSD=X",
        accent="#10B981",
        description="British Pound vs US Dollar",
    ),
    "NZDUSD": PairSpec(
        symbol="NZDUSD",
        display_name="NZD / USD",
        category="Major FX",
        digits=5,
        pip_size=0.0001,
        point_size=0.00001,
        contract_size=100_000.0,
        base_price=0.60840,
        base_spread_pips=1.1,
        base_volatility_h1=0.00150,
        yahoo_ticker="NZDUSD=X",
        accent="#A78BFA",
        description="New Zealand Dollar vs US Dollar",
    ),
    "XAUUSD": PairSpec(
        symbol="XAUUSD",
        display_name="XAU / USD",
        category="Spot Gold",
        digits=2,
        pip_size=0.10,
        point_size=0.01,
        contract_size=100.0,
        base_price=2648.50,
        base_spread_pips=1.8,
        base_volatility_h1=0.00320,
        yahoo_ticker="GC=F",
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

# Yahoo Finance interval + lookback mapping (used only when public market feed mode is selected).
YAHOO_TIMEFRAME_MAP: Dict[str, Dict[str, str]] = {
    "M5": {"interval": "5m", "period": "5d"},
    "M15": {"interval": "15m", "period": "15d"},
    "H1": {"interval": "60m", "period": "60d"},
    "H4": {"interval": "60m", "period": "90d"},  # resampled to 4H
    "D1": {"interval": "1d", "period": "2y"},
}

DATA_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "data"))
MT5_BRIDGE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "mt5_bridge"))
DB_PATH = os.path.join(DATA_DIR, "vektorfx.db")
DEFAULT_BRIDGE_KEY = os.environ.get("VEKTORFX_API_KEY", "")
