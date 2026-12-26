import type {
  AlertRecord,
  AnalysisResponse,
  AppSettings,
  BacktestResponse,
  MT5Status,
  MTFResponse,
  OverviewResponse,
  PairItem,
  PairSymbol,
  SignalRecord,
  Timeframe,
} from './types';
import { localEngine } from './localEngine';

const LS_BACKEND = 'vektorfx_backend_url';

export function getBackendUrl(): string {
  const saved = typeof localStorage !== 'undefined' ? (localStorage.getItem(LS_BACKEND) || '').trim() : '';
  const env = (import.meta.env.VITE_API_BASE as string | undefined)?.trim() || '';
  return (saved || env).replace(/\/$/, '');
}

export function setBackendUrl(url: string): void {
  const clean = url.trim().replace(/\/$/, '');
  if (clean) localStorage.setItem(LS_BACKEND, clean);
  else localStorage.removeItem(LS_BACKEND);
  backendAvailable = null;
}

// Memoized check: avoids spamming 404s when hosted standalone on Vercel
let backendAvailable: boolean | null = null;
let probePromise: Promise<boolean> | null = null;

function isLocalDev(): boolean {
  if (typeof window === 'undefined') return false;
  return window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
}

export async function hasLiveBackend(): Promise<boolean> {
  if (backendAvailable !== null) return backendAvailable;
  const base = getBackendUrl();
  // On remote static hosts (e.g. Vercel) without an explicit backend URL, use localEngine immediately with zero 404s.
  if (!base && !isLocalDev()) {
    backendAvailable = false;
    return false;
  }
  if (!probePromise) {
    probePromise = fetch(`${base}/api/health`, { signal: AbortSignal.timeout(2200) })
      .then((r) => {
        const ct = r.headers.get('content-type') || '';
        const ok = r.ok && ct.includes('application/json');
        backendAvailable = ok;
        return ok;
      })
      .catch(() => {
        backendAvailable = false;
        return false;
      })
      .finally(() => {
        probePromise = null;
      });
  }
  return probePromise;
}

export function isStandaloneMode(): boolean {
  return backendAvailable === false;
}

