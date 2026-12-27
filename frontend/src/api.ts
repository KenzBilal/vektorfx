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
  RiskCalcResult,
  SignalRecord,
  Timeframe,
} from './types';
import { localEngine } from './localEngine';

const LS_BACKEND = 'vektorfx_backend_url';
const SS_READ_TOKEN = 'vektorfx_read_token';
const SS_ADMIN_TOKEN = 'vektorfx_admin_token';

export function getBackendUrl(): string {
  const saved = typeof localStorage !== 'undefined' ? (localStorage.getItem(LS_BACKEND) || '').trim() : '';
  const env = (import.meta.env.VITE_API_BASE as string | undefined)?.trim() || '';
  return (saved || env).replace(/\/$/, '');
}

function checkedBase(url: string): string {
  if (!url) return '';
  const parsed = new URL(url);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  if ((parsed.protocol !== 'https:' && !(local && parsed.protocol === 'http:')) ||
      parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('Use an HTTPS backend or a loopback URL without credentials, query or fragment.');
  }
  return url;
}

export function setBackendUrl(url: string): void {
  const clean = url.trim().replace(/\/$/, '');
  if (clean) localStorage.setItem(LS_BACKEND, checkedBase(clean));
  else localStorage.removeItem(LS_BACKEND);
  backendAvailable = null;
}

export function getReadToken(): string {
  return typeof sessionStorage !== 'undefined' ? (sessionStorage.getItem(SS_READ_TOKEN) || '').trim() : '';
}

export function setReadToken(tok: string): void {
  if (typeof sessionStorage === 'undefined') return;
  const clean = tok.trim();
  if (clean) sessionStorage.setItem(SS_READ_TOKEN, clean);
  else sessionStorage.removeItem(SS_READ_TOKEN);
}

export function getAdminToken(): string {
  return typeof sessionStorage !== 'undefined' ? (sessionStorage.getItem(SS_ADMIN_TOKEN) || '').trim() : '';
}

export function setAdminToken(tok: string): void {
  if (typeof sessionStorage === 'undefined') return;
  const clean = tok.trim();
  if (clean) sessionStorage.setItem(SS_ADMIN_TOKEN, clean);
  else sessionStorage.removeItem(SS_ADMIN_TOKEN);
}

let backendAvailable: boolean | null = null;
let probePromise: Promise<boolean> | null = null;

function isLocalDev(): boolean {
  if (typeof window === 'undefined') return false;
  return window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
}

