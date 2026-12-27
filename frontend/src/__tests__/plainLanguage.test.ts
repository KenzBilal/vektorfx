import { describe, expect, it } from 'vitest';
import {
  buildPlainExplanation,
  deriveMarketStatus,
  hasCurrentPlan,
  getDecisionVerdict,
  getMethodLabel,
  getSetupLifecycle,
} from '../plainLanguage';
import { localEngine } from '../localEngine';

describe('plainLanguage decision helpers', () => {
  it('never shows BUY or SELL when market is closed, stale, or disconnected', () => {
    const analysis = localEngine.analyze('XAUUSD', 'H1');
    // Force directional setup to verify status gate always blocks it
    analysis.prediction.side = 'BUY';
    analysis.trade_plan = {
      side: 'BUY',
      entry: 2650,
      entry_zone: [2649, 2651],
      sl: 2630,
      tp1: 2680,
      tp2: 2700,
      tp3: 2720,
      risk_pips: 200,
      tp1_pips: 300,
      tp2_pips: 500,
      tp3_pips: 700,
      rr_tp1: 1.5,
      rr_tp2: 2.5,
      rr_tp3: 3.5,
      invalidation: 2630,
    };

    analysis.price = 2650;
    analysis.source = 'MT5';
    analysis.is_synthetic = false;
    analysis.prediction.bias = 'BUY';
    const live = deriveMarketStatus({ source: 'MT5', isLive: true });
    expect(getDecisionVerdict(analysis, live)).toBe('BUY');
    expect(hasCurrentPlan(analysis, live, 2650)).toBe(true);
    for (const price of [2630, 2680, NaN, undefined]) expect(hasCurrentPlan(analysis, live, price)).toBe(false);
    expect(getDecisionVerdict({ ...analysis, price: 2651 }, live)).toBe('NO_TRADE');
    for (const patch of [{ side: 'SELL' as const }, { sl: 2652 }, { tp1: NaN }, { risk_pips: 0 }]) {
      expect(getDecisionVerdict({ ...analysis, trade_plan: { ...analysis.trade_plan, ...patch } }, live)).toBe('NO_TRADE');
    }
    analysis.prediction.model.ready = true;
    analysis.prediction.probabilities = { up: 1, down: 99, flat: 0 };
    expect(buildPlainExplanation(analysis, live, 'BUY')).not.toMatch(/model lean/i);

    const closed = deriveMarketStatus({ source: 'MT5', isLive: false, marketClosed: true });
    expect(getDecisionVerdict(analysis, closed)).toBe('NO_TRADE');
    expect(getSetupLifecycle(analysis, closed, 'NO_TRADE')).toBe('Market closed');
    expect(buildPlainExplanation(analysis, closed, 'NO_TRADE')).toMatch(/closed/i);

    const stale = deriveMarketStatus({ source: 'MT5', isLive: false, isStale: true });
    expect(getDecisionVerdict(analysis, stale)).toBe('NO_TRADE');
    expect(getSetupLifecycle(analysis, stale, 'NO_TRADE')).toBe('Outdated snapshot');

    const offline = deriveMarketStatus({ source: 'UNAVAILABLE', hasError: true });
    expect(getDecisionVerdict(analysis, offline)).toBe('NO_TRADE');
    expect(getSetupLifecycle(analysis, offline, 'NO_TRADE')).toBe('Connection needed');
  });

  it('clearly distinguishes live MT5, demo data, and model vs indicator-only analysis', () => {
    const live = deriveMarketStatus({ source: 'MT5', isLive: true, isSynthetic: false });
    expect(live.label).toBe('Live MT5');
    expect(live.canTradeDecision).toBe(true);

    const demo = deriveMarketStatus({ source: 'DEMO', isSynthetic: true });
    expect(demo.label).toBe('Demo data');
    expect(demo.detail).toMatch(/not live broker data/i);

    const analysis = localEngine.analyze('EURUSD', 'H1');
    expect(getMethodLabel(analysis)).toEqual({ label: 'Indicators only', isModelBased: false });
    analysis.prediction.model.ready = true;
    analysis.prediction.probabilities = { up: 55, flat: 25, down: 20 };
    expect(getMethodLabel(analysis)).toEqual({ label: 'Model + indicators', isModelBased: true });
  });

  it('returns NO_TRADE when trade_plan is null even if side were set', () => {
    const analysis = localEngine.analyze('EURUSD', 'H1');
    analysis.trade_plan = null;
    const live = deriveMarketStatus({ source: 'MT5', isLive: true });
    expect(getDecisionVerdict(analysis, live)).toBe('NO_TRADE');
  });
});

it('keeps historical, delayed and simulated sources distinct from live setups', () => {
  for (const source of ['CSV', 'MARKET']) {
    const status = deriveMarketStatus({ source, marketClosed: true });
    expect(status.kind).toBe(source === 'CSV' ? 'csv' : 'delayed');
    expect(status.canTradeDecision).toBe(false);
  }
  expect(deriveMarketStatus({ source: 'DEMO', marketClosed: true }).kind).toBe('demo');
  expect(deriveMarketStatus({ source: 'MT5', isLive: true, isSynthetic: true }).canTradeDecision).toBe(false);
});
