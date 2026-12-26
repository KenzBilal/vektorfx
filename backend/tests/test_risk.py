from __future__ import annotations

import math

import pytest

from app.config import PAIR_SPECS
from app.risk import calculate_position_size, floor_to_step


def test_floor_to_step_handles_fp_noise() -> None:
    assert floor_to_step(0.3, 0.01) == 0.30
    assert floor_to_step(0.299, 0.01) == 0.29
    assert floor_to_step(0.009, 0.01) == 0.0
    assert floor_to_step(1.27, 0.05) == 1.25


def test_gold_regression_100_cap_01pct_risk_2198_pip_stop_refused() -> None:
    """Critical regression: $100 capital, 0.1% risk ($0.10 budget), XAUUSD 219.8-pip stop."""
    res = calculate_position_size(
        symbol="XAUUSD",
        balance=100.0,
        risk_pct=0.1,
        stop_pips=219.8,
        account_currency="USD",
    )
    assert res.allowed is False
    assert res.recommended_lots == 0.0
    assert res.actual_estimated_loss == 0.0
    assert math.isclose(res.risk_budget, 0.10, abs_tol=1e-6)
    # 0.01 lot * 219.8 pips * $0.10/pip = $21.98 BEFORE spread/slippage
    assert res.min_lot_estimated_loss >= 21.98
    assert res.reason is not None and "refused" in res.reason.lower()


def test_fx_position_sizing_floors_down_and_includes_costs() -> None:
    res = calculate_position_size(
        symbol="EURUSD",
        balance=10_000.0,
        risk_pct=1.0,
        stop_pips=20.0,
        spread_pips=1.0,
        slippage_pips=0.5,
        commission_per_lot_rt=7.0,
    )
    assert res.allowed is True
    # Pip val = $10/lot. Loss/lot = (20 + 1.0 + 0.5)*10 + 7 = $222
    assert math.isclose(res.loss_per_lot, 222.0, abs_tol=1e-6)
    # Raw = 100 / 222 = 0.45045 -> floor to 0.01 = 0.45
    assert res.recommended_lots == 0.45
    assert res.actual_estimated_loss <= res.risk_budget + 1e-9
    assert math.isclose(res.actual_estimated_loss, 0.45 * 222.0, abs_tol=1e-4)


def test_non_usd_account_requires_conversion_rate() -> None:
    missing = calculate_position_size(
        symbol="EURUSD",
        balance=10_000.0,
        risk_pct=1.0,
        stop_pips=20.0,
        account_currency="EUR",
    )
    assert missing.allowed is False
    assert missing.recommended_lots == 0.0
    assert "conversion rate" in (missing.reason or "").lower()

    with_fx = calculate_position_size(
        symbol="EURUSD",
        balance=10_000.0,
        risk_pct=1.0,
        stop_pips=20.0,
        account_currency="EUR",
        conversion_rate_quote_to_account=0.92,
    )
    assert with_fx.allowed is True
    assert math.isclose(with_fx.pip_value_per_lot, 9.2, abs_tol=1e-6)
    assert with_fx.actual_estimated_loss <= 100.0 + 1e-9


def test_volume_max_cap_enforced() -> None:
    spec = PAIR_SPECS["XAUUSD"]
    res = calculate_position_size(
        symbol="XAUUSD",
        balance=5_000_000.0,
        risk_pct=5.0,
        stop_pips=5.0,
    )
    assert res.allowed is True
    assert res.recommended_lots == spec.volume_max
    assert res.reason is not None and "maximum volume" in res.reason.lower()