export async function hasLiveBackend(): Promise<boolean> {
  // A configured connection must fail visibly instead of entering standalone DEMO.
  if (getBackendUrl() || getReadToken() || getAdminToken()) return true;
  if (backendAvailable !== null) return backendAvailable;
  const base = getBackendUrl();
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
  if (backendAvailable !== true && !getBackendUrl() && !getReadToken() && !getAdminToken()) return null;
  const base = checkedBase(getBackendUrl());
  if (base) {
    return `${base.replace(/^http/, 'ws')}/ws/stream`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws/stream`;
}

export function getBridgeDownloadUrl(filename: 'VektorFX_Bridge.mq5' | 'mt5_windows_connector.py'): string {
  return `/mt5_bridge/${filename}`;
}

function authHeaders(isAdmin = false): Record<string, string> {
  const h: Record<string, string> = {};
  const tok = isAdmin ? getAdminToken() : getReadToken();
  if (tok) h.Authorization = `Bearer ${tok}`;
  return h;
}

async function jsonReq<T>(path: string, init?: RequestInit, isAdmin = false): Promise<T> {
  const base = checkedBase(getBackendUrl());
  const headers: Record<string, string> = {
    ...authHeaders(isAdmin),
    ...(init?.headers as Record<string, string> | undefined),
  };
  const res = await fetch(`${base}${path}`, { ...init, headers, redirect: 'error' });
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
      ? jsonReq<AnalysisResponse>(`/api/analyze/${symbol}?timeframe=${tf}&limit=300&use_csv=${useCsv}`, undefined, useCsv)
      : localEngine.analyze(symbol, tf, useCsv),

  getMTF: async (symbol: PairSymbol) =>
    (await hasLiveBackend())
      ? jsonReq<MTFResponse>(`/api/mtf/${symbol}`)
      : localEngine.getMTF(symbol),

  runBacktest: async (symbol: PairSymbol, tf: Timeframe, rr = 2.0, minConf = 55, useCsv = false) =>
    (await hasLiveBackend())
      ? jsonReq<BacktestResponse>(
          `/api/backtest/${symbol}?timeframe=${tf}&rr_target=${rr}&min_confidence=${minConf}&use_csv=${useCsv}`, undefined, useCsv
        )
      : localEngine.runBacktest(symbol, tf, rr, minConf, useCsv),

  getSignals: async (symbol?: PairSymbol) =>
    (await hasLiveBackend())
      ? jsonReq<{ signals: SignalRecord[] }>(symbol ? `/api/signals?symbol=${symbol}` : '/api/signals', undefined, true)
      : { signals: localEngine.getSignals(symbol) },

  saveSignal: async (payload: Record<string, unknown>) =>
    (await hasLiveBackend())
      ? jsonReq<{ signal: SignalRecord }>(
          '/api/signals',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          },
          true
        )
      : { signal: localEngine.saveSignal(payload) },

  updateSignal: async (id: number, status: string, pnl_r?: number) =>
    (await hasLiveBackend())
      ? jsonReq<{ signal: SignalRecord }>(
          `/api/signals/${id}`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status, pnl_r }),
          },
          true
        )
      : { signal: localEngine.updateSignal(id, status, pnl_r)! },

  deleteSignal: async (id: number) =>
    (await hasLiveBackend())
      ? jsonReq<{ ok: boolean }>(`/api/signals/${id}`, { method: 'DELETE' }, true)
      : { ok: localEngine.deleteSignal(id) },

  getAlerts: async () =>
    (await hasLiveBackend())
      ? jsonReq<{ alerts: AlertRecord[] }>('/api/alerts', undefined, true)
      : { alerts: localEngine.getAlerts() },

  createAlert: async (payload: { symbol: PairSymbol; condition: 'PRICE_ABOVE' | 'PRICE_BELOW'; target_value: number; message?: string }) =>
    (await hasLiveBackend())
      ? jsonReq<{ alert: AlertRecord }>(
          '/api/alerts',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          },
          true
        )
      : { alert: localEngine.createAlert(payload) },

  deleteAlert: async (id: number) =>
    (await hasLiveBackend())
      ? jsonReq<{ ok: boolean }>(`/api/alerts/${id}`, { method: 'DELETE' }, true)
      : { ok: localEngine.deleteAlert(id) },

  testWebhook: async () => {
    if (!(await hasLiveBackend())) {
      throw new Error('Connect an authenticated FastAPI backend to test Discord/Telegram webhooks.');
    }
    return jsonReq<{ ok: boolean; status_code: number }>('/api/alerts/test-webhook', { method: 'POST' }, true);
  },

  getMT5Status: async () =>
    (await hasLiveBackend()) ? jsonReq<MT5Status>('/api/mt5/status') : localEngine.getMT5Status(),

  getSettings: async () =>
    (await hasLiveBackend()) ? jsonReq<AppSettings>('/api/settings', undefined, true) : localEngine.getSettings(),

  updateSettings: async (payload: Partial<AppSettings>) =>
    (await hasLiveBackend())
      ? jsonReq<AppSettings>(
          '/api/settings',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          },
          true
        )
      : localEngine.updateSettings(payload),

  uploadCSV: async (symbol: PairSymbol, tf: Timeframe, file: File) => {
    if (!(await hasLiveBackend())) return localEngine.uploadCSV(symbol, tf, file);
    const fd = new FormData();
    fd.append('file', file);
    return jsonReq<{ ok: boolean; symbol: string; timeframe: string; rows: number; last_close: number }>(
      `/api/csv/upload?symbol=${symbol}&timeframe=${tf}`,
      { method: 'POST', body: fd },
      true
    );
  },
};

export function fmtPrice(val: number | undefined | null, digits: number): string {
  if (val === undefined || val === null || Number.isNaN(val)) return '—';
  return val.toFixed(digits);
}

// Saved levels predate broker precision metadata. Never round away a stored digit.
export function savedDigits(symbol: PairSymbol, ...prices: number[]): number {
  return Math.max(symbol === 'XAUUSD' ? 2 : 5,
    ...prices.map(value => value.toFixed(8).replace(/0+$/, '').split('.')[1].length));
}

export function fmtUtcTime(epochSec: number | undefined | null): string {
  if (!epochSec) return '—';
  return new Date(epochSec * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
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
      border: 'border-[var(--bull-border)]',
      color: 'var(--bull)',
    };
  }
  if (bias.includes('SELL') || bias === 'BEARISH') {
    return {
      text: 'text-[var(--bear)]',
      bg: 'bg-[var(--bear-soft)]',
      border: 'border-[var(--bear-border)]',
      color: 'var(--bear)',
    };
  }
  return {
    text: 'text-[var(--gold)]',
    bg: 'bg-[var(--gold-soft)]',
    border: 'border-[var(--gold-border)]',
    color: 'var(--gold)',
  };
}

const BROKER_SPECS: Record<
  PairSymbol,
  {
    contractSize: number;
    tickSize: number;
    pipSize: number;
    volumeMin: number;
    volumeMax: number;
    volumeStep: number;
    spreadPips: number;
    slippagePips: number;
    commissionRt: number;
  }
> = {
  AUDUSD: { contractSize: 100_000, tickSize: 0.00001, pipSize: 0.0001, volumeMin: 0.01, volumeMax: 100, volumeStep: 0.01, spreadPips: 0.9, slippagePips: 0.2, commissionRt: 0 },
  EURUSD: { contractSize: 100_000, tickSize: 0.00001, pipSize: 0.0001, volumeMin: 0.01, volumeMax: 100, volumeStep: 0.01, spreadPips: 0.6, slippagePips: 0.2, commissionRt: 0 },
  GBPUSD: { contractSize: 100_000, tickSize: 0.00001, pipSize: 0.0001, volumeMin: 0.01, volumeMax: 100, volumeStep: 0.01, spreadPips: 0.9, slippagePips: 0.2, commissionRt: 0 },
  NZDUSD: { contractSize: 100_000, tickSize: 0.00001, pipSize: 0.0001, volumeMin: 0.01, volumeMax: 100, volumeStep: 0.01, spreadPips: 1.1, slippagePips: 0.2, commissionRt: 0 },
  XAUUSD: { contractSize: 100, tickSize: 0.01, pipSize: 0.1, volumeMin: 0.01, volumeMax: 50, volumeStep: 0.01, spreadPips: 1.8, slippagePips: 0.5, commissionRt: 0 },
};

function floorToStep(value: number, step: number): number {
  if (step <= 0 || value <= 0) return 0;
  const steps = Math.floor((value + 1e-12) / step);
  const decimals = step < 1 ? Math.max(0, -Math.floor(Math.log10(step))) : 0;
  return Number((steps * step).toFixed(decimals));
}

/**
 * Broker-accurate risk calculator (mirrors backend/app/risk.py).
 * Floors down to volume_step and REFUSES trades when volume_min exceeds the risk budget.
 */
export function calculatePositionSize(params: {
  balance: number;
  riskPct: number;
  stopPips: number;
  symbol: PairSymbol;
  spreadPips?: number;
  slippagePips?: number;
  commissionPerLotRt?: number;
  accountCurrency?: string;
  conversionRateQuoteToAccount?: number;
}): RiskCalcResult {
  const spec = BROKER_SPECS[params.symbol];
  const acctCcy = (params.accountCurrency || 'USD').toUpperCase();
  const quoteCcy = 'USD';
  const conv = params.conversionRateQuoteToAccount ?? (acctCcy === quoteCcy ? 1.0 : 0);
  const spread = params.spreadPips ?? spec.spreadPips;
  const slip = params.slippagePips ?? spec.slippagePips;
  const comm = params.commissionPerLotRt ?? spec.commissionRt;

  const baseFail = (reason: string, budget = 0, minLoss = 0): RiskCalcResult => ({
    allowed: false,
    symbol: params.symbol,
    account_currency: acctCcy,
    quote_currency: quoteCcy,
    balance: params.balance,
    risk_pct: params.riskPct,
    risk_budget: budget,
    stop_pips: params.stopPips,
    spread_pips: spread,
    slippage_pips: slip,
    commission_per_lot_rt: comm,
    conversion_rate_quote_to_account: conv,
    pip_value_per_lot: 0,
    cost_per_lot: 0,
    loss_per_lot: 0,
    raw_lots: 0,
    recommended_lots: 0,
    volume_min: spec.volumeMin,
    volume_max: spec.volumeMax,
    volume_step: spec.volumeStep,
    min_lot_estimated_loss: minLoss,
    actual_estimated_loss: 0,
    actual_risk_pct: 0,
    reason,
  });

  if (conv <= 0) {
    return baseFail(`Missing conversion rate from ${quoteCcy} to ${acctCcy}.`);
  }
  if (!Number.isFinite(params.balance) || !Number.isFinite(params.riskPct) || !Number.isFinite(params.stopPips)) {
    return baseFail('Inputs must be finite positive numbers.');
  }
  if (params.balance <= 0 || params.riskPct <= 0 || params.stopPips <= 0) {
    return baseFail('Balance, risk %, and stop pips must be greater than zero.');
  }

  const ticksPerPip = spec.pipSize / spec.tickSize;
  const pipValuePerLot = spec.contractSize * spec.tickSize * ticksPerPip * conv;
  const costPerLot = (Math.max(0, spread) + Math.max(0, slip)) * pipValuePerLot + Math.max(0, comm);
  const lossPerLot = params.stopPips * pipValuePerLot + costPerLot;
  const riskBudget = params.balance * (params.riskPct / 100);
  const rawLots = riskBudget / lossPerLot;
  const minLotLoss = spec.volumeMin * lossPerLot;
  const floored = floorToStep(rawLots, spec.volumeStep);

  if (floored < spec.volumeMin) {
    return {
      ...baseFail(
        `Trade refused: minimum lot (${spec.volumeMin}) risks ${acctCcy} ${minLotLoss.toFixed(2)} (incl. costs), exceeding your ${acctCcy} ${riskBudget.toFixed(2)} budget.`,
        riskBudget,
        minLotLoss
      ),
      pip_value_per_lot: pipValuePerLot,
      cost_per_lot: costPerLot,
      loss_per_lot: lossPerLot,
      raw_lots: rawLots,
    };
  }

  const recommended = Math.min(floored, spec.volumeMax);
  const actualLoss = recommended * lossPerLot;
  return {
    allowed: true,
    symbol: params.symbol,
    account_currency: acctCcy,
    quote_currency: quoteCcy,
    balance: params.balance,
    risk_pct: params.riskPct,
    risk_budget: riskBudget,
    stop_pips: params.stopPips,
    spread_pips: Math.max(0, spread),
    slippage_pips: Math.max(0, slip),
    commission_per_lot_rt: Math.max(0, comm),
    conversion_rate_quote_to_account: conv,
    pip_value_per_lot: pipValuePerLot,
    cost_per_lot: costPerLot,
    loss_per_lot: lossPerLot,
    raw_lots: rawLots,
    recommended_lots: recommended,
    volume_min: spec.volumeMin,
    volume_max: spec.volumeMax,
    volume_step: spec.volumeStep,
    min_lot_estimated_loss: minLotLoss,
    actual_estimated_loss: actualLoss,
    actual_risk_pct: (actualLoss / params.balance) * 100,
    reason: floored > spec.volumeMax ? `Capped at broker max volume (${spec.volumeMax} lots).` : null,
  };
}
