import type { AnalysisResponse, BacktestResponse, Bar, FreshnessInfo, PairSymbol, Timeframe } from './types';

export const LOCAL_ORIGIN = 'http://127.0.0.1:5173';
// Public navigation only: live data remains protected by Google's sign-in at the private gateway.
export const PRIVATE_DASHBOARD = 'https://eulogistic-lineate-ty.ngrok-free.dev/';
export const PUBLIC_DASHBOARD = 'https://vektorfx.vercel.app';
export const LOCAL_READER = 'http://127.0.0.1:8767';
export type Connection = { origin: string; token: string; signal?: AbortSignal; onRejected?: () => void };
const ngrokFree = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ngrok-free\.(?:app|dev)$/;
export const sessionRejected = 'Session rejected or expired. Reconnect with a current reader token.';
export type MarketQuote = {
  alias: string;
  digits: number;
  bid: number;
  ask: number;
  state: string;
  session: string;
  utc_ms: number;
  age_seconds: number;
};
export type Snapshot = {
  source: 'MT5';
  transport: 'FILE_COMMON';
  symbol: PairSymbol;
  timeframe: Timeframe;
  state: string;
  as_of: number;
  offset_minutes?: number;
  exported_at?: number;
  quotes: Partial<Record<PairSymbol, MarketQuote>>;
  history: {
    state: string;
    revision?: string;
    exported_at?: number;
    bars: Pick<Bar, 'time' | 'open' | 'high' | 'low' | 'close' | 'volume'>[];
  };
};

export function connection(url: string, token: string, page: string): Connection {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error('Invalid session token');
  if (page === LOCAL_ORIGIN && url === LOCAL_READER) return { origin: url, token };
  const target = new URL(url);
  if (target.protocol !== 'https:' || target.origin !== url.replace(/\/$/, '')) {
    throw new Error('Enter the exact HTTPS reader origin and current session token.');
  }
  return { origin: target.origin, token };
}

