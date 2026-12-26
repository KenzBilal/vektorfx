import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnalyzeView } from '../components/AnalyzeView';
import { BacktestView } from '../components/BacktestView';
import { localEngine } from '../localEngine';
import { marketLive, readAnalysis, readBacktest, type Snapshot } from '../market';

const session = { origin: 'https://reader.invalid', token: 'x'.repeat(43) };

function fixture() {
  const now = Math.floor(Date.now() / 1000);
  const quote = {
    alias: 'GOLD#', digits: 3, bid: 2100, ask: 2100.2, state: 'fresh',
    session: 'open', age_seconds: 0, utc_ms: now * 1000,
  };
  const bars = Array.from({ length: 260 }, (_, i) => ({
    time: now - (260 - i) * 3600, open: 2099, low: 2098, high: 2101, close: 2100, volume: i,
  }));
  const snapshot: Snapshot = {
    as_of: now, exported_at: now, source: 'MT5', transport: 'FILE_COMMON', state: 'connected',
    symbol: 'XAUUSD', timeframe: 'H1', quotes: { XAUUSD: quote },
    history: { revision: 'fixture', exported_at: now, state: 'available', bars },
  };
  const common = {
    source: 'MT5', transport: 'FILE_COMMON', symbol: 'XAUUSD', timeframe: 'H1',
    revision: 'fixture', as_of: now, is_synthetic: false,
    freshness: {
      source: 'MT5', is_live: true, is_delayed: false, is_stale: false, market_closed: false,
      is_synthetic: false, broker_symbol: quote.alias, last_quote_at: now,
      last_closed_candle_at: now - 3600, last_candle_at: now - 3600,
    },
  };
  const analysis = {
    ...common, digits: 3, pip_size: 0.1, price: 2100, bars,
    prediction: { model: { ready: false }, probabilities: null, confidence: 40, pillars: [], thesis: [] },
    indicators: { rsi: 50 }, forecast_path: [],
    smc: { pivots: {}, structure_trend: 'NEUTRAL', sr_zones: [], fvgs: [], order_blocks: [], patterns: [], structure_events: [] },
  };
  const backtest = {
    ...common, rr_target: 2.25, min_confidence: 51, metrics: { total_trades: 0 },
    trades: [], feature_importance: [], equity_curve: [],
  };
  return { snapshot, quote, analysis, backtest };
}

afterEach(() => vi.unstubAllGlobals());

describe('MT5 projection', () => {
  it('only uses the two scoped reader paths with the in-memory bearer', async () => {
    const { snapshot, analysis, backtest } = fixture();
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(analysis)).mockResolvedValueOnce(Response.json(backtest));
    vi.stubGlobal('fetch', fetch);
    expect(await readAnalysis(session, snapshot)).toEqual(analysis);
    expect(await readBacktest(session, snapshot, 2.25, 51)).toEqual(backtest);
    const options = expect.objectContaining({
      headers: { Authorization: 'Bearer ' + session.token }, credentials: 'omit',
      redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
    });
    expect(fetch.mock.calls).toEqual([
      [session.origin + '/v1/analyze/XAUUSD/H1', options],
      [session.origin + '/v1/backtest/XAUUSD/H1/2.25/51', options],
    ]);
  });

  it('does not request research during closed, stale, unknown or disconnected sessions', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { snapshot, quote } = fixture();
    for (const patch of [{ session: 'closed' }, { session: 'unknown' }, { state: 'stale' },
      { utc_ms: quote.utc_ms - 31000 }]) {
      const data = { ...snapshot, quotes: { XAUUSD: { ...quote, ...patch } } };
      expect(marketLive(data)).toBe(false);
      await expect(readAnalysis(session, data)).rejects.toThrow();
      await expect(readBacktest(session, data, 2, 55)).rejects.toThrow();
    }
    expect(marketLive({ ...snapshot, state: 'disconnected' })).toBe(false);
    expect(marketLive({ ...snapshot, history: { ...snapshot.history, state: 'stale' } })).toBe(false);
    await expect(readBacktest(session, snapshot, Infinity, 55)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('fails closed on errors, substituted bars, mismatched parameters and stale results', async () => {
    const { snapshot, analysis, backtest } = fixture();
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    for (const patch of [{ source: 'CSV' }, { is_synthetic: true }, { transport: 'OTHER' },
      { timeframe: 'M5' }, { symbol: 'EURUSD' }, { revision: 'previous' }, { as_of: 0 },
      { freshness: { ...analysis.freshness, is_stale: true } },
      { freshness: { ...analysis.freshness, market_closed: true } }]) {
      fetch.mockResolvedValueOnce(Response.json({ ...analysis, ...patch }));
      await expect(readAnalysis(session, snapshot)).rejects.toThrow();
      fetch.mockResolvedValueOnce(Response.json({ ...backtest, ...patch }));
      await expect(readBacktest(session, snapshot, 2.25, 51)).rejects.toThrow();
    }
    const bars = analysis.bars.map((b, i) => i ? b : { ...b, volume: 100 });
    fetch.mockResolvedValueOnce(Response.json({ ...analysis, bars }));
    await expect(readAnalysis(session, snapshot)).rejects.toThrow();
    fetch.mockResolvedValueOnce(Response.json(backtest));
    await expect(readBacktest(session, snapshot, 2, 55)).rejects.toThrow();
    fetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await expect(readAnalysis(session, snapshot)).rejects.toThrow(/Session rejected/);
  });

  it('renders the graphite research panels without private actions or CSV import', () => {
    const analysis = localEngine.analyze('XAUUSD', 'H1');
    const renderPanel = () => renderToStaticMarkup(
      <AnalyzeView symbol="XAUUSD" timeframe="H1" theme="dark" analysis={analysis}
        mtf={null} signals={[]} analysisError={null} loading={false}
        balance={10000} riskPct={1} onChangeRisk={vi.fn()} onSelectTimeframe={vi.fn()}
        onRefresh={vi.fn()} onNotify={vi.fn()} onOpenConnections={vi.fn()} />
    );
    expect(renderPanel()).not.toContain('Model band');
    analysis.prediction.model.ready = true;
    analysis.prediction.probabilities = { up: 30, flat: 40, down: 30 };
    const panel = renderPanel();
    expect(panel).toContain('Setup &amp; risk');
    expect(panel).toContain('Model band');
    expect(panel).not.toMatch(/Journal|[Aa]lert|Save/);
    const test = renderToStaticMarkup(
      <BacktestView defaultSymbol="XAUUSD" defaultTimeframe="H1" theme="dark" onNotify={vi.fn()}
        reader={{ selectFrame: vi.fn(), selectPair: vi.fn(), run: vi.fn() }} />
    );
    expect(test).toContain('Run test');
    expect(test).not.toMatch(/Import CSV|type="file"/);
  });
});
