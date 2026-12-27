import type { AnalysisResponse, PairSymbol } from './types';

export type DecisionVerdict = 'BUY' | 'SELL' | 'NO_TRADE';

export const INSTRUMENT_META: Record<PairSymbol, { name: string; pairLabel: string; category: string }> = {
  AUDUSD: { name: 'Australian Dollar', pairLabel: 'AUD / USD', category: 'Major FX' },
  EURUSD: { name: 'Euro', pairLabel: 'EUR / USD', category: 'Major FX' },
  GBPUSD: { name: 'British Pound', pairLabel: 'GBP / USD', category: 'Major FX' },
  NZDUSD: { name: 'New Zealand Dollar', pairLabel: 'NZD / USD', category: 'Major FX' },
  XAUUSD: { name: 'Gold', pairLabel: 'XAU / USD', category: 'Spot Gold' },
};

export type MarketStateKind = 'live' | 'closed' | 'stale' | 'disconnected' | 'demo' | 'delayed' | 'csv';

export interface MarketStatusMeta {
  kind: MarketStateKind;
  label: string;
  shortLabel: string;
  tone: 'bull' | 'bear' | 'warn' | 'neutral';
  detail: string;
  canTradeDecision: boolean;
}

export function deriveMarketStatus(params: {
  source: string;
  isSynthetic?: boolean;
  isLive?: boolean;
  isStale?: boolean;
  marketClosed?: boolean;
  hasError?: boolean;
}): MarketStatusMeta {
  const { source, isSynthetic, isLive, isStale, marketClosed, hasError } = params;

  if (hasError || source === 'UNAVAILABLE' || source === 'OFFLINE') {
    return {
      kind: 'disconnected',
      label: 'Disconnected',
      shortLabel: 'Offline',
      tone: 'bear',
      detail: 'No market connection right now. Reconnect before making a decision.',
      canTradeDecision: false,
    };
  }
  if (source === 'CSV') {
    return {
      kind: 'csv',
      label: 'Uploaded CSV',
      shortLabel: 'CSV',
      tone: 'neutral',
      detail: 'Analysis is based on your imported historical file, not live quotes.',
      canTradeDecision: false,
    };
  }
  if (source === 'MARKET') {
    return {
      kind: 'delayed',
      label: 'Delayed feed',
      shortLabel: 'Delayed',
      tone: 'neutral',
      detail: 'Public third-party quotes may lag broker prices.',
      canTradeDecision: false,
    };
  }
  if (source === 'DEMO') {
    return {
      kind: 'demo',
      label: 'Demo data',
      shortLabel: 'Demo',
      tone: 'warn',
      detail: 'Simulated prices for exploring the app — not live broker data.',
      canTradeDecision: true,
    };
  }
  if (marketClosed) {
    return {
      kind: 'closed',
      label: 'Market closed',
      shortLabel: 'Closed',
      tone: 'neutral',
      detail: 'This market is currently closed. Wait for a fresh session.',
      canTradeDecision: false,
    };
  }
  if (source === 'MT5' && (isStale || !isLive || isSynthetic)) {
    return {
      kind: 'stale',
      label: 'Stale data',
      shortLabel: 'Stale',
      tone: 'warn',
      detail: 'Quotes are outdated. Wait for a fresh MT5 update before relying on levels.',
      canTradeDecision: false,
    };
  }
  if (isStale) {
    return {
      kind: 'stale',
      label: 'Stale data',
      shortLabel: 'Stale',
      tone: 'warn',
      detail: 'Market data is outdated. Refresh or check your connection.',
      canTradeDecision: false,
    };
  }
  if (source === 'MT5' && isLive) {
    return {
      kind: 'live',
      label: 'Live MT5',
      shortLabel: 'Live',
      tone: 'bull',
      detail: 'Streaming quotes and closed candles from MetaTrader 5.',
      canTradeDecision: true,
    };
  }
  return {
    kind: 'disconnected',
    label: 'Disconnected',
    shortLabel: 'Offline',
    tone: 'bear',
    detail: 'Waiting for a market data connection.',
    canTradeDecision: false,
  };
}

export function getDecisionVerdict(
  analysis: AnalysisResponse | null,
  status: MarketStatusMeta
): DecisionVerdict {
  if (!analysis || !status.canTradeDecision) return 'NO_TRADE';
  if (status.kind === 'live' && (analysis.source !== 'MT5' || analysis.is_synthetic)) return 'NO_TRADE';
  if (status.kind === 'demo' && analysis.source !== 'DEMO') return 'NO_TRADE';
  const p = analysis.trade_plan;
  const { side, bias } = analysis.prediction;
  if (!p || !side || p.side !== side || (bias !== side && bias !== `STRONG ${side}`) ||
      p.entry !== analysis.price || p.entry_zone?.length !== 2) return 'NO_TRADE';
  const [low, high] = p.entry_zone;
  const levels = [p.sl, low, p.entry, high, p.tp1, p.tp2, p.tp3, p.risk_pips, p.rr_tp2];
  if (!levels.every(v => Number.isFinite(v) && v > 0) || low > p.entry || high < p.entry) return 'NO_TRADE';
  const valid = side === 'BUY'
    ? p.sl < low && high < p.tp1 && p.tp1 < p.tp2 && p.tp2 < p.tp3
    : p.sl > high && low > p.tp1 && p.tp1 > p.tp2 && p.tp2 > p.tp3;
  return valid ? side : 'NO_TRADE';
}

