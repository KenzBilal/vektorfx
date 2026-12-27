import { ArrowUpRight, RefreshCw } from 'lucide-react';
import type { OverviewResponse, PairSymbol, Quote, Timeframe } from '../types';
import { biasTone, fmtPrice } from '../api';
import { Sparkline } from './Sparkline';
import { SessionClock } from './SessionClock';
import { StatusBadge } from './StatusBadge';

interface OverviewViewProps {
  overview: OverviewResponse | null;
  error?: string | null;
  liveQuotes: Record<string, Quote>;
  timeframe: Timeframe;
  loading: boolean;
  onSelectTimeframe: (tf: Timeframe) => void;
  onSelectSymbol: (s: PairSymbol) => void;
  onRefresh: () => void;
}

const TFS: Timeframe[] = ['M5', 'M15', 'H1', 'H4', 'D1'];

function corrBg(v: number): string {
  if (v >= 0.7) return 'rgba(43, 182, 115, 0.34)';
  if (v >= 0.3) return 'rgba(43, 182, 115, 0.16)';
  if (v <= -0.7) return 'rgba(229, 83, 101, 0.34)';
  if (v <= -0.3) return 'rgba(229, 83, 101, 0.16)';
  return 'transparent';
}

export function OverviewView({
  overview,
  error,
  liveQuotes,
  timeframe,
  loading,
  onSelectTimeframe,
  onSelectSymbol,
  onRefresh,
}: OverviewViewProps) {
  if (!overview && error) {
    return (
      <div className="panel p-6 space-y-3">
        <StatusBadge label="Overview unavailable" tone="bear" dot />
        <p className="text-[12px] text-[var(--text-secondary)]">{error}</p>
        <button type="button" onClick={onRefresh} className="btn-primary">
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          Retry
        </button>
      </div>
    );
  }

  if (!overview) {
    return <div className="panel h-72 animate-pulse" aria-busy="true" />;
  }

  const usd = overview.usd_strength;

  return (
    <div className="space-y-3">
      {/* Unified header bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-[15px] font-semibold tracking-tight text-[var(--text-primary)]">Markets</h1>
          <p className="text-[11.5px] text-[var(--text-muted)]">
            {overview.is_synthetic ? 'Synthetic demo snapshot' : `Source: ${overview.source}`} · {timeframe}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <div className="flex items-center gap-0.5 p-0.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
            {TFS.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => onSelectTimeframe(tf)}
                aria-pressed={timeframe === tf}
                className={`px-2 py-1 rounded-[3px] text-[11px] font-medium transition cursor-pointer ${
                  timeframe === tf
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-strong)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] border border-transparent'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onRefresh}
            aria-label="Refresh markets"
            className="btn-secondary min-h-[32px] w-8 p-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Desktop watchlist table (>= md) */}
      <section className="hidden md:block panel overflow-x-auto">
        <table className="w-full text-[12px]">
          <thead>
            <tr className="text-left text-[11px] text-[var(--text-muted)] border-b border-[var(--border-subtle)]">
              <th className="py-2.5 px-4 font-medium">Instrument</th>
              <th className="py-2.5 px-3 font-medium text-right">Price</th>
              <th className="py-2.5 px-3 font-medium text-right">Change</th>
              <th className="py-2.5 px-3 font-medium text-right">Spread</th>
              <th className="py-2.5 px-3 font-medium">Trend</th>
              <th className="py-2.5 px-3 font-medium">Bias</th>
              <th className="py-2.5 px-3 font-medium text-right">RSI</th>
              <th className="py-2.5 px-3 font-medium text-right">ATR</th>
              <th className="py-2.5 px-3 font-medium text-center">Recent</th>
              <th className="py-2.5 px-4 font-medium text-right">Status</th>
            </tr>
          </thead>
          <tbody>
            {overview.cards.map((card) => {
              const q = liveQuotes[card.symbol]?.source === card.source ? liveQuotes[card.symbol] : card.quote;
              const tone = biasTone(card.bias);
              const upDay = q.change_pct >= 0;
              const spkColor = card.bias.includes('BUY')
                ? 'var(--bull)'
                : card.bias.includes('SELL')
                ? 'var(--bear)'
                : 'var(--text-muted)';

              return (
                <tr
                  key={card.symbol}
                  onClick={() => onSelectSymbol(card.symbol)}
                  className="border-b border-[var(--border-subtle)] last:border-0 hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                >
                  <td className="py-3 px-4">
                    <button type="button" className="font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                      {card.symbol}
                      <ArrowUpRight className="w-3.5 h-3.5 text-[var(--text-muted)]" aria-hidden="true" />
                    </button>
                    <div className="text-[10.5px] text-[var(--text-muted)]">{card.category}</div>
                  </td>
                  <td className="py-3 px-3 text-right font-mono-num font-medium">
                    {fmtPrice(q.mid, q.digits ?? card.digits)}
                  </td>
                  <td
                    className={`py-3 px-3 text-right font-mono-num ${
                      upDay ? 'text-[var(--bull)]' : 'text-[var(--bear)]'
                    }`}
                  >
                    {upDay ? '+' : ''}
                    {q.change_pct.toFixed(2)}%
                  </td>
                  <td className="py-3 px-3 text-right font-mono-num text-[var(--text-secondary)]">
                    {q.spread_pips !== null && q.spread_pips !== undefined ? `${q.spread_pips.toFixed(1)}p` : '—'}
                  </td>
                  <td className="py-3 px-3 capitalize text-[var(--text-secondary)]">
                    {card.unavailable ? '—' : card.structure_trend.toLowerCase()}
                  </td>
                  <td className="py-3 px-3">
                    {card.unavailable ? (
                      <span className="text-[var(--text-muted)]">—</span>
                    ) : (
                      <span className={`font-medium ${tone.text}`}>{card.bias}</span>
                    )}
                  </td>
                  <td className="py-3 px-3 text-right font-mono-num text-[var(--text-secondary)]">
                    {card.unavailable ? '—' : card.rsi.toFixed(0)}
                  </td>
                  <td className="py-3 px-3 text-right font-mono-num text-[var(--text-secondary)]">
                    {card.unavailable ? '—' : `${card.atr_pips}p`}
                  </td>
                  <td className="py-3 px-3">
                    <div className="flex justify-center">
                      {!card.unavailable && <Sparkline data={card.sparkline} color={spkColor} width={88} height={24} />}
                    </div>
                  </td>
                  <td className="py-3 px-4 text-right">
                    {card.unavailable ? (
                      <StatusBadge label="Unavailable" tone="bear" />
                    ) : card.source === 'DEMO' ? (
                      <StatusBadge label="Demo" tone="warn" />
                    ) : q.is_stale || card.freshness?.is_stale ? (
                      <StatusBadge label="Stale" tone="bear" />
                    ) : q.market_closed || card.freshness?.market_closed ? (
                      <StatusBadge label="Closed" tone="neutral" />
                    ) : (
                      <StatusBadge label={overview.is_synthetic ? 'Demo' : card.source} tone={overview.is_synthetic ? 'warn' : 'neutral'} />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      {/* Mobile compact watchlist rows (< md) */}
      <section className="md:hidden panel divide-y divide-[var(--border-subtle)] overflow-hidden">
        {overview.cards.map((card) => {
          const q = liveQuotes[card.symbol]?.source === card.source ? liveQuotes[card.symbol] : card.quote;
          const tone = biasTone(card.bias);
          const upDay = q.change_pct >= 0;
          return (
            <button
              key={card.symbol}
              type="button"
              onClick={() => onSelectSymbol(card.symbol)}
              className="w-full p-3.5 text-left flex items-center justify-between gap-3 hover:bg-[var(--bg-hover)] active:bg-[var(--bg-elevated)] transition cursor-pointer"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-semibold text-[var(--text-primary)]">{card.symbol}</span>
                  {card.unavailable ? (
                    <StatusBadge label="Unavailable" tone="bear" />
                  ) : card.source !== 'DEMO' && (q.market_closed || card.freshness?.market_closed) ? (
                    <StatusBadge label="Closed" tone="neutral" />
                  ) : q.is_stale || card.freshness?.is_stale ? (
                    <StatusBadge label="Stale" tone="warn" />
                  ) : (
                    <span className={`text-[11px] font-medium ${tone.text}`}>{card.bias}</span>
                  )}
                </div>
                <div className="mt-1 flex items-center gap-2 text-[11px] font-mono-num text-[var(--text-muted)]">
                  <span>{card.unavailable ? card.error || 'No feed' : `RSI ${card.rsi.toFixed(0)} · ATR ${card.atr_pips}p`}</span>
                </div>
              </div>
              <div className="text-right shrink-0 font-mono-num">
                <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                  {fmtPrice(q.mid, q.digits ?? card.digits)}
                </div>
                <div className={`text-[11px] ${upDay ? 'text-[var(--bull)]' : 'text-[var(--bear)]'}`}>
                  {upDay ? '+' : ''}
                  {q.change_pct.toFixed(2)}%
                </div>
              </div>
            </button>
          );
        })}
      </section>

      {/* USD strength + Correlation */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <section className="panel p-4">
          <div className="flex items-center justify-between gap-2 mb-3">
            <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">USD relative strength</h2>
            <StatusBadge
              label={`${usd.usd_bias} · ${usd.usd_index_score.toFixed(0)}`}
              tone={usd.usd_index_score >= 58 ? 'bear' : usd.usd_index_score <= 42 ? 'bull' : 'neutral'}
            />
          </div>
          <div className="space-y-2.5">
            {usd.pairs_strength.map((p) => (
              <div key={p.symbol} className="grid grid-cols-[54px_1fr_44px] items-center gap-3">
                <span className="text-[12px] font-medium text-[var(--text-secondary)]">{p.base}</span>
                <div className="h-2 rounded-[2px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] overflow-hidden">
                  <div
                    className="h-full"
                    style={{
                      width: `${p.score}%`,
                      backgroundColor: p.score >= 55 ? 'var(--bull)' : p.score <= 45 ? 'var(--bear)' : 'var(--text-muted)',
                    }}
                  />
                </div>
                <span className="font-mono-num text-[11.5px] text-right text-[var(--text-primary)]">
                  {p.score.toFixed(1)}
                </span>
              </div>
            ))}
          </div>
        </section>

        <section className="panel p-4">
          <div className="flex items-center justify-between gap-2 mb-3">
            <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">Return correlation</h2>
            <span className="text-[11px] text-[var(--text-muted)]">
              {timeframe}
              {usd.correlation.aligned_bars ? ` · ${usd.correlation.aligned_bars} aligned bars` : ''}
            </span>
          </div>
          {usd.correlation.labels.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-[11px] font-mono-num border-separate border-spacing-1">
                <thead>
                  <tr>
                    <th className="w-12" />
                    {usd.correlation.labels.map((lbl) => (
                      <th key={lbl} className="text-[10.5px] font-sans font-medium text-[var(--text-muted)] py-1">
                        {lbl.slice(0, 3)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {usd.correlation.labels.map((rowLbl, r) => (
                    <tr key={rowLbl}>
                      <td className="text-[10.5px] font-sans font-medium text-[var(--text-secondary)] pr-1">
                        {rowLbl.slice(0, 3)}
                      </td>
                      {usd.correlation.matrix[r].map((val, c) => (
                        <td
                          key={c}
                          className="rounded-[3px] border border-[var(--border-subtle)] text-center py-1.5 font-medium"
                          style={{
                            backgroundColor: r === c ? 'var(--bg-elevated)' : corrBg(val),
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
            <p className="text-[12px] text-[var(--text-muted)] py-6 text-center">
              Insufficient synchronized timestamps for correlation.
            </p>
          )}
        </section>
      </div>

      <SessionClock />
    </div>
  );
}
