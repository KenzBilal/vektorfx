import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnalyzeView } from '../components/AnalyzeView';
import { BacktestView } from '../components/BacktestView';
import { localEngine } from '../localEngine';
import { LOCAL_READER, marketLive, readAnalysis, readBacktest, type Snapshot } from '../market';
import { watchMarket } from '../useMarket';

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

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('reader polling', () => {
  function browser(hidden = false) {
    vi.useFakeTimers();
    vi.setSystemTime(1800000000000);
    const doc = Object.assign(new EventTarget(), { hidden });
    vi.stubGlobal('document', doc);
    vi.stubGlobal('window', globalThis);
    const fetch = vi.fn(async () => Response.json(fixture().snapshot));
    vi.stubGlobal('fetch', fetch);
    const update = vi.fn<Parameters<typeof watchMarket>[3]>();
    const latest = () => update.mock.calls.at(-1)![0];
    function hide(value: boolean) {
      doc.hidden = value;
      doc.dispatchEvent(new Event('visibilitychange'));
    }
    return { fetch, update, latest, hide };
  }

  it.each([[LOCAL_READER, 2000], [session.origin, 10000], ['https://fixture.ngrok-free.dev', 10000]] as const)(
    'polls %s at %i ms, pauses when hidden and refreshes on return', async (origin, delay) => {
      const { fetch, update, latest, hide } = browser(true);
      const stop = watchMarket({ ...session, origin }, 'XAUUSD', 'H1', update);
      await vi.advanceTimersByTimeAsync(30000);
      expect(fetch).not.toHaveBeenCalled();
      hide(false);
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(marketLive(latest().data!)).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetch).toHaveBeenCalledTimes(2);
      hide(true);
      expect(latest().data).toBeNull();
      await vi.advanceTimersByTimeAsync(30000);
      expect(fetch).toHaveBeenCalledTimes(2);
      hide(false);
      expect(fetch).toHaveBeenCalledTimes(3);
      stop();
      hide(true);
      hide(false);
      await vi.advanceTimersByTimeAsync(30000);
      expect(fetch).toHaveBeenCalledTimes(3);
    });

  it('ignores late responses across hide and resume and retries temporary failures', async () => {
    const { fetch, update, latest, hide } = browser();
    let finish!: (response: Response) => void;
    fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    const stop = watchMarket(session, 'XAUUSD', 'H1', update);
    hide(true);
    hide(false);
    finish(Response.json(fixture().snapshot));
    await vi.advanceTimersByTimeAsync(9999);
    expect(latest().data).toBeNull();
    expect(latest().error).toContain('Retrying');
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(latest().data?.state).toBe('connected');
    stop();
  });

  it('ages quote, history and exporter independently while waiting for the next response', async () => {
    const { fetch, update, latest } = browser();
    const { snapshot, quote } = fixture();
    quote.utc_ms -= 29000;
    snapshot.history.exported_at! -= 58;
    snapshot.exported_at! -= 9;
    fetch.mockResolvedValueOnce(Response.json(snapshot));
    const stop = watchMarket(session, 'XAUUSD', 'H1', update);
    await vi.advanceTimersByTimeAsync(1000);
    expect(marketLive(latest().data!)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(latest().data?.quotes.XAUUSD?.state).toBe('stale');
    expect(marketLive(latest().data!)).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(latest().data?.history.state).toBe('stale');
    await vi.advanceTimersByTimeAsync(1000);
    expect(latest().data?.state).toBe('stale');
    expect(fetch).toHaveBeenCalledTimes(1);
    stop();
  });

  it.each([401, 403])('stops on %i even after visibility changes and never logs the bearer', async status => {
    const { fetch, update, latest, hide } = browser();
    const log = vi.fn();
    vi.stubGlobal('console', { ...console, log, warn: log, error: log, debug: log, info: log });
    fetch.mockResolvedValueOnce(new Response(session.token, { status }));
    const rejected = vi.fn();
    watchMarket({ ...session, onRejected: rejected }, 'XAUUSD', 'H1', update);
    await vi.advanceTimersByTimeAsync(0);
    hide(true);
    hide(false);
    await vi.advanceTimersByTimeAsync(30000);
    expect(rejected).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
    expect(latest().data).toBeNull();
    expect(latest().error).toContain('Session rejected');
    expect(latest().error).not.toContain(session.token);
    expect(log).not.toHaveBeenCalled();
  });

  it('stops the entire session on a projection rejection', async () => {
    const { fetch, update, latest } = browser();
    watchMarket(session, 'XAUUSD', 'H1', update);
    await vi.advanceTimersByTimeAsync(0);
    fetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await expect(readAnalysis(latest().reader, latest().data!)).rejects.toThrow(/Session rejected/);
    await vi.advanceTimersByTimeAsync(30000);
    expect(latest().data).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe('MT5 projection', () => {
  it.each([session.origin, 'https://fixture.ngrok-free.app'])('uses the two scoped projection paths on %s', async origin => {
    const reader = { ...session, origin };
    const { snapshot, analysis, backtest } = fixture();
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(analysis)).mockResolvedValueOnce(Response.json(backtest));
    vi.stubGlobal('fetch', fetch);
    expect(await readAnalysis(reader, snapshot)).toEqual(analysis);
    expect(await readBacktest(reader, snapshot, 2.25, 51)).toEqual(backtest);
    const headers: Record<string, string> = { Authorization: 'Bearer ' + session.token };
    if (origin !== session.origin) headers['ngrok-skip-browser-warning'] = '1';
    const options = expect.objectContaining({
      headers, credentials: 'omit',
      redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
    });
    expect(fetch.mock.calls).toEqual([
      [origin + '/v1/analyze/XAUUSD/H1', options],
      [origin + '/v1/backtest/XAUUSD/H1/2.25/51', options],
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

it('rejects invalid model distributions and inconsistent backtest precision', async () => {
  const { snapshot, analysis, backtest } = fixture();
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  for (const probabilities of [{ up: 120, flat: -20, down: 0 }, { up: 5, down: 2, flat: 20 }, {}]) {
    const prediction = { ...analysis.prediction, model: { ready: true }, probabilities };
    fetch.mockResolvedValueOnce(Response.json({ ...analysis, prediction, forecast_path: [{}, {}] }));
    await expect(readAnalysis(session, snapshot)).rejects.toThrow();
  }
  fetch.mockResolvedValueOnce(Response.json({ ...backtest, digits: 2 }));
  await expect(readBacktest(session, snapshot, 2.25, 51)).rejects.toThrow();
});