// A current quote can invalidate the last closed candle's plan between revisions.
export function hasCurrentPlan(analysis: AnalysisResponse | null, status: MarketStatusMeta, price?: number | null) {
  const p = analysis?.trade_plan;
  if (!analysis || !p || getDecisionVerdict(analysis, status) === 'NO_TRADE') return false;
  const current = price ?? (status.kind === 'demo' ? analysis.price : NaN);
  return current > Math.min(p.sl, p.tp1) && current < Math.max(p.sl, p.tp1);
}

export function getVerdictLabel(verdict: DecisionVerdict): string {
  if (verdict === 'BUY') return 'BUY';
  if (verdict === 'SELL') return 'SELL';
  return 'NO TRADE';
}

export function getSetupLifecycle(
  analysis: AnalysisResponse | null,
  status: MarketStatusMeta,
  verdict: DecisionVerdict
): string {
  if (status.kind === 'disconnected') return 'Connection needed';
  if (status.kind === 'closed') return 'Market closed';
  if (status.kind === 'stale') return 'Outdated snapshot';
  if (!analysis || verdict === 'NO_TRADE') return 'Waiting for a clear setup';
  return status.kind === 'demo' ? 'Simulated setup' : 'Potential setup';
}

function tfHuman(tf: string): string {
  const map: Record<string, string> = {
    M5: '5-minute',
    M15: '15-minute',
    H1: '1-hour',
    H4: '4-hour',
    D1: 'daily',
  };
  return map[tf] ?? tf;
}

/**
 * Generates a single calm, plain-English sentence explaining the current verdict.
 * Never invents signals, probabilities, or targets.
 */
export function buildPlainExplanation(
  analysis: AnalysisResponse | null,
  status: MarketStatusMeta,
  verdict: DecisionVerdict
): string {
  if (!analysis) {
    return status.detail;
  }
  const name = INSTRUMENT_META[analysis.symbol]?.name ?? analysis.symbol;
  const tf = tfHuman(analysis.timeframe);

  if (status.kind === 'disconnected') {
    return `Live prices for ${name} aren't connected right now, so no trade decision is shown.`;
  }
  if (status.kind === 'closed') {
    return `The ${name} market is closed; check back when trading reopens for a fresh setup.`;
  }
  if (status.kind === 'stale') {
    return `The latest ${name} price is out of date, so this view pauses trade ideas until fresh data arrives.`;
  }

  const trend = analysis.smc.structure_trend;
  const rsi = analysis.indicators.rsi;
  if (!status.canTradeDecision) return status.detail;
  if (verdict === 'NO_TRADE' && analysis.prediction.side) {
    return 'There is no valid setup at the current price. Wait for a fresh signal.';
  }

  if (verdict === 'BUY') {
    const momNote =
      rsi >= 70
        ? 'though momentum looks stretched after a fast move.'
        : trend === 'BULLISH'
        ? 'with buyers leading the recent structure.'
        : 'based on the combined signal score.';
    return `${name} shows a potential buy setup on the ${tf} chart, ${momNote}`;
  }

  if (verdict === 'SELL') {
    const momNote =
      rsi <= 30
        ? 'though selling looks stretched after a sharp drop.'
        : trend === 'BEARISH'
        ? 'with sellers leading the recent structure.'
        : 'based on the combined signal score.';
    return `${name} shows a potential sell setup on the ${tf} chart, ${momNote}`;
  }

  if (rsi >= 72) {
    return `${name} has risen quickly on the ${tf} chart, so chasing a move here carries extra risk.`;
  }
  if (rsi <= 28) {
    return `${name} has fallen quickly on the ${tf} chart, so waiting for price to settle is safer.`;
  }
  return `Buyers and sellers are mixed on the ${tf} ${name} chart — there is no clear edge right now.`;
}

export function getMethodLabel(analysis: AnalysisResponse | null): {
  label: string;
  isModelBased: boolean;
} {
  if (!analysis) return { label: 'No analysis yet', isModelBased: false };
  const ready = analysis.prediction.model.ready && analysis.prediction.probabilities !== null;
  if (ready) {
    return { label: 'Model + indicators', isModelBased: true };
  }
  return { label: 'Indicators only', isModelBased: false };
}

export function formatRelativeAge(epochSec?: number | null, nowMs: number = Date.now()): string {
  if (!epochSec) return '—';
  const diff = Math.max(0, Math.round(nowMs / 1000 - epochSec));
  if (diff < 5) return 'just now';
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}