async function readerGet({ origin, token, signal, onRejected }: Connection, path: string, timeout: number) {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (ngrokFree.test(origin)) headers['ngrok-skip-browser-warning'] = '1';
  const deadline = AbortSignal.timeout(timeout);
  const response = await fetch(`${origin}/v1/${path}`, {
    headers,
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
  signal?.throwIfAborted();
  if (response.status === 401 || response.status === 403) {
    onRejected?.();
    throw new Error(sessionRejected);
  }
  if (!response.ok) throw new Error('Reader unavailable');
  return response.json();
}

const periods = { M5: 300, M15: 900, H1: 3600, H4: 14400, D1: 86400 };

export async function readMarket(session: Connection, symbol: PairSymbol, tf: Timeframe) {
  const data: Snapshot = await readerGet(session, `market/${symbol}/${tf}`, 4500);
  if (data.source !== 'MT5' || data.transport !== 'FILE_COMMON' || data.symbol !== symbol || data.timeframe !== tf ||
      !data.quotes || !Array.isArray(data.history?.bars) ||
      !Number.isFinite(data.as_of) || Math.abs(Date.now() / 1000 - data.as_of) > 12) {
    throw new Error('Invalid or delayed reader response');
  }
  const duration = periods[tf];
  const invalid = data.history.bars.some((b, i, rows) =>
    !Number.isInteger(b.time) || b.time <= (rows[i - 1]?.time ?? 1e9) || b.time + duration > data.as_of ||
    ![b.low, b.high, b.open, b.close, b.volume].every(Number.isFinite) || b.low <= 0 || b.volume < 0 ||
    b.low > Math.min(b.open, b.close) || b.high < Math.max(b.open, b.close));
  if (invalid || data.history.bars.length > 260 || Object.values(data.quotes).some(q =>
    !Number.isInteger(q.digits) || q.digits < 0 || q.digits > 8 || !Number.isFinite(q.bid) ||
    !Number.isFinite(q.ask) || q.bid <= 0 || q.ask < q.bid || !Number.isSafeInteger(q.utc_ms) ||
    q.utc_ms < 1e12 || q.utc_ms > (data.as_of + 4) * 1000)) throw new Error('Invalid market data');
  if (data.state !== 'connected' && (Object.keys(data.quotes).length || data.history.bars.length)) {
    throw new Error('Invalid disconnected snapshot');
  }
  return data;
}

// Use the same expiry times for rendering and for gating analysis between polls.
// The age limits are inclusive, while the closed-bar rollover is exclusive.
function exportExpiry(data: Snapshot) {
  return Math.min(data.as_of, data.exported_at ?? 0) * 1000 + 12000 + 1;
}

function historyExpiry(data: Snapshot) {
  const last = data.history.bars.at(-1);
  if (!last) return 0;
  return Math.min((data.history.exported_at ?? 0) * 1000 + 60000 + 1,
    (last.time + periods[data.timeframe] * 2 + 30) * 1000);
}

function quoteExpiry(q: MarketQuote) {
  return q.utc_ms + 30000 + 1;
}

export function ageMarket(data: Snapshot) {
  if (data.state !== 'connected') return { snapshot: data, delay: null };
  const now = Date.now();
  const connected = Math.abs(now - data.as_of * 1000) <= 12000 && now < exportExpiry(data);
  const deadlines = [exportExpiry(data), historyExpiry(data)];
  const quotes = Object.fromEntries(Object.entries(data.quotes).map(([pair, q]) => {
    const stale = q.state === 'fresh' && (!connected || now >= quoteExpiry(q));
    deadlines.push(quoteExpiry(q));
    const age = Math.max(0, Math.round((now - q.utc_ms) / 100) / 10);
    return [pair, { ...q, state: stale ? 'stale' : q.state, age_seconds: age }];
  }));
  const history = data.history;
  const snapshot: Snapshot = {
    ...data, quotes, state: connected ? 'connected' : 'stale',
    history: history.state === 'available' && now >= historyExpiry(data) ? { ...history, state: 'stale' } : history,
  };
  const next = Math.min(now + 1000, ...deadlines.filter(time => time > now));
  return { snapshot, delay: connected ? next - now : null };
}

export function marketLive(data: Snapshot) {
  const q = data.quotes[data.symbol];
  const now = Date.now();
  return data.source === 'MT5' && data.transport === 'FILE_COMMON' &&
    data.state === 'connected' && q?.session === 'open' && q.state === 'fresh' &&
    Math.abs(now - data.as_of * 1000) <= 12000 && now < exportExpiry(data) &&
    now < quoteExpiry(q) && data.history.state === 'available' && now < historyExpiry(data);
}

type Projection = { revision: string; transport: string; as_of: number; freshness: FreshnessInfo };

async function project<T extends AnalysisResponse | BacktestResponse>(
  session: Connection, data: Snapshot, path: string, minimum: number
) {
  const { history, symbol, timeframe } = data;
  if (!marketLive(data) || !history.revision || history.bars.length < minimum) {
    throw new Error('Fresh MT5 history unavailable.');
  }
  const result: T & Projection = await readerGet(session, path, 30000);
  const f = result.freshness;
  if (result.symbol !== symbol || result.timeframe !== timeframe || result.revision !== history.revision ||
      result.source !== 'MT5' || result.is_synthetic !== false || result.transport !== 'FILE_COMMON' ||
      !Number.isFinite(result.as_of) || Math.abs(Date.now() / 1000 - result.as_of) > 12 ||
      f?.source !== 'MT5' || f.is_live !== true || f.is_synthetic !== false || f.is_delayed !== false ||
      f.market_closed !== false || f.is_stale !== false || f.error || f.broker_symbol !== data.quotes[symbol]?.alias ||
      f.last_quote_at == null || Math.abs(result.as_of - f.last_quote_at) > 30 ||
      f.last_closed_candle_at !== history.bars.at(-1)?.time || f.last_candle_at !== f.last_closed_candle_at) {
    throw new Error('Invalid or delayed MT5 analysis.');
  }
  return result;
}

export async function readAnalysis(session: Connection, data: Snapshot) {
  const result = await project<AnalysisResponse>(session, data, `analyze/${data.symbol}/${data.timeframe}`, 80);
  const rows = data.history.bars;
  const { prediction, smc, indicators, forecast_path: forecast } = result;
  const scores = prediction?.probabilities;
  const values = scores && [scores.up, scores.flat, scores.down];
  if (!prediction?.model || !Array.isArray(prediction.thesis) || !Array.isArray(prediction.pillars) ||
      typeof prediction.model.ready !== 'boolean' || !Number.isFinite(prediction.confidence) ||
      prediction.confidence < 0 || prediction.confidence > 100 || !Array.isArray(forecast) ||
      (prediction.model.ready
        ? !values || values.some(v => !Number.isFinite(v) || v < 0 || v > 100) ||
          Math.abs(values.reduce((sum, v) => sum + v, 0) - 100) > 0.2 || forecast.length < 2
        : prediction.probabilities !== null || forecast.length !== 0) ||
      !smc?.pivots || !smc.structure_trend || ![smc.sr_zones, smc.fvgs, smc.order_blocks, smc.patterns,
        smc.structure_events].every(Array.isArray) || !Number.isFinite(indicators?.rsi) || !(result.pip_size > 0) ||
      result.digits !== data.quotes[data.symbol]?.digits || result.price !== rows.at(-1)?.close ||
      !Array.isArray(result.bars) || result.bars.length !== rows.length ||
      result.bars.some((b, i) => b.time !== rows[i].time || b.open !== rows[i].open || b.close !== rows[i].close ||
        b.low !== rows[i].low || b.high !== rows[i].high || b.volume !== rows[i].volume)) {
    throw new Error('MT5 analysis does not match the chart.');
  }
  return result;
}

export async function readBacktest(session: Connection, data: Snapshot, rr: number, confidence: number) {
  if (!(rr >= 1 && rr <= 5) || Number(rr.toFixed(2)) !== rr ||
      !Number.isInteger(confidence) || confidence < 45 || confidence > 90) {
    throw new Error('Use R:R 1–5 and integer confluence 45–90.');
  }
  const path = `backtest/${data.symbol}/${data.timeframe}/${rr}/${confidence}`;
  const result = await project<BacktestResponse>(session, data, path, 200);
  if (result.error) throw new Error(result.error);
  if ((result.digits != null && result.digits !== data.quotes[data.symbol]?.digits) ||
      result.rr_target !== rr || result.min_confidence !== confidence ||
      !Number.isInteger(result.metrics?.total_trades) || !Array.isArray(result.equity_curve) ||
      !Array.isArray(result.trades) || !Array.isArray(result.feature_importance)) {
    throw new Error('Invalid MT5 backtest.');
  }
  return result;
}
