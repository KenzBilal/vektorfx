import { useMemo, useState } from 'react';
import {
  Bell,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import type {
  AnalysisResponse,
  MTFResponse,
  PairSymbol,
  SignalRecord,
  Timeframe,
} from '../types';
import { biasTone, calculatePositionSize, fmtPrice, fmtUtcTime, savedDigits } from '../api';
import { ProChart, type ChartOverlays } from './ProChart';
import { SubOscillator } from './SubOscillator';
import { Sheet } from './Sheet';
import { StatusBadge } from './StatusBadge';
import { Timeframes } from './Selectors';

const OVERLAY_ITEMS: Array<{ key: keyof ChartOverlays; label: string; desc: string }> = [
  { key: 'emas', label: 'EMAs', desc: '20 / 50 / 200 exponential moving averages' },
  { key: 'bb', label: 'Bollinger', desc: '20-period ±2σ volatility bands' },
  { key: 'sr', label: 'S / R', desc: 'Clustered support and resistance lines' },
  { key: 'smc', label: 'Structure', desc: 'BOS / CHoCH, latest FVG and order block' },
  { key: 'signal', label: 'Setup levels', desc: 'Entry, stop loss, TP1 and TP2 (when directional)' },
  { key: 'forecast', label: 'Model band', desc: 'Illustrative scenario, not a confidence interval' },
  { key: 'volume', label: 'Volume', desc: 'Tick volume histogram beneath candles' },
];

type DockTab = 'MTF' | 'SMC' | 'RSI' | 'MACD' | 'JOURNAL';

interface AnalyzeViewProps {
  symbol: PairSymbol;
  analysis: AnalysisResponse | null;
  analysisError: string | null;
  mtf: MTFResponse | null;
  signals: SignalRecord[];
  timeframe: Timeframe;
  loading: boolean;
  updating?: boolean;
  theme: 'dark' | 'light';
  livePrice?: number | null;
  spreadPips?: number;
  balance: number;
  riskPct: number;
  onChangeRisk: (balance: number, riskPct: number) => void;
  onSelectTimeframe: (tf: Timeframe) => void;
  onRefresh: () => void;
  onSaveSignal?: () => Promise<void>;
  onUpdateSignalStatus?: (id: number, status: string, pnl_r?: number) => Promise<void>;
  onDeleteSignal?: (id: number) => Promise<void>;
  onOpenAlert?: () => void;
  onOpenConnections: () => void;
  onNotify: (msg: string) => void;
}

export function AnalyzeView({
  symbol,
  analysis,
  analysisError,
  mtf,
  signals,
  timeframe,
  loading,
  updating,
  theme,
  livePrice,
  spreadPips,
  balance,
  riskPct,
  onChangeRisk,
  onSelectTimeframe,
  onRefresh,
  onSaveSignal,
  onUpdateSignalStatus,
  onDeleteSignal,
  onOpenAlert,
  onOpenConnections,
  onNotify,
}: AnalyzeViewProps) {
  const [overlays, setOverlays] = useState<ChartOverlays>({
    emas: true,
    bb: false,
    sr: true,
    smc: false,
    signal: true,
    forecast: false,
    volume: true,
  });
  const [dockTab, setDockTab] = useState<DockTab>(onSaveSignal ? 'MTF' : 'SMC');
  const [dockOpen, setDockOpen] = useState(true);
  const [showOverlaySheet, setShowOverlaySheet] = useState(false);
  const [showBreakdown, setShowBreakdown] = useState(false);
  const [showIndicators, setShowIndicators] = useState(false);
  const [copiedPlan, setCopiedPlan] = useState(false);
  const [saving, setSaving] = useState(false);

  const toggleOverlay = (k: keyof ChartOverlays) =>
    setOverlays((prev) => ({ ...prev, [k]: !prev[k] }));

  const riskResult = useMemo(() => {
    if (!analysis || !analysis.trade_plan) return null;
    return calculatePositionSize({
      balance,
      riskPct,
      stopPips: analysis.trade_plan.risk_pips,
      symbol: analysis.symbol,
      spreadPips,
    });
  }, [analysis, balance, riskPct, spreadPips]);

  const handleCopyPlan = async () => {
    if (!analysis || !analysis.trade_plan || !riskResult) return;
    const tp = analysis.trade_plan;
    const d = analysis.digits;
    const sizeLine = riskResult.allowed
      ? `Lots (${riskPct}% of $${balance}): ${riskResult.recommended_lots.toFixed(2)} (est. loss $${riskResult.actual_estimated_loss.toFixed(2)})`
      : `Size refused: ${riskResult.reason}`;
    const text = [
      `VektorFX ${analysis.symbol} ${analysis.timeframe} [${analysis.source}] — ${analysis.prediction.bias}`,
      `Entry: ${fmtPrice(tp.entry, d)}`,
      `SL: ${fmtPrice(tp.sl, d)} (${tp.risk_pips} pips)`,
      `TP1: ${fmtPrice(tp.tp1, d)} | TP2: ${fmtPrice(tp.tp2, d)} | TP3: ${fmtPrice(tp.tp3, d)}`,
      `R:R (TP2): 1:${tp.rr_tp2} | ${sizeLine}`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      onNotify('Clipboard unavailable.');
      return;
    }
    setCopiedPlan(true);
    onNotify('Setup copied to clipboard.');
    setTimeout(() => setCopiedPlan(false), 1600);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveSignal?.();
    } finally {
      setSaving(false);
    }
  };

  // Explicit error / unavailable state (never shows fake placeholder charts)
  if (!analysis && analysisError) {
    return (
      <div role="alert" className="panel p-6 sm:p-8 flex flex-col items-start gap-3">
        <div className="max-w-60"><Timeframes value={timeframe} select={onSelectTimeframe} /></div>
        <StatusBadge label="Data unavailable" tone="bear" dot />
        <h1 className="text-[15px] font-semibold text-[var(--text-primary)]">
          Unable to load {symbol} ({timeframe})
        </h1>
        <p className="text-[12px] text-[var(--text-secondary)] max-w-xl leading-relaxed">
          {analysisError}
        </p>
        <div className="flex flex-wrap gap-2 pt-1">
          <button type="button" onClick={onRefresh} className="btn-primary">
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Retry
          </button>
          <button type="button" onClick={onOpenConnections} className="btn-secondary">
            {onSaveSignal ? 'Check connections' : 'Disconnect reader'}
          </button>
        </div>
      </div>
    );
  }

  if (!analysis) {
    return (
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_344px] gap-3">
        <section className="panel min-h-[460px] p-3 space-y-3">
          <div className="max-w-60"><Timeframes value={timeframe} select={onSelectTimeframe} /></div>
          <p className="text-sm" role="status">Loading {symbol} · {timeframe}…</p>
        </section>
      </div>
    );
  }

  const tone = biasTone(analysis.prediction.bias);
  const d = analysis.digits;
  const displayPrice = livePrice ?? analysis.price;
  const modelReady = analysis.prediction.model.ready && analysis.prediction.probabilities !== null;
  const availableLayers = OVERLAY_ITEMS.filter(({ key }) =>
    key !== 'forecast' || modelReady);
  const unavailable = (key: keyof ChartOverlays) => key === 'signal' && !analysis.trade_plan;
  const activeOverlayCount = availableLayers.filter(({ key }) => overlays[key] && !unavailable(key)).length;
  const scoreValue = analysis.prediction.confluence_score ?? analysis.prediction.confidence;

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_344px] gap-3 items-start">
      {/* PRIMARY COLUMN: Chart + Collapsible Research Dock */}
      <div className="flex flex-col gap-3 min-w-0">
        <section className="panel overflow-hidden flex flex-col">
          {/* Chart Control Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <div className="flex flex-wrap items-center gap-3 min-w-0">
              <div className="flex flex-wrap items-baseline gap-2 min-w-0">
                <h1 className="text-[14px] font-semibold tracking-tight text-[var(--text-primary)]">
                  {analysis.symbol}
                </h1>
                <span className="font-mono-num text-[14px] font-semibold text-[var(--text-primary)]">
                  {fmtPrice(displayPrice, d)}
                </span>
                {spreadPips !== undefined && spreadPips !== null && (
                  <span className="hidden sm:inline font-mono-num text-[11px] text-[var(--text-muted)]">
                    Spr {spreadPips.toFixed(1)}p
                  </span>
                )}
              </div>

              <div className="hidden md:block w-60 max-w-full">
                <Timeframes value={timeframe} select={onSelectTimeframe} />
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              {/* Desktop concise overlay toggles */}
              <div className="hidden xl:flex flex-wrap items-center gap-1">
                {availableLayers.map(({ key, label }) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => toggleOverlay(key)}
                    disabled={unavailable(key)}
                    title={unavailable(key) ? 'No current setup' : undefined}
                    aria-pressed={overlays[key] && !unavailable(key)}
                    className={`disabled:cursor-default disabled:line-through px-2 min-h-[28px] rounded-[4px] text-[11px] font-medium border transition cursor-pointer ${
                      overlays[key] && !unavailable(key)
                        ? 'bg-[var(--bg-elevated)] border-[var(--border-strong)] text-[var(--text-primary)]'
                        : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {/* Mobile & tablet Overlays bottom sheet trigger */}
              <button
                type="button"
                onClick={() => setShowOverlaySheet(true)}
                className="xl:hidden btn-secondary min-h-[32px] px-2.5 text-[11px]"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Layers ({activeOverlayCount})</span>
              </button>

              {onOpenAlert && (
                <button
                  type="button"
                  onClick={onOpenAlert}
                  aria-label="Create price alert"
                  title="Price alert"
                  className="btn-secondary min-h-[32px] w-8 p-0"
                >
                  <Bell className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              )}

              <button
                type="button"
                onClick={onRefresh}
                aria-busy={loading}
                aria-label="Refresh analysis"
                title="Refresh analysis"
                className="btn-secondary min-h-[32px] w-8 p-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Mobile timeframe row */}
          <div className="md:hidden px-2 py-1.5 border-b border-[var(--border-subtle)]">
            <Timeframes value={timeframe} select={onSelectTimeframe} />
          </div>

          {/* Honest data notice strip (proxy / synthetic / stale / market closed) */}
          {(analysis.freshness?.instrument_note || analysis.freshness?.is_stale || analysis.freshness?.market_closed || analysis.is_synthetic) && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--gold-soft)] text-[11px] text-[var(--gold)]">
              {analysis.is_synthetic && (
                <span>Synthetic demo data — not real broker quotes.</span>
              )}
              {analysis.freshness?.is_stale && <span>Feed is stale.</span>}
              {analysis.freshness?.market_closed && <span>Market closed.</span>}
              {analysis.freshness?.instrument_note && <span>{analysis.freshness.instrument_note}</span>}
            </div>
          )}

          {/* Chart Canvas */}
          <div className="h-[340px] sm:h-[420px] xl:h-[500px] w-full bg-[var(--bg-surface)]">
            <ProChart analysis={analysis} overlays={overlays} theme={theme} livePrice={livePrice} />
          </div>

          {updating && <p role="status" className="px-3 py-2 text-[12px]">Updating closed candles…</p>}
          {/* Compact Telemetry Footer */}
          <div hidden={updating} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] font-mono-num text-[var(--text-muted)]">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
              <span>ATR {analysis.indicators.atr_pips != null ? `${analysis.indicators.atr_pips}p` : '—'}</span>
              <span>RSI {analysis.indicators.rsi.toFixed(1)}</span>
              <span>ADX {analysis.indicators.adx?.toFixed(1) ?? '—'}</span>
              <span>
                Structure{' '}
                <strong
                  className={
                    analysis.smc.structure_trend === 'BULLISH'
                      ? 'text-[var(--bull)]'
                      : analysis.smc.structure_trend === 'BEARISH'
                      ? 'text-[var(--bear)]'
                      : 'text-[var(--text-secondary)]'
                  }
                >
                  {analysis.smc.structure_trend.toLowerCase()}
                </strong>
              </span>
            </div>
            {analysis.freshness?.last_candle_at && (
              <span className="text-[10.5px]">Last bar {fmtUtcTime(analysis.freshness.last_candle_at)}</span>
            )}
          </div>
        </section>

        {/* Collapsible Secondary Research Dock */}
        <section hidden={updating} className="panel overflow-hidden">
          <div className="flex items-center justify-between gap-2 px-2 sm:px-3 border-b border-[var(--border-subtle)]">
            <div role="tablist" aria-label="Analysis panels"
              onKeyDown={event => {
                const tabs = Array.from(event.currentTarget.querySelectorAll('button'));
                const index = tabs.indexOf(event.target as HTMLButtonElement);
                const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 }[event.key];
                if (next === undefined) return;
                event.preventDefault();
                const tab = tabs[(next + tabs.length) % tabs.length];
                tab.focus();
                tab.click();
              }}
              className="flex items-center gap-0.5 overflow-x-auto no-scrollbar">
              {(
                [
                  { id: 'MTF', label: 'Multi-TF' },
                  { id: 'SMC', label: 'Structure' },
                  { id: 'RSI', label: 'RSI' },
                  { id: 'MACD', label: 'MACD' },
                  { id: 'JOURNAL', label: `Journal (${signals.length})` },
                ] as const
              ).map((t) => {
                if (!onSaveSignal && (t.id === 'JOURNAL' || t.id === 'MTF')) return null;
                const active = dockTab === t.id && dockOpen;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    id={`dock-${t.id}`}
                    aria-controls="research-panel"
                    tabIndex={dockTab === t.id ? 0 : -1}
                    aria-selected={active}
                    onClick={() => {
                      setDockTab(t.id);
                      setDockOpen(true);
                    }}
                    className={`relative shrink-0 px-2.5 min-h-[38px] text-[12px] font-medium whitespace-nowrap transition cursor-pointer ${
                      active
                        ? 'text-[var(--text-primary)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {t.label}
                    {active && (
                      <span className="absolute bottom-0 left-2.5 right-2.5 h-[2px] bg-[var(--text-primary)]" />
                    )}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => setDockOpen((o) => !o)}
              aria-expanded={dockOpen}
              aria-label={dockOpen ? 'Collapse research panel' : 'Expand research panel'}
              className="btn-ghost w-8 h-8 p-0 shrink-0"
            >
              {dockOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
            </button>
          </div>

          {dockOpen && (
            <div id="research-panel" role="tabpanel" tabIndex={0} aria-labelledby={`dock-${dockTab}`} className="p-3 sm:p-4">
              {dockTab === 'RSI' && <SubOscillator bars={analysis.bars} mode="RSI" theme={theme} />}
              {dockTab === 'MACD' && <SubOscillator bars={analysis.bars} mode="MACD" theme={theme} />}

              {dockTab === 'MTF' && (
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                    <span className="text-[12px] text-[var(--text-secondary)]">
                      Timeframe alignment · <strong className="text-[var(--text-primary)]">{analysis.symbol}</strong>
                    </span>
                    {mtf && (
                      <StatusBadge
                        label={`${mtf.alignment} (${mtf.bull_count}↑ / ${mtf.bear_count}↓)`}
                        tone={
                          mtf.alignment.includes('BUY') || mtf.alignment.includes('BULL')
                            ? 'bull'
                            : mtf.alignment.includes('SELL') || mtf.alignment.includes('BEAR')
                            ? 'bear'
                            : 'neutral'
                        }
                      />
                    )}
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                    {!mtf?.rows.length && <p className="col-span-full text-xs">Timeframe comparison unavailable.</p>}
                    {(mtf?.rows ?? []).map((r) => {
                      const rt = biasTone(r.bias);
                      return (
                        <button
                          key={r.timeframe}
                          type="button"
                          onClick={() => onSelectTimeframe(r.timeframe)}
                          className={`text-left p-2.5 rounded-md border transition cursor-pointer ${
                            r.timeframe === timeframe
                              ? 'bg-[var(--bg-elevated)] border-[var(--border-strong)]'
                              : 'bg-[var(--bg-canvas)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                          }`}
                        >
                          <div className="flex items-center justify-between mb-1">
                            <span className="text-[12px] font-semibold">{r.timeframe}</span>
                            <span className="font-mono-num text-[10px] text-[var(--text-muted)]">
                              {r.unavailable ? '—' : `RSI ${r.rsi.toFixed(0)}`}
                            </span>
                          </div>
                          <div className={`text-[11px] font-semibold ${rt.text}`}>
                            {r.unavailable ? 'Unavailable' : r.bias}
                          </div>
                          <div className="mt-1 text-[10px] text-[var(--text-muted)] capitalize">
                            {r.unavailable ? '—' : r.structure.toLowerCase()}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {dockTab === 'SMC' && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[12px]">
                  <div className="p-3 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)]">
                    <div className="text-[11px] font-medium text-[var(--text-secondary)] mb-2">
                      Support & resistance
                    </div>
                    <div className="space-y-1.5 font-mono-num text-[11px]">
                      {analysis.smc.sr_zones.length > 0 ? (
                        analysis.smc.sr_zones.map((z, i) => (
                          <div key={i} className="flex items-center justify-between">
                            <span className={z.role === 'SUPPORT' ? 'text-[var(--bull)]' : 'text-[var(--bear)]'}>
                              {z.role === 'SUPPORT' ? 'SUP' : 'RES'} {fmtPrice(z.price, d)}
                            </span>
                            <span className="text-[var(--text-muted)]">
                              {z.touches}x · {z.distance_pips > 0 ? '+' : ''}
                              {z.distance_pips}p
                            </span>
                          </div>
                        ))
                      ) : (
                        <div className="text-[var(--text-muted)] font-sans">No clustered zones detected.</div>
                      )}
                    </div>
                  </div>

                  <div className="p-3 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)]">
                    <div className="text-[11px] font-medium text-[var(--text-secondary)] mb-2">
                      Unmitigated FVG & order blocks
                    </div>
                    <div className="space-y-1.5 font-mono-num text-[11px]">
                      {analysis.smc.fvgs.slice(-3).map((f, i) => (
                        <div key={`f-${i}`} className="flex items-center justify-between gap-2">
                          <span className="text-[var(--text-secondary)]">
                            {f.type === 'BULLISH_FVG' ? 'Bull FVG' : 'Bear FVG'}
                          </span>
                          <span className="text-[var(--text-primary)]">
                            {fmtPrice(f.bottom, d)}–{fmtPrice(f.top, d)}
                          </span>
                        </div>
                      ))}
                      {analysis.smc.order_blocks.slice(-2).map((ob, i) => (
                        <div key={`ob-${i}`} className="flex items-center justify-between gap-2">
                          <span className={ob.type === 'BULLISH_OB' ? 'text-[var(--bull)]' : 'text-[var(--bear)]'}>
                            {ob.type === 'BULLISH_OB' ? 'Bull OB' : 'Bear OB'}
                          </span>
                          <span className="text-[var(--text-primary)]">
                            {fmtPrice(ob.bottom, d)}–{fmtPrice(ob.top, d)}
                          </span>
                        </div>
                      ))}
                      {analysis.smc.fvgs.length === 0 && analysis.smc.order_blocks.length === 0 && (
                        <div className="text-[var(--text-muted)] font-sans">None active on current window.</div>
                      )}
                    </div>
                  </div>

                  <div className="p-3 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)]">
                    <div className="text-[11px] font-medium text-[var(--text-secondary)] mb-2">
                      Daily pivots & patterns
                    </div>
                    {Object.keys(analysis.smc.pivots).length > 0 ? (
                      <div className="grid grid-cols-[repeat(auto-fit,minmax(5rem,1fr))] gap-1 font-mono-num text-[10.5px] mb-2">
                        {Object.entries(analysis.smc.pivots).map(([k, v]) => (
                          <div
                            key={k}
                            className="px-1.5 py-1 rounded-[3px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-center"
                          >
                            <span className="text-[var(--text-muted)] mr-1">{k}</span>
                            <span>{fmtPrice(v, d)}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[11px] text-[var(--text-muted)] mb-2">
                        Requires two completed UTC days.
                      </p>
                    )}
                    <div className="flex flex-wrap gap-1.5">
                      {analysis.smc.patterns.length ? (
                        analysis.smc.patterns.map((p, i) => (
                          <StatusBadge
                            key={i}
                            label={p.name}
                            tone={p.bias === 'BULLISH' ? 'bull' : p.bias === 'BEARISH' ? 'bear' : 'neutral'}
                          />
                        ))
                      ) : (
                        <span className="text-[11px] text-[var(--text-muted)]">No pattern on latest bar.</span>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {dockTab === 'JOURNAL' && onUpdateSignalStatus && onDeleteSignal && (
                <div>
                  {signals.length === 0 ? (
                    <div className="py-6 text-center text-[12px] text-[var(--text-muted)]">
                      No saved setups yet. Save a directional setup from the right panel to track outcomes.
                    </div>
                  ) : (
                    <>
                      {/* Mobile card list */}
                      <div className="sm:hidden space-y-2">
                        {signals.map((s) => {
                          const sd = savedDigits(s.symbol, s.entry, s.sl, s.tp2);
                          return (
                            <div
                              key={s.id}
                              className="p-3 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)] space-y-2"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[12px] font-semibold">
                                  {s.symbol}{' '}
                                  <span className="text-[var(--text-muted)] font-normal">{s.timeframe}</span>
                                </span>
                                <StatusBadge
                                  label={s.status}
                                  tone={s.status === 'HIT_TP' ? 'bull' : s.status === 'HIT_SL' ? 'bear' : 'neutral'}
                                />
                              </div>
                              <div className="grid grid-cols-3 gap-2 font-mono-num text-[11px]">
                                <div>
                                  <div className="text-[10px] font-sans text-[var(--text-muted)]">Entry</div>
                                  {fmtPrice(s.entry, sd)}
                                </div>
                                <div>
                                  <div className="text-[10px] font-sans text-[var(--text-muted)]">SL</div>
                                  <span className="text-[var(--bear)]">{fmtPrice(s.sl, sd)}</span>
                                </div>
                                <div>
                                  <div className="text-[10px] font-sans text-[var(--text-muted)]">TP2</div>
                                  <span className="text-[var(--bull)]">{fmtPrice(s.tp2, sd)}</span>
                                </div>
                              </div>
                              <div className="flex items-center justify-between pt-1 border-t border-[var(--border-subtle)]">
                                <span className={`text-[11px] font-medium ${biasTone(s.bias).text}`}>{s.bias}</span>
                                <div className="flex items-center gap-1.5">
                                  {s.status === 'OPEN' && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => onUpdateSignalStatus(s.id, 'HIT_TP', s.rr)}
                                        className="btn-secondary min-h-[28px] px-2 text-[11px] text-[var(--bull)]"
                                      >
                                        TP
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => onUpdateSignalStatus(s.id, 'HIT_SL', -1)}
                                        className="btn-secondary min-h-[28px] px-2 text-[11px] text-[var(--bear)]"
                                      >
                                        SL
                                      </button>
                                    </>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => onDeleteSignal(s.id)}
                                    aria-label="Delete signal"
                                    className="btn-ghost w-7 h-7 p-0 hover:text-[var(--bear)]"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {/* Desktop table */}
                      <div className="hidden sm:block overflow-x-auto">
                        <table className="w-full text-[11.5px] font-mono-num">
                          <thead>
                            <tr className="text-left text-[var(--text-muted)] border-b border-[var(--border-subtle)] font-sans">
                              <th className="py-2 pr-3 font-medium">Pair / TF</th>
                              <th className="py-2 pr-3 font-medium">Bias</th>
                              <th className="py-2 pr-3 font-medium">Entry</th>
                              <th className="py-2 pr-3 font-medium">SL</th>
                              <th className="py-2 pr-3 font-medium">TP2</th>
                              <th className="py-2 pr-3 font-medium">Status</th>
                              <th className="py-2 text-right font-medium">Actions</th>
                            </tr>
                          </thead>
                          <tbody>
                            {signals.map((s) => {
                              const sd = savedDigits(s.symbol, s.entry, s.sl, s.tp2);
                              return (
                                <tr key={s.id} className="border-b border-[var(--border-subtle)] last:border-0 hover:bg-[var(--bg-hover)]">
                                  <td className="py-2 pr-3 font-sans font-medium">
                                    {s.symbol}{' '}
                                    <span className="text-[var(--text-muted)] font-normal">{s.timeframe}</span>
                                  </td>
                                  <td className={`py-2 pr-3 font-sans font-medium ${biasTone(s.bias).text}`}>
                                    {s.bias}
                                  </td>
                                  <td className="py-2 pr-3">{fmtPrice(s.entry, sd)}</td>
                                  <td className="py-2 pr-3 text-[var(--bear)]">{fmtPrice(s.sl, sd)}</td>
                                  <td className="py-2 pr-3 text-[var(--bull)]">{fmtPrice(s.tp2, sd)}</td>
                                  <td className="py-2 pr-3 font-sans">
                                    <StatusBadge
                                      label={s.status}
                                      tone={s.status === 'HIT_TP' ? 'bull' : s.status === 'HIT_SL' ? 'bear' : 'neutral'}
                                    />
                                  </td>
                                  <td className="py-2 text-right whitespace-nowrap space-x-1 font-sans">
                                    {s.status === 'OPEN' && (
                                      <>
                                        <button
                                          type="button"
                                          onClick={() => onUpdateSignalStatus(s.id, 'HIT_TP', s.rr)}
                                          className="btn-secondary min-h-[26px] px-2 text-[11px] text-[var(--bull)]"
                                        >
                                          TP
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => onUpdateSignalStatus(s.id, 'HIT_SL', -1)}
                                          className="btn-secondary min-h-[26px] px-2 text-[11px] text-[var(--bear)]"
                                        >
                                          SL
                                        </button>
                                      </>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => onDeleteSignal(s.id)}
                                      aria-label="Delete signal"
                                      className="btn-ghost w-7 h-7 p-0 align-middle hover:text-[var(--bear)]"
                                    >
                                      <Trash2 className="w-3.5 h-3.5 inline" aria-hidden="true" />
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {/* RIGHT RAIL: Research Summary + Setup & Risk Calculator */}
      <aside hidden={updating} className="flex flex-col gap-3 min-w-0 xl:sticky xl:top-[92px]">
        {/* 1. Signal Summary — crisp tabular, zero fake gauge */}
        <section className="panel p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[12px] font-semibold text-[var(--text-primary)]">Market bias</h2>
            <span className="text-[11px] font-mono-num text-[var(--text-muted)]">
              {analysis.timeframe} · {analysis.prediction.horizon_bars} bars
            </span>
          </div>

          <div className="flex items-baseline justify-between gap-3">
            <span className={`text-[18px] font-semibold tracking-tight ${analysis.trade_plan ? tone.text : ''}`}>
              {analysis.trade_plan ? analysis.prediction.bias : 'NO TRADE'}
            </span>
            <span className="font-mono-num text-[12px] text-[var(--text-secondary)]">
              Direction {scoreValue.toFixed(0)}/100
            </span>
          </div>

          {!analysis.trade_plan && (
            <p className="text-xs text-[var(--text-secondary)]">Indicator bias at last bar · {analysis.prediction.bias}</p>
          )}
          {/* Simple flat confluence bar */}
          <div className="h-1.5 w-full rounded-[2px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] overflow-hidden">
            <div
              className="h-full"
              style={{ width: `${Math.max(0, Math.min(100, scoreValue))}%`, backgroundColor: tone.color }}
            />
          </div>

          {/* Trained ML section — strictly honest */}
          {modelReady && analysis.prediction.probabilities ? (
            <div className="pt-2 border-t border-[var(--border-subtle)] space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-[var(--text-secondary)] font-medium">{analysis.prediction.model.calibrated ? 'Calibrated estimates' : 'Uncalibrated scores'}</span>
                <span className="font-mono-num text-[var(--text-muted)]">
                  {analysis.prediction.model.oos_accuracy != null && `OOS ${analysis.prediction.model.oos_accuracy.toFixed(1)}%`}
                  {analysis.prediction.model.baseline_accuracy !== undefined &&
                  analysis.prediction.model.baseline_accuracy !== null
                    ? ` (base ${analysis.prediction.model.baseline_accuracy.toFixed(1)}%)`
                    : ''}
                </span>
              </div>
              <div className="flex justify-between font-mono-num text-[10.5px]">
                <span className="text-[var(--bull)]">Up {analysis.prediction.probabilities.up.toFixed(0)}%</span>
                <span className="text-[var(--text-muted)]">Flat {analysis.prediction.probabilities.flat.toFixed(0)}%</span>
                <span className="text-[var(--bear)]">Dn {analysis.prediction.probabilities.down.toFixed(0)}%</span>
              </div>
              <div className="h-1.5 w-full rounded-[2px] overflow-hidden flex bg-[var(--bg-elevated)]">
                <div style={{ width: `${analysis.prediction.probabilities.up}%`, background: 'var(--bull)' }} />
                <div style={{ width: `${analysis.prediction.probabilities.flat}%`, background: 'var(--border-strong)' }} />
                <div style={{ width: `${analysis.prediction.probabilities.down}%`, background: 'var(--bear)' }} />
              </div>
            </div>
          ) : (
            <div className="pt-2 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2 text-[11px]">
              <span className="text-[var(--text-muted)]">{analysis.prediction.model.calibrated ? 'Calibrated estimates' : 'Uncalibrated scores'}</span>
              <span className="text-[var(--text-secondary)]">Unavailable (rules only)</span>
            </div>
          )}

          {/* Concise thesis */}
          {analysis.prediction.thesis.length > 0 && (
            <ul className="pt-2 border-t border-[var(--border-subtle)] space-y-1.5">
              {analysis.prediction.thesis.slice(0, 3).map((line, i) => (
                <li key={i} className="text-[11.5px] text-[var(--text-secondary)] leading-snug flex gap-2">
                  <span className="text-[var(--text-muted)] select-none">–</span>
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          )}

          {/* Progressive disclosure: Confluence pillars & raw indicators */}
          <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
            <button
              type="button"
              onClick={() => setShowBreakdown((s) => !s)}
              aria-expanded={showBreakdown}
              className="w-full flex items-center justify-between text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer py-0.5"
            >
              <span>Confluence breakdown</span>
              {showBreakdown ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
            {showBreakdown && (
              <div className="space-y-2 pt-1">
                {analysis.prediction.pillars.map((p) => {
                  const col = p.score >= 55 ? 'var(--bull)' : p.score <= 45 ? 'var(--bear)' : 'var(--gold)';
                  return (
                    <div key={p.label}>
                      <div className="flex items-center justify-between text-[11px] mb-1">
                        <span className="text-[var(--text-secondary)]">
                          {p.label} <span className="text-[var(--text-muted)]">({p.weight})</span>
                        </span>
                        <span className="font-mono-num" style={{ color: col }}>
                          {p.score.toFixed(0)}
                        </span>
                      </div>
                      <div className="h-1 w-full rounded-[2px] bg-[var(--bg-elevated)] overflow-hidden">
                        <div className="h-full" style={{ width: `${p.score}%`, backgroundColor: col }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowIndicators((s) => !s)}
              aria-expanded={showIndicators}
              className="w-full flex items-center justify-between text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer py-0.5"
            >
              <span>Indicator values</span>
              {showIndicators ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
            {showIndicators && (
              <div className="grid grid-cols-2 gap-x-4 gap-y-1 pt-1 text-[11px] font-mono-num">
                {[
                  ['EMA 20', fmtPrice(analysis.indicators.ema20, d)],
                  ['EMA 50', fmtPrice(analysis.indicators.ema50, d)],
                  ['EMA 200', fmtPrice(analysis.indicators.ema200, d)],
                  ['RSI 14', analysis.indicators.rsi.toFixed(2)],
                  ['Stoch RSI', analysis.indicators.stoch_rsi_k?.toFixed(1) ?? '—'],
                  ['ADX 14', analysis.indicators.adx?.toFixed(1) ?? '—'],
                  ['BB %B', `${analysis.indicators.bb_pct?.toFixed(0) ?? '—'}%`],
                  ['ATR pips', analysis.indicators.atr_pips?.toFixed(1) ?? '—'],
                ].map(([k, v]) => (
                  <div key={k} className="flex justify-between">
                    <span className="text-[var(--text-muted)] font-sans">{k}</span>
                    <span className="text-[var(--text-primary)]">{v}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* 2. Setup & Risk Calculator */}
        <section className="panel p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[12px] font-semibold text-[var(--text-primary)]">Setup & risk</h2>
            {analysis.trade_plan ? (
              <span className="font-mono-num text-[11px] text-[var(--text-secondary)]">
                R:R 1:{analysis.trade_plan.rr_tp2}
              </span>
            ) : (
              <StatusBadge label="No setup" tone="neutral" />
            )}
          </div>

          {analysis.trade_plan ? (
            <>
              <div className="grid grid-cols-2 gap-1.5 font-mono-num text-[12px]">
                <div className="p-2 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)]">
                  <div className="text-[10.5px] font-sans text-[var(--text-muted)]">Entry</div>
                  <div className="font-semibold text-[var(--text-primary)] mt-0.5">
                    {fmtPrice(analysis.trade_plan.entry, d)}
                  </div>
                </div>
                <div className="p-2 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)]">
                  <div className="text-[10.5px] font-sans text-[var(--text-muted)]">
                    Stop ({analysis.trade_plan.risk_pips}p)
                  </div>
                  <div className="font-semibold text-[var(--bear)] mt-0.5">
                    {fmtPrice(analysis.trade_plan.sl, d)}
                  </div>
                </div>
                <div className="p-2 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)]">
                  <div className="text-[10.5px] font-sans text-[var(--text-muted)]">Target 1</div>
                  <div className="font-semibold text-[var(--bull)] mt-0.5">
                    {fmtPrice(analysis.trade_plan.tp1, d)}
                  </div>
                </div>
                <div className="p-2 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)]">
                  <div className="text-[10.5px] font-sans text-[var(--text-muted)]">Target 2</div>
                  <div className="font-semibold text-[var(--bull)] mt-0.5">
                    {fmtPrice(analysis.trade_plan.tp2, d)}
                  </div>
                </div>
              </div>

              {/* Position sizing inputs */}
              <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="risk-balance" className="block text-[10.5px] text-[var(--text-muted)] mb-1">
                      {onSaveSignal ? 'Account (USD)' : 'Simulated balance (USD)'}
                    </label>
                    <input
                      id="risk-balance"
                      type="number"
                      min="1"
                      value={balance}
                      onChange={(e) => onChangeRisk(Math.max(1, Number(e.target.value) || 0), riskPct)}
                      className="field-input font-mono-num min-h-[34px]"
                    />
                  </div>
                  <div>
                    <label htmlFor="risk-pct" className="block text-[10.5px] text-[var(--text-muted)] mb-1">
                      Risk (%)
                    </label>
                    <input
                      id="risk-pct"
                      type="number"
                      step="0.1"
                      min="0.05"
                      max="10"
                      value={riskPct}
                      onChange={(e) => onChangeRisk(balance, Math.max(0.05, Math.min(10, Number(e.target.value) || 0)))}
                      className="field-input font-mono-num min-h-[34px]"
                    />
                  </div>
                </div>

                {riskResult && (
                  <div className="p-2.5 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[11.5px] space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[var(--text-muted)]">Max size (floored)</span>
                      <span
                        className={`font-mono-num font-semibold ${
                          riskResult.allowed ? 'text-[var(--text-primary)]' : 'text-[var(--bear)]'
                        }`}
                      >
                        {riskResult.allowed ? `${riskResult.recommended_lots.toFixed(2)} lots` : 'Refused (0.00)'}
                      </span>
                    </div>
                    {riskResult.allowed ? (
                      <div className="flex items-center justify-between gap-2 font-mono-num text-[11px] text-[var(--text-secondary)]">
                        <span>Est. loss incl. costs</span>
                        <span>
                          ${riskResult.actual_estimated_loss.toFixed(2)} ({riskResult.actual_risk_pct.toFixed(2)}%)
                        </span>
                      </div>
                    ) : (
                      <p className="text-[11px] text-[var(--bear)] leading-snug">{riskResult.reason}</p>
                    )}
                  </div>
                )}
              </div>

              <div className="grid grid-flow-col auto-cols-fr gap-1.5 pt-1">
                {onSaveSignal && (
                  <button
                    type="button"
                    onClick={handleSave}
                    disabled={saving}
                    className="btn-primary min-h-[36px]"
                  >
                    <BookmarkPlus className="w-3.5 h-3.5" aria-hidden="true" />
                    Save
                  </button>
                )}
                <button type="button" onClick={handleCopyPlan} className="btn-secondary min-h-[36px]">
                  {copiedPlan ? <Check className="w-3.5 h-3.5 text-[var(--bull)]" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
                  Copy
                </button>
                {onOpenAlert && (
                  <button type="button" onClick={onOpenAlert} className="btn-secondary min-h-[36px]">
                    <Bell className="w-3.5 h-3.5" aria-hidden="true" />
                    Alert
                  </button>
                )}
              </div>

              <p className="text-[10.5px] text-[var(--text-muted)]">
                Simulation only. No orders are placed automatically.
              </p>
            </>
          ) : (
            <div className="space-y-3 text-[12px] text-[var(--text-secondary)]">
              <p className="leading-relaxed">
                No current setup. Entry, stop and target levels are unavailable.
              </p>
              {onOpenAlert && (
                <button type="button" onClick={onOpenAlert} className="btn-secondary w-full min-h-[38px]">
                  <Bell className="w-3.5 h-3.5" aria-hidden="true" />
                  Set price alert on {analysis.symbol}
                </button>
              )}
            </div>
          )}
        </section>
      </aside>

      {/* Mobile / Tablet Chart Overlays Bottom Sheet */}
      <Sheet
        open={showOverlaySheet}
        title="Chart layers"
        subtitle={`${analysis.symbol} · ${analysis.timeframe}`}
        onClose={() => setShowOverlaySheet(false)}
      >
        <div className="space-y-1.5">
          {availableLayers.map(({ key, label, desc }) => {
            const on = overlays[key] && !unavailable(key);
            return (
              <button
                key={key}
                type="button"
                onClick={() => toggleOverlay(key)}
                disabled={unavailable(key)}
                aria-pressed={on}
                className="w-full min-h-[48px] flex items-center justify-between gap-3 px-3 py-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] text-left cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="text-[12.5px] font-medium text-[var(--text-primary)]">{label}</div>
                  <div className="text-[11px] text-[var(--text-muted)]">{unavailable(key) ? 'No current setup' : desc}</div>
                </div>
                <span
                  className={`shrink-0 px-2 py-0.5 rounded-[4px] text-[10.5px] font-medium border ${
                    on
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-[var(--accent)]'
                      : 'text-[var(--text-muted)] border-[var(--border-subtle)]'
                  }`}
                >
                  {on ? 'On' : 'Off'}
                </span>
              </button>
            );
          })}
        </div>
      </Sheet>
    </div>
  );
}