export function getWsUrl(): string | null {
  if (backendAvailable !== true) return null;
  const base = getBackendUrl();
  if (base) {
    return `${base.replace(/^http/, 'ws')}/ws/stream`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws/stream`;
}

export function getBridgeDownloadUrl(filename: 'VektorFX_Bridge.mq5' | 'mt5_windows_connector.py'): string {
  const base = getBackendUrl();
  if (backendAvailable === true) return `${base}/api/mt5/download/${filename}`;
  return `/mt5_bridge/${filename}`;
}

async function jsonReq<T>(path: string, init?: RequestInit): Promise<T> {
  const base = getBackendUrl();
  const res = await fetch(`${base}${path}`, init);
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const err = await res.json();
      detail = err.detail || detail;
    } catch {
      // keep default
    }
    throw new Error(detail);
  }
  return res.json() as Promise<T>;
}

export const api = {
  getPairs: async () =>
    (await hasLiveBackend())
      ? jsonReq<{ pairs: PairItem[]; timeframes: Timeframe[]; source: string }>('/api/pairs')
      : localEngine.getPairs(),

  getOverview: async (tf: Timeframe) =>
    (await hasLiveBackend())
      ? jsonReq<OverviewResponse>(`/api/overview?timeframe=${tf}`)
      : localEngine.getOverview(tf),

  analyze: async (symbol: PairSymbol, tf: Timeframe, useCsv = false) =>
    (await hasLiveBackend())
      ? jsonReq<AnalysisResponse>(`/api/analyze/${symbol}?timeframe=${tf}&limit=220&use_csv=${useCsv}`)
      : localEngine.analyze(symbol, tf, useCsv),

  getMTF: async (symbol: PairSymbol) =>
    (await hasLiveBackend())
      ? jsonReq<MTFResponse>(`/api/mtf/${symbol}`)
      : localEngine.getMTF(symbol),

  runBacktest: async (symbol: PairSymbol, tf: Timeframe, rr = 2.0, minConf = 55, useCsv = false) =>
    (await hasLiveBackend())
      ? jsonReq<BacktestResponse>(
          `/api/backtest/${symbol}?timeframe=${tf}&rr_target=${rr}&min_confidence=${minConf}&use_csv=${useCsv}`
        )
      : localEngine.runBacktest(symbol, tf, rr, minConf, useCsv),

  getSignals: async (symbol?: PairSymbol) =>
    (await hasLiveBackend())
      ? jsonReq<{ signals: SignalRecord[] }>(symbol ? `/api/signals?symbol=${symbol}` : '/api/signals')
      : { signals: localEngine.getSignals(symbol) },

  saveSignal: async (payload: Record<string, unknown>) =>
    (await hasLiveBackend())
      ? jsonReq<{ signal: SignalRecord }>('/api/signals', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
      : { signal: localEngine.saveSignal(payload) },

  updateSignal: async (id: number, status: string, pnl_r?: number) =>
    (await hasLiveBackend())
      ? jsonReq<{ signal: SignalRecord }>(`/api/signals/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status, pnl_r }),
        })
      : { signal: localEngine.updateSignal(id, status, pnl_r)! },

  deleteSignal: async (id: number) =>
    (await hasLiveBackend())
      ? jsonReq<{ ok: boolean }>(`/api/signals/${id}`, { method: 'DELETE' })
      : { ok: localEngine.deleteSignal(id) },

  getAlerts: async () =>
    (await hasLiveBackend())
      ? jsonReq<{ alerts: AlertRecord[] }>('/api/alerts')
      : { alerts: localEngine.getAlerts() },

  createAlert: async (payload: { symbol: PairSymbol; condition: 'PRICE_ABOVE' | 'PRICE_BELOW'; target_value: number; message?: string }) =>
    (await hasLiveBackend())
      ? jsonReq<{ alert: AlertRecord }>('/api/alerts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
      : { alert: localEngine.createAlert(payload) },

  deleteAlert: async (id: number) =>
    (await hasLiveBackend())
      ? jsonReq<{ ok: boolean }>(`/api/alerts/${id}`, { method: 'DELETE' })
      : { ok: localEngine.deleteAlert(id) },

  testWebhook: async () => {
    if (!(await hasLiveBackend())) {
      throw new Error('Connect a live FastAPI backend URL above to send Discord/Telegram webhooks.');
    }
    return jsonReq<{ ok: boolean; status_code: number }>('/api/alerts/test-webhook', { method: 'POST' });
  },

  getMT5Status: async () =>
    (await hasLiveBackend()) ? jsonReq<MT5Status>('/api/mt5/status') : localEngine.getMT5Status(),

  getSettings: async () =>
    (await hasLiveBackend()) ? jsonReq<AppSettings>('/api/settings') : localEngine.getSettings(),

  updateSettings: async (payload: Partial<AppSettings>) =>
    (await hasLiveBackend())
      ? jsonReq<AppSettings>('/api/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
      : localEngine.updateSettings(payload),

  uploadCSV: async (symbol: PairSymbol, tf: Timeframe, file: File) => {
    if (!(await hasLiveBackend())) return localEngine.uploadCSV(symbol, tf, file);
    const fd = new FormData();
    fd.append('file', file);
    return jsonReq<{ ok: boolean; symbol: string; timeframe: string; rows: number; last_close: number }>(
      `/api/csv/upload?symbol=${symbol}&timeframe=${tf}`,
      { method: 'POST', body: fd }
    );
  },
};

export function fmtPrice(val: number | undefined | null, digits: number): string {
  if (val === undefined || val === null || Number.isNaN(val)) return '—';
  return val.toFixed(digits);
}

export function biasTone(bias: string): {
  text: string;
  bg: string;
  border: string;
  color: string;
} {
  if (bias.includes('BUY') || bias === 'BULLISH') {
    return {
      text: 'text-[var(--bull)]',
      bg: 'bg-[var(--bull-soft)]',
      border: 'border-emerald-500/30',
      color: 'var(--bull)',
    };
  }
  if (bias.includes('SELL') || bias === 'BEARISH') {
    return {
      text: 'text-[var(--bear)]',
      bg: 'bg-[var(--bear-soft)]',
      border: 'border-rose-500/30',
      color: 'var(--bear)',
    };
  }
  return {
    text: 'text-[var(--gold)]',
    bg: 'bg-[var(--gold-soft)]',
    border: 'border-amber-500/30',
    color: 'var(--gold)',
  };
}

/** Calculates recommended lot size for the 5 USD-quoted pairs (FX 100k, XAUUSD 100 oz). */
export function calcLotSize(balance: number, riskPct: number, riskPips: number, symbol: PairSymbol): number {
  if (balance <= 0 || riskPct <= 0 || riskPips <= 0) return 0;
  const riskUsd = balance * (riskPct / 100);
  const pipValuePerLot = symbol === 'XAUUSD' ? 10 : 10;
  return Math.max(0.01, Math.round((riskUsd / (riskPips * pipValuePerLot)) * 100) / 100);
}
