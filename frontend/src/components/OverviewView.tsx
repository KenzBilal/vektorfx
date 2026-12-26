import { ArrowUpRight, Gauge, Grid3X3, RefreshCw } from 'lucide-react';
import type { OverviewResponse, PairSymbol, Quote, Timeframe } from '../types';
import { biasTone, fmtPrice } from '../api';
import { Sparkline } from './Sparkline';
import { SessionClock } from './SessionClock';

interface OverviewViewProps {
  overview: OverviewResponse | null;
  liveQuotes: Record<string, Quote>;
  timeframe: Timeframe;
  loading: boolean;
  onSelectTimeframe: (tf: Timeframe) => void;
  onSelectSymbol: (s: PairSymbol) => void;
  onRefresh: () => void;
}

const TFS: Timeframe[] = ['M5', 'M15', 'H1', 'H4', 'D1'];

function corrColor(v: number): string {
  if (v >= 0.7) return 'rgba(16, 185, 129, 0.55)';
  if (v >= 0.3) return 'rgba(16, 185, 129, 0.25)';
  if (v <= -0.7) return 'rgba(244, 63, 94, 0.55)';
  if (v <= -0.3) return 'rgba(244, 63, 94, 0.25)';
  return 'rgba(148, 163, 184, 0.12)';
}

