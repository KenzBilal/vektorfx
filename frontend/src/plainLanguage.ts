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
  if (marketClosed) {
    return {
      kind: 'closed',
      label: 'Market closed',
      shortLabel: 'Closed',
      tone: 'neutral',
      detail: 'This market is currently closed. Levels reflect the last completed session.',
      canTradeDecision: false,
    };
  }
  if (source === 'MT5' && (isStale || !isLive)) {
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
      detail: 'Streaming verified read-only quotes and closed candles from MetaTrader 5.',
      canTradeDecision: true,
    };
  }
  if (source === 'CSV') {
    return {
      kind: 'csv',
      label: 'Uploaded CSV',
      shortLabel: 'CSV',
      tone: 'neutral',
      detail: 'Analysis is based on your imported historical file, not live quotes.',
      canTradeDecision: true,
    };
  }
  if (source === 'MARKET') {
    return {
      kind: 'delayed',
      label: 'Delayed feed',
      shortLabel: 'Delayed',
      tone: 'neutral',
      detail: 'Public third-party quotes may lag broker prices.',
      canTradeDecision: true,
    };
  }
  if (source === 'DEMO' || isSynthetic) {
    return {
      kind: 'demo',
      label: 'Demo data',
      shortLabel: 'Demo',
      tone: 'warn',
      detail: 'Simulated prices for exploring the app — not live broker data.',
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
  if (!analysis.trade_plan) return 'NO_TRADE';
  if (analysis.prediction.side === 'BUY') return 'BUY';
  if (analysis.prediction.side === 'SELL') return 'SELL';
  return 'NO_TRADE';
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
  return 'Potential setup';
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
  const modelReady = analysis.prediction.model.ready && analysis.prediction.probabilities !== null;

  if (verdict === 'BUY') {
    const momNote =
      rsi >= 70
        ? 'though momentum looks stretched after a fast move.'
        : trend === 'BULLISH'
        ? 'with buyers leading the recent structure.'
        : 'as upward momentum starts to build.';
    const srcNote = modelReady ? ' Both trend rules and the trained model lean higher.' : '';
    return `${name} shows a potential buy setup on the ${tf} chart, ${momNote}${srcNote}`;
  }

  if (verdict === 'SELL') {
    const momNote =
      rsi <= 30
        ? 'though selling looks stretched after a sharp drop.'
        : trend === 'BEARISH'
        ? 'with sellers leading the recent structure.'
        : 'as downward pressure starts to build.';
    const srcNote = modelReady ? ' Both trend rules and the trained model lean lower.' : '';
    return `${name} shows a potential sell setup on the ${tf} chart, ${momNote}${srcNote}`;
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
