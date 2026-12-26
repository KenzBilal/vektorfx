import type { Bar, PairSymbol, Timeframe } from './types';

export const LOCAL_ORIGIN = 'http://127.0.0.1:5173';
export const LOCAL_READER = 'http://127.0.0.1:8767';
export type Connection = { origin: string; token: string };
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
  quotes: Partial<Record<PairSymbol, MarketQuote>>;
  history: {
    state: string;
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

export async function readMarket({ origin, token }: Connection, symbol: PairSymbol, tf: Timeframe) {
  const response = await fetch(`${origin}/v1/market/${symbol}/${tf}`, {
    headers: { Authorization: `Bearer ${token}` },
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    signal: AbortSignal.timeout(4500),
  });
  if (response.status === 401) throw new Error('Session rejected or expired. Reconnect in MT5 Bridge.');
  if (!response.ok) throw new Error('Reader unavailable');
  const data: Snapshot = await response.json();
  if (data.source !== 'MT5' || data.transport !== 'FILE_COMMON' || data.symbol !== symbol || data.timeframe !== tf ||
      !data.quotes || !Array.isArray(data.history?.bars) ||
      !Number.isFinite(data.as_of) || Math.abs(Date.now() / 1000 - data.as_of) > 12) {
    throw new Error('Invalid or delayed reader response');
  }
  const duration = { M5: 300, M15: 900, H1: 3600, H4: 14400, D1: 86400 }[tf];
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