export function OverviewView({
  overview,
  liveQuotes,
  timeframe,
  loading,
  onSelectTimeframe,
  onSelectSymbol,
  onRefresh,
}: OverviewViewProps) {
  if (!overview) {
    return (
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="glass-panel rounded-2xl h-56 animate-pulse" />
        ))}
      </div>
    );
  }

  const usd = overview.usd_strength;

  return (
    <div className="space-y-4 animate-fade-up">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">5-Pair Market Pulse</h2>
          <p className="text-xs text-[var(--text-muted)]">
            Exclusive live scanner for AUDUSD, EURUSD, GBPUSD, NZDUSD & XAUUSD
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 bg-[var(--bg-surface)] p-1 rounded-xl border border-[var(--border-subtle)]">
            {TFS.map((tf) => (
              <button
                key={tf}
                onClick={() => onSelectTimeframe(tf)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
                  timeframe === tf ? 'bg-indigo-600 text-white' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
          <button
            onClick={onRefresh}
            className="p-2 rounded-xl glass-panel text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* 5-Card Bento Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3.5">
        {overview.cards.map((card) => {
          const q = liveQuotes[card.symbol] ?? card.quote;
          const tone = biasTone(card.bias);
          const upDay = q.change_pct >= 0;

          return (
            <button
              key={card.symbol}
              onClick={() => onSelectSymbol(card.symbol)}
              className="group text-left glass-panel rounded-2xl p-4 hover:border-indigo-500/40 hover:-translate-y-0.5 transition-all duration-200 cursor-pointer flex flex-col justify-between"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span
                        className="w-2 h-2 rounded-full"
                        style={{ backgroundColor: card.accent }}
                      />
                      <span className="text-sm font-bold tracking-tight">{card.symbol}</span>
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)] mt-0.5">{card.category}</div>
                  </div>
                  <ArrowUpRight className="w-4 h-4 text-[var(--text-muted)] group-hover:text-[var(--text-primary)] transition" />
                </div>

                <div className="mt-3 flex items-baseline justify-between gap-2">
                  <span className="font-mono-num text-lg font-bold tracking-tight">
                    {fmtPrice(q.mid, card.digits)}
                  </span>
                  <span
                    className={`font-mono-num text-[11px] font-semibold ${
                      upDay ? 'text-[var(--bull)]' : 'text-[var(--bear)]'
                    }`}
                  >
                    {upDay ? '+' : ''}
                    {q.change_pct.toFixed(2)}%
                  </span>
                </div>

                <div className="my-3 flex justify-center min-h-[40px] items-center">
                  {card.unavailable ? (
                    <span className="text-[11px] text-rose-400 font-medium text-center px-2">
                      {card.error || 'No live data'}
                    </span>
                  ) : (
                    <Sparkline
                      data={card.sparkline}
                      color={card.bias.includes('BUY') ? '#10b981' : card.bias.includes('SELL') ? '#f43f5e' : '#f59e0b'}
                      width={190}
                      height={40}
                    />
                  )}
                </div>
              </div>

              <div className="space-y-2 pt-2 border-t border-[var(--border-subtle)]">
                <div className="flex items-center justify-between gap-1">
                  <span
                    className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                      card.unavailable
                        ? 'bg-rose-500/15 text-rose-400 border-rose-500/30'
                        : `${tone.bg} ${tone.text} ${tone.border}`
                    }`}
                  >
                    {card.unavailable ? 'UNAVAILABLE' : card.bias}
                  </span>
                  <div className="flex items-center gap-1">
                    {card.freshness?.is_stale && (
                      <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-400">STALE</span>
                    )}
                    {card.freshness?.market_closed && (
                      <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-slate-500/15 text-[var(--text-secondary)]">CLOSED</span>
                    )}
                    {!card.unavailable && (
                      <span className="font-mono-num text-[11px] font-semibold text-[var(--text-secondary)]">
                        {card.confidence.toFixed(0)}% conf
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between text-[10px] font-mono-num text-[var(--text-muted)]">
                  <span>RSI {card.unavailable ? '—' : card.rsi.toFixed(0)}</span>
                  <span>ATR {card.unavailable ? '—' : `${card.atr_pips}p`}</span>
                  <span>Spr {q.spread_pips !== null && q.spread_pips !== undefined ? `${q.spread_pips.toFixed(1)}p` : '—'}</span>
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Lower Analytics Row: USD Relative Strength + Correlation Heatmap */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* USD Relative Strength */}
        <div className="glass-panel rounded-2xl p-5">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <Gauge className="w-4 h-4 text-[var(--ai-cyan)]" />
              <h3 className="text-sm font-semibold">USD Relative Strength</h3>
            </div>
            <span
              className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${
                usd.usd_index_score >= 58
                  ? 'bg-rose-500/15 text-rose-400 border-rose-500/30'
                  : usd.usd_index_score <= 42
                  ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                  : 'bg-amber-500/15 text-amber-400 border-amber-500/30'
              }`}
            >
              {usd.usd_bias} · {usd.usd_index_score.toFixed(0)}
            </span>
          </div>

          <p className="text-[11px] text-[var(--text-muted)] mb-4">
            Because all 5 pairs are quoted against USD, measuring base momentum vs USD reveals macro dollar flow instantly.
          </p>

          <div className="space-y-3">
            {usd.pairs_strength.map((p) => (
              <div key={p.symbol} className="grid grid-cols-[64px_1fr_52px] items-center gap-3">
                <span className="text-xs font-semibold flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: p.accent }} />
                  {p.base}
                </span>
                <div className="h-2.5 rounded-full bg-slate-500/15 overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-500"
                    style={{ width: `${p.score}%`, backgroundColor: p.accent }}
                  />
                </div>
                <span className="font-mono-num text-[11px] text-right font-semibold">{p.score.toFixed(1)}</span>
              </div>
            ))}
          </div>
        </div>

        {/* 5x5 Correlation Heatmap */}
        <div className="glass-panel rounded-2xl p-5">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <Grid3X3 className="w-4 h-4 text-[var(--ai-cyan)]" />
              <h3 className="text-sm font-semibold">Rolling Correlation Matrix</h3>
            </div>
            <span className="text-[10px] text-[var(--text-muted)]">
              {timeframe} returns{usd.correlation.aligned_bars ? ` · ${usd.correlation.aligned_bars} aligned bars` : ''}
            </span>
          </div>

          {usd.correlation.labels.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-[11px] font-mono-num border-separate border-spacing-1">
                <thead>
                  <tr>
                    <th className="w-16" />
                    {usd.correlation.labels.map((lbl) => (
                      <th key={lbl} className="text-[10px] text-[var(--text-muted)] font-semibold py-1">
                        {lbl.slice(0, 3)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {usd.correlation.labels.map((rowLbl, r) => (
                    <tr key={rowLbl}>
                      <td className="text-[10px] text-[var(--text-secondary)] font-semibold pr-1">
                        {rowLbl.slice(0, 3)}
                      </td>
                      {usd.correlation.matrix[r].map((val, c) => (
                        <td
                          key={c}
                          className="rounded-lg text-center py-2 font-semibold transition-colors"
                          style={{
                            backgroundColor: r === c ? 'rgba(99,102,241,0.22)' : corrColor(val),
                          }}
                        >
                          {val.toFixed(2)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="text-xs text-[var(--text-muted)] py-8 text-center">
              Insufficient synchronized bars for correlation matrix.
            </div>
          )}
        </div>
      </div>

      {/* Live Trading Session Timeline */}
      <SessionClock />
    </div>
  );
}
