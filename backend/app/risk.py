"""Broker-accurate FX / XAUUSD position sizing & risk calculator.

Never clamps UP to volume_min when doing so exceeds the user's risk budget.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Dict, Optional

from .config import PAIR_SPECS, PairSpec


@dataclass(frozen=True)
class RiskResult:
    allowed: bool
    symbol: str
    account_currency: str
    quote_currency: str
    balance: float
    risk_pct: float
    risk_budget: float
    stop_pips: float
    spread_pips: float
    slippage_pips: float
    commission_per_lot_rt: float
    conversion_rate_quote_to_account: float
    pip_value_per_lot: float
    cost_per_lot: float
    loss_per_lot: float
    raw_lots: float
    recommended_lots: float
    volume_min: float
    volume_max: float
    volume_step: float
    min_lot_estimated_loss: float
    actual_estimated_loss: float
    actual_risk_pct: float
    reason: Optional[str] = None

    def to_dict(self) -> Dict[str, object]:
        return {
            "allowed": self.allowed,
            "symbol": self.symbol,
            "account_currency": self.account_currency,
            "quote_currency": self.quote_currency,
            "balance": round(self.balance, 2),
            "risk_pct": round(self.risk_pct, 4),
            "risk_budget": round(self.risk_budget, 4),
            "stop_pips": round(self.stop_pips, 2),
            "spread_pips": round(self.spread_pips, 2),
            "slippage_pips": round(self.slippage_pips, 2),
            "commission_per_lot_rt": round(self.commission_per_lot_rt, 2),
            "conversion_rate_quote_to_account": self.conversion_rate_quote_to_account,
            "pip_value_per_lot": round(self.pip_value_per_lot, 4),
            "cost_per_lot": round(self.cost_per_lot, 4),
            "loss_per_lot": round(self.loss_per_lot, 4),
            "raw_lots": round(self.raw_lots, 6),
            "recommended_lots": self.recommended_lots,
            "volume_min": self.volume_min,
            "volume_max": self.volume_max,
            "volume_step": self.volume_step,
            "min_lot_estimated_loss": round(self.min_lot_estimated_loss, 4),
            "actual_estimated_loss": round(self.actual_estimated_loss, 4),
            "actual_risk_pct": round(self.actual_risk_pct, 4),
            "reason": self.reason,
        }


def floor_to_step(value: float, step: float) -> float:
    if step <= 0 or value <= 0:
        return 0.0
    # Avoid floating point representation surprises like 0.29999999999999999 / 0.01
    steps = math.floor((value + 1e-12) / step)
    rounded = steps * step
    decimals = max(0, -int(math.floor(math.log10(step)))) if step < 1 else 0
    return round(rounded, decimals)


def calculate_position_size(
    *,
    symbol: str,
    balance: float,
    risk_pct: float,
    stop_pips: float,
    account_currency: str = "USD",
    conversion_rate_quote_to_account: Optional[float] = None,
    spread_pips: Optional[float] = None,
    slippage_pips: Optional[float] = None,
    commission_per_lot_rt: Optional[float] = None,
    spec_override: Optional[PairSpec] = None,
) -> RiskResult:
    """Computes risk-capped lot size using broker contract/tick/volume rules + trading costs."""
    sym = symbol.upper().strip()
    spec = spec_override or PAIR_SPECS[sym]
    acct_ccy = account_currency.upper().strip() or "USD"
    quote_ccy = spec.quote_currency.upper()

    if conversion_rate_quote_to_account is None:
        if acct_ccy == quote_ccy:
            conv = 1.0
        else:
            return RiskResult(
                allowed=False,
                symbol=sym,
                account_currency=acct_ccy,
                quote_currency=quote_ccy,
                balance=balance,
                risk_pct=risk_pct,
                risk_budget=max(0.0, balance * (risk_pct / 100.0)),
                stop_pips=stop_pips,
                spread_pips=0.0,
                slippage_pips=0.0,
                commission_per_lot_rt=0.0,
                conversion_rate_quote_to_account=0.0,
                pip_value_per_lot=0.0,
                cost_per_lot=0.0,
                loss_per_lot=0.0,
                raw_lots=0.0,
                recommended_lots=0.0,
                volume_min=spec.volume_min,
                volume_max=spec.volume_max,
                volume_step=spec.volume_step,
                min_lot_estimated_loss=0.0,
                actual_estimated_loss=0.0,
                actual_risk_pct=0.0,
                reason=f"Missing FX conversion rate from {quote_ccy} to account currency {acct_ccy}.",
            )
    else:
        conv = float(conversion_rate_quote_to_account)

    if not all(math.isfinite(x) for x in (balance, risk_pct, stop_pips, conv)):
        raise ValueError("All risk inputs must be finite numbers.")
    if balance <= 0 or risk_pct <= 0 or stop_pips <= 0 or conv <= 0:
        return RiskResult(
            allowed=False,
            symbol=sym,
            account_currency=acct_ccy,
            quote_currency=quote_ccy,
            balance=balance,
            risk_pct=risk_pct,
            risk_budget=0.0,
            stop_pips=stop_pips,
            spread_pips=0.0,
            slippage_pips=0.0,
            commission_per_lot_rt=0.0,
            conversion_rate_quote_to_account=conv,
            pip_value_per_lot=0.0,
            cost_per_lot=0.0,
            loss_per_lot=0.0,
            raw_lots=0.0,
            recommended_lots=0.0,
            volume_min=spec.volume_min,
            volume_max=spec.volume_max,
            volume_step=spec.volume_step,
            min_lot_estimated_loss=0.0,
            actual_estimated_loss=0.0,
            actual_risk_pct=0.0,
            reason="Balance, risk %, stop pips, and conversion rate must all be positive.",
        )

    eff_spread = spec.base_spread_pips if spread_pips is None else max(0.0, float(spread_pips))
    eff_slip = spec.default_slippage_pips if slippage_pips is None else max(0.0, float(slippage_pips))
    eff_comm = spec.commission_per_lot_rt if commission_per_lot_rt is None else max(0.0, float(commission_per_lot_rt))

    # Pip value per 1.00 lot derived strictly from contract_size * pip_size (tick_value / tick_size * pip_size)
    ticks_per_pip = spec.pip_size / spec.tick_size
    tick_value_quote = spec.contract_size * spec.tick_size
    pip_value_per_lot = tick_value_quote * ticks_per_pip * conv

    # Full round-trip trading cost per lot: spread + slippage + commission
    cost_per_lot = (eff_spread + eff_slip) * pip_value_per_lot + eff_comm
    stop_loss_per_lot = stop_pips * pip_value_per_lot
    loss_per_lot = stop_loss_per_lot + cost_per_lot

    risk_budget = balance * (risk_pct / 100.0)
    raw_lots = risk_budget / loss_per_lot if loss_per_lot > 0 else 0.0
    min_lot_loss = spec.volume_min * loss_per_lot
    floored = floor_to_step(raw_lots, spec.volume_step)

    if floored < spec.volume_min:
        return RiskResult(
            allowed=False,
            symbol=sym,
            account_currency=acct_ccy,
            quote_currency=quote_ccy,
            balance=balance,
            risk_pct=risk_pct,
            risk_budget=risk_budget,
            stop_pips=stop_pips,
            spread_pips=eff_spread,
            slippage_pips=eff_slip,
            commission_per_lot_rt=eff_comm,
            conversion_rate_quote_to_account=conv,
            pip_value_per_lot=pip_value_per_lot,
            cost_per_lot=cost_per_lot,
            loss_per_lot=loss_per_lot,
            raw_lots=raw_lots,
            recommended_lots=0.0,
            volume_min=spec.volume_min,
            volume_max=spec.volume_max,
            volume_step=spec.volume_step,
            min_lot_estimated_loss=min_lot_loss,
            actual_estimated_loss=0.0,
            actual_risk_pct=0.0,
            reason=(
                f"Trade refused: minimum lot ({spec.volume_min}) risks "
                f"{acct_ccy} {min_lot_loss:.2f} (incl. costs), exceeding your "
                f"{acct_ccy} {risk_budget:.2f} risk budget ({risk_pct:.2f}% of {acct_ccy} {balance:.2f})."
            ),
        )

    capped_lots = min(floored, spec.volume_max)
    actual_loss = capped_lots * loss_per_lot
    actual_pct = (actual_loss / balance) * 100.0

    reason = None
    if floored > spec.volume_max:
        reason = f"Size capped at broker maximum volume ({spec.volume_max} lots)."

    return RiskResult(
        allowed=True,
        symbol=sym,
        account_currency=acct_ccy,
        quote_currency=quote_ccy,
        balance=balance,
        risk_pct=risk_pct,
        risk_budget=risk_budget,
        stop_pips=stop_pips,
        spread_pips=eff_spread,
        slippage_pips=eff_slip,
        commission_per_lot_rt=eff_comm,
        conversion_rate_quote_to_account=conv,
        pip_value_per_lot=pip_value_per_lot,
        cost_per_lot=cost_per_lot,
        loss_per_lot=loss_per_lot,
        raw_lots=raw_lots,
        recommended_lots=capped_lots,
        volume_min=spec.volume_min,
        volume_max=spec.volume_max,
        volume_step=spec.volume_step,
        min_lot_estimated_loss=min_lot_loss,
        actual_estimated_loss=actual_loss,
        actual_risk_pct=actual_pct,
        reason=reason,
    )
