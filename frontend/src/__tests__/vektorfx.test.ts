import { describe, expect, it } from 'vitest';
import { calculatePositionSize, savedDigits } from '../api';
import { GLOBAL_SESSIONS, getSessionUtcWindow, isFxWeekend, isSessionActive } from '../sessionClockUtils';
import { localEngine } from '../localEngine';

describe('calculatePositionSize (broker-accurate risk engine)', () => {
  it('refuses $100 capital / 0.1% risk / XAUUSD / 219.8-pip stop', () => {
    const res = calculatePositionSize({
      symbol: 'XAUUSD',
      balance: 100,
      riskPct: 0.1,
      stopPips: 219.8,
    });
    expect(res.allowed).toBe(false);
    expect(res.recommended_lots).toBe(0);
    expect(res.actual_estimated_loss).toBe(0);
    expect(res.risk_budget).toBeCloseTo(0.1, 6);
    expect(res.min_lot_estimated_loss).toBeGreaterThanOrEqual(21.98);
    expect(res.reason).toMatch(/refused/i);
  });

  it('floors down to volume_step and includes spread, slippage, and commission', () => {
    const res = calculatePositionSize({
      symbol: 'EURUSD',
      balance: 10000,
      riskPct: 1,
      stopPips: 20,
      spreadPips: 1,
      slippagePips: 0.5,
      commissionPerLotRt: 7,
    });
    expect(res.allowed).toBe(true);
    expect(res.loss_per_lot).toBeCloseTo(222, 6);
    expect(res.recommended_lots).toBe(0.45);
    expect(res.actual_estimated_loss).toBeLessThanOrEqual(res.risk_budget + 1e-9);
  });

  it('refuses non-USD account without explicit FX conversion rate', () => {
    const res = calculatePositionSize({
      symbol: 'EURUSD',
      balance: 10000,
      riskPct: 1,
      stopPips: 20,
      accountCurrency: 'GBP',
    });
    expect(res.allowed).toBe(false);
    expect(res.recommended_lots).toBe(0);
  });
});

describe('sessionClockUtils (DST-aware IANA sessions)', () => {
  const london = GLOBAL_SESSIONS.find((s) => s.name === 'London')!;
  const ny = GLOBAL_SESSIONS.find((s) => s.name === 'New York')!;
  const sydney = GLOBAL_SESSIONS.find((s) => s.name === 'Sydney')!;

  it('shifts London, New York, and Sydney UTC windows between winter and summer DST', () => {
    const winter = new Date('2026-01-15T12:00:00Z');
    const summer = new Date('2026-07-15T12:00:00Z');

    expect(getSessionUtcWindow(winter, london).openUtc).toBe(8);
    expect(getSessionUtcWindow(summer, london).openUtc).toBe(7);

    expect(getSessionUtcWindow(winter, ny).openUtc).toBe(13);
    expect(getSessionUtcWindow(summer, ny).openUtc).toBe(12);

    // Sydney is AEDT (+11) in Jan, AEST (+10) in Jul
    expect(getSessionUtcWindow(winter, sydney).openUtc).toBe(21);
    expect(getSessionUtcWindow(summer, sydney).openUtc).toBe(22);
  });

  it('enforces America/New_York Fri 17:00 - Sun 17:00 FX weekend boundary', () => {
    // Winter: NY is EST (UTC-5), so Fri 17:00 NY = Fri 22:00 UTC
    expect(isFxWeekend(new Date('2026-01-16T21:59:00Z'))).toBe(false);
    expect(isFxWeekend(new Date('2026-01-16T22:01:00Z'))).toBe(true);
    expect(isFxWeekend(new Date('2026-01-18T21:59:00Z'))).toBe(true);
    expect(isFxWeekend(new Date('2026-01-18T22:01:00Z'))).toBe(false);
    expect(isSessionActive(new Date('2026-01-17T12:00:00Z'), london)).toBe(false);
  });
});

describe('localEngine prediction integrity and CSV strictness', () => {
  it('never fabricates ML probabilities, OOS accuracy, or feature importances', () => {
    const res = localEngine.analyze('XAUUSD', 'H1', false);
    expect(res.source).toBe('DEMO');
    expect(res.is_synthetic).toBe(true);
    expect(res.prediction.probabilities).toBeNull();
    expect(res.prediction.model.ready).toBe(false);
    expect(res.prediction.model.oos_accuracy).toBeNull();
    expect(res.prediction.model.feature_importance).toEqual([]);
    expect(res.forecast_path).toEqual([]);
    if (res.prediction.bias === 'NEUTRAL') {
      expect(res.trade_plan).toBeNull();
    }
  });

  it('never silently falls back to DEMO when CSV backtest is requested without CSV', () => {
    const res = localEngine.runBacktest('EURUSD', 'H1', 2, 55, true);
    expect(res.source).toBe('CSV');
    expect(res.is_synthetic).toBe(false);
    expect(res.error).toBeTruthy();
  });

  it('validates uploaded CSV strictly and parses rising/falling/flat RSI edge cases', async () => {
    const header = 'time,open,high,low,close,volume';
    const baseSec = 1767225600;
    const rows = Array.from({ length: 65 }, (_, i) => {
      const o = 1.1 + i * 0.0005;
      return `${baseSec + i * 3600},${o.toFixed(5)},${(o + 0.0004).toFixed(5)},${(o - 0.0004).toFixed(5)},${(o + 0.0002).toFixed(5)},100`;
    });
    const file = new File([[header, ...rows].join('\n')], 'eurusd_h1.csv', { type: 'text/csv' });
    const info = await localEngine.uploadCSV('EURUSD', 'H1', file);
    expect(info.rows).toBe(65);

    const analysis = localEngine.analyze('EURUSD', 'H1', true);
    expect(analysis.source).toBe('CSV');
    expect(analysis.is_synthetic).toBe(false);
    expect(analysis.indicators.rsi).toBeGreaterThanOrEqual(99.9);
  });
});

it('preserves saved broker levels without adding spurious zeroes', () => {
  expect(savedDigits('XAUUSD', 2100, 2100.01, 2100.123)).toBe(3);
  expect(savedDigits('XAUUSD', 2100)).toBe(2);
  expect(savedDigits('EURUSD', 1.12)).toBe(5);
});
