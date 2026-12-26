import { useMemo, useState } from 'react';
import {
  Bell,
  BookmarkPlus,
  ChevronDown,
  ChevronUp,
  Copy,
  Check,
  Layers,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  AnalysisResponse,
  MTFResponse,
  PairSymbol,
  SignalRecord,
  Timeframe,
} from '../types';
import { biasTone, calculatePositionSize, fmtPrice, fmtUtcTime } from '../api';
import { ConfidenceGauge } from './ConfidenceGauge';
import { ProChart, type ChartOverlays } from './ProChart';
import { SubOscillator } from './SubOscillator';

const TFS: Timeframe[] = ['M5', 'M15', 'H1', 'H4', 'D1'];

type DockTab = 'RSI' | 'MACD' | 'MTF' | 'SMC' | 'JOURNAL';

interface AnalyzeViewProps {
  analysis: AnalysisResponse | null;
  mtf: MTFResponse | null;
  signals: SignalRecord[];
  timeframe: Timeframe;
  loading: boolean;
  theme: 'dark' | 'light';
  livePrice?: number | null;
  spreadPips?: number;
  balance: number;
  riskPct: number;
  onChangeRisk: (balance: number, riskPct: number) => void;
  onSelectTimeframe: (tf: Timeframe) => void;
  onRefresh: () => void;
  onSaveSignal: () => Promise<void>;
  onUpdateSignalStatus: (id: number, status: string, pnl_r?: number) => Promise<void>;
  onDeleteSignal: (id: number) => Promise<void>;
  onOpenAlert: () => void;
  onNotify: (msg: string) => void;
  onSelectSymbol?: (s: PairSymbol) => void;
}

export function AnalyzeView({
  analysis,
  mtf,
  signals,
  timeframe,
  loading,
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
  onNotify,
}: AnalyzeViewProps) {
  const [overlays, setOverlays] = useState<ChartOverlays>({
    emas: true,
    bb: false,
    sr: true,
    smc: true,
    signal: true,
    forecast: true,
    volume: true,
  });
  const [dockTab, setDockTab] = useState<DockTab>('MTF');
  const [dockOpen, setDockOpen] = useState(true);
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

  const handleCopyPlan = () => {
    if (!analysis || !analysis.trade_plan || !riskResult) return;
    const tp = analysis.trade_plan;
    const d = analysis.digits;
    const sizeLine = riskResult.allowed
      ? `Est. Lot (${riskPct}% of $${balance}): ${riskResult.recommended_lots.toFixed(2)} (est. loss $${riskResult.actual_estimated_loss.toFixed(2)})`
      : `Size REFUSED: ${riskResult.reason}`;
    const text = [
      `VektorFX ${analysis.symbol} (${analysis.timeframe}) [${analysis.source}] — ${analysis.prediction.bias} (${analysis.prediction.confidence}%)`,
      `Entry: ${fmtPrice(tp.entry, d)}`,
      `SL: ${fmtPrice(tp.sl, d)} (${tp.risk_pips} pips)`,
      `TP1: ${fmtPrice(tp.tp1, d)} | TP2: ${fmtPrice(tp.tp2, d)} | TP3: ${fmtPrice(tp.tp3, d)}`,
      `R:R (TP2): 1:${tp.rr_tp2} | ${sizeLine}`,
    ].join('\n');
    navigator.clipboard.writeText(text).catch(() => {});
    setCopiedPlan(true);
    onNotify('Signal plan copied to clipboard');
    setTimeout(() => setCopiedPlan(false), 1800);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveSignal();
    } finally {
      setSaving(false);
    }
  };

  if (!analysis) {
    return (
      <div className="grid grid-cols-1 xl:grid-cols-[1fr_360px] gap-4 h-full">
        <div className="glass-panel rounded-2xl p-6 h-[560px] animate-pulse" />
        <div className="glass-panel rounded-2xl p-6 h-[560px] animate-pulse" />
      </div>
    );
  }

  const tone = biasTone(analysis.prediction.bias);
  const d = analysis.digits;
  const displayPrice = livePrice ?? analysis.price;

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_356px] gap-4 items-start animate-fade-up">
      {/* LEFT: Chart Canvas + Clean Collapsible Bottom Dock */}
      <div className="flex flex-col gap-3 min-w-0">
        {/* Main Chart Card */}
        <div className="glass-panel rounded-2xl overflow-hidden flex flex-col">
          {/* Sleek Chart Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-[var(--border-subtle)]">
            {/* Timeframe Pills */}
            <div className="flex items-center gap-1 bg-[var(--bg-elevated)] p-1 rounded-xl border border-[var(--border-subtle)]">
              {TFS.map((tf) => (
                <button
                  key={tf}
                  onClick={() => onSelectTimeframe(tf)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
                    timeframe === tf
                      ? 'bg-indigo-600 text-white shadow-sm'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {tf}
                </button>
              ))}
            </div>

            {/* Compact Overlay Toggles */}
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { k: 'emas', label: 'EMAs' },
                  { k: 'bb', label: 'BB' },
                  { k: 'sr', label: 'S/R' },
                  { k: 'smc', label: 'SMC' },
                  { k: 'signal', label: 'Levels' },
                  { k: 'forecast', label: 'AI Cone' },
                ] as const
              ).map(({ k, label }) => (
                <button
                  key={k}
                  onClick={() => toggleOverlay(k)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
                    overlays[k]
                      ? 'bg-[var(--ai-soft)] border-indigo-500/35 text-[var(--text-primary)]'
                      : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                  }`}
                >
                  {label}
                </button>
              ))}

              <button
                onClick={onRefresh}
                title="Refresh analysis"
                className="p-1.5 rounded-lg border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          {/* Chart Body */}
          <div className="h-[400px] sm:h-[445px] xl:h-[455px] w-full relative">
            <ProChart analysis={analysis} overlays={overlays} theme={theme} livePrice={livePrice} />
          </div>

          {/* Subtle Bottom Strip with Quick Stats & Real Data Freshness */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 border-t border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)] bg-[var(--bg-elevated)]/40">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono-num">
              <span>
                Spot <strong className="text-[var(--text-primary)]">{fmtPrice(displayPrice, d)}</strong>
              </span>
              {spreadPips !== undefined && spreadPips !== null && (
                <span>
                  Spread <strong className="text-[var(--text-secondary)]">{spreadPips.toFixed(1)}p</strong>
                </span>
              )}
              <span>
                ATR <strong className="text-[var(--text-secondary)]">{analysis.indicators.atr_pips}p</strong>
              </span>
              <span>
                RSI <strong className="text-[var(--text-secondary)]">{analysis.indicators.rsi.toFixed(1)}</strong>
              </span>
              <span>
                ADX <strong className="text-[var(--text-secondary)]">{analysis.indicators.adx.toFixed(1)}</strong>
              </span>
              {analysis.freshness?.last_candle_at && (
                <span className="text-[10px]">
                  Bar {fmtUtcTime(analysis.freshness.last_candle_at)}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {analysis.freshness?.is_stale && (
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-rose-500/15 text-rose-400">
                  STALE
                </span>
              )}
              {analysis.freshness?.market_closed && (
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-slate-500/15 text-[var(--text-secondary)]">
                  MKT CLOSED
                </span>
              )}
              <Layers className="w-3.5 h-3.5 text-[var(--ai-cyan)]" aria-hidden="true" />
              <span className="capitalize">
                Structure:{' '}
                <strong
                  className={
                    analysis.smc.structure_trend === 'BULLISH'
                      ? 'text-[var(--bull)]'
                      : analysis.smc.structure_trend === 'BEARISH'
                      ? 'text-[var(--bear)]'
                      : 'text-[var(--text-secondary)]'
                  }
                >
                  {analysis.smc.structure_trend}
                </strong>
              </span>
            </div>
          </div>
          {analysis.freshness?.instrument_note && (
            <div className="px-3 sm:px-4 py-1.5 text-[10.5px] bg-amber-500/10 text-amber-300 border-t border-amber-500/20">
              {analysis.freshness.instrument_note}
            </div>
          )}
        </div>

        {/* Collapsible Secondary Dock (keeps primary view clean & airy) */}
        <div className="glass-panel rounded-2xl overflow-hidden">
          <div className="flex items-center justify-between px-4 py-2 border-b border-[var(--border-subtle)]">
            <div className="flex items-center gap-1 overflow-x-auto">
              {(
                [
                  { id: 'MTF', label: 'Multi-TF Matrix' },
                  { id: 'SMC', label: 'SMC Zones' },
                  { id: 'RSI', label: 'RSI (14)' },
                  { id: 'MACD', label: 'MACD' },
                  { id: 'JOURNAL', label: `Signal Log (${signals.length})` },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  onClick={() => {
                    setDockTab(t.id);
                    setDockOpen(true);
                  }}
                  className={`px-3 py-1 rounded-lg text-[11px] font-medium whitespace-nowrap transition cursor-pointer ${
                    dockTab === t.id && dockOpen
                      ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <button
              onClick={() => setDockOpen((o) => !o)}
              className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              title={dockOpen ? 'Collapse panel' : 'Expand panel'}
            >
              {dockOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
            </button>
          </div>

          {dockOpen && (
            <div className="p-4">
              {dockTab === 'RSI' && <SubOscillator bars={analysis.bars} mode="RSI" theme={theme} />}
              {dockTab === 'MACD' && <SubOscillator bars={analysis.bars} mode="MACD" theme={theme} />}

              {dockTab === 'MTF' && (
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <span className="text-xs text-[var(--text-secondary)]">
                      Cross-timeframe alignment for <strong>{analysis.symbol}</strong>
                    </span>
                    {mtf && (
                      <span
                        className={`text-[10px] font-semibold px-2.5 py-0.5 rounded-full border ${
                          biasTone(mtf.alignment).bg
                        } ${biasTone(mtf.alignment).text} ${biasTone(mtf.alignment).border}`}
                      >
                        {mtf.alignment} ({mtf.bull_count}↑ / {mtf.bear_count}↓)
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                    {(mtf?.rows ?? []).map((r) => {
                      const rt = biasTone(r.bias);
                      return (
                        <button
                          key={r.timeframe}
                          onClick={() => onSelectTimeframe(r.timeframe)}
                          className={`text-left p-3 rounded-xl border transition cursor-pointer ${
                            r.timeframe === timeframe
                              ? 'bg-[var(--ai-soft)] border-indigo-500/40'
                              : 'elevated-card hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          <div className="flex items-center justify-between mb-1">
                            <span className="text-xs font-bold">{r.timeframe}</span>
                            <span className="font-mono-num text-[10px] text-[var(--text-muted)]">
                              {r.confidence.toFixed(0)}%
                            </span>
                          </div>
                          <div className={`text-[11px] font-semibold ${rt.text}`}>{r.bias}</div>
                          <div className="mt-2 h-1.5 w-full rounded-full bg-slate-500/15 overflow-hidden flex">
                            <div className="bg-emerald-500 h-full" style={{ width: `${r.p_up ?? 0}%` }} />
                            <div className="bg-rose-500 h-full ml-auto" style={{ width: `${r.p_down ?? 0}%` }} />
                          </div>
                          <div className="mt-1.5 flex justify-between text-[10px] font-mono-num text-[var(--text-muted)]">
                            <span>RSI {r.rsi.toFixed(0)}</span>
                            <span>{r.structure.slice(0, 4)}</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {dockTab === 'SMC' && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                  {/* Support & Resistance */}
                  <div className="elevated-card rounded-xl p-3">
                    <div className="text-[11px] font-semibold text-[var(--text-secondary)] mb-2">
                      Key Support & Resistance
                    </div>
                    <div className="space-y-1.5">
                      {analysis.smc.sr_zones.map((z, i) => (
                        <div key={i} className="flex items-center justify-between font-mono-num text-[11px]">
                          <span className={z.role === 'SUPPORT' ? 'text-[var(--bull)]' : 'text-[var(--bear)]'}>
                            {z.role === 'SUPPORT' ? 'SUP' : 'RES'} {fmtPrice(z.price, d)}
                          </span>
                          <span className="text-[var(--text-muted)]">
                            {z.touches}x · {z.distance_pips > 0 ? '+' : ''}
                            {z.distance_pips}p
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Unfilled FVGs & Order Blocks */}
                  <div className="elevated-card rounded-xl p-3">
                    <div className="text-[11px] font-semibold text-[var(--text-secondary)] mb-2">
                      FVGs & Order Blocks
                    </div>
                    <div className="space-y-1.5">
                      {analysis.smc.fvgs.slice(-3).map((f, i) => (
                        <div key={`f-${i}`} className="flex items-center justify-between text-[11px] font-mono-num">
                          <span className={f.type === 'BULLISH_FVG' ? 'text-sky-400' : 'text-orange-400'}>
                            {f.type === 'BULLISH_FVG' ? 'Bull FVG' : 'Bear FVG'}
                          </span>
                          <span className="text-[var(--text-secondary)]">
                            {fmtPrice(f.bottom, d)}–{fmtPrice(f.top, d)}
                          </span>
                        </div>
                      ))}
                      {analysis.smc.order_blocks.slice(-2).map((ob, i) => (
                        <div key={`ob-${i}`} className="flex items-center justify-between text-[11px] font-mono-num">
                          <span className={ob.type === 'BULLISH_OB' ? 'text-[var(--bull)]' : 'text-[var(--bear)]'}>
                            {ob.type === 'BULLISH_OB' ? 'Bull OB' : 'Bear OB'}
                          </span>
                          <span className="text-[var(--text-secondary)]">
                            {fmtPrice(ob.bottom, d)}–{fmtPrice(ob.top, d)}
                          </span>
                        </div>
                      ))}
                      {analysis.smc.fvgs.length === 0 && analysis.smc.order_blocks.length === 0 && (
                        <div className="text-[var(--text-muted)] text-[11px]">No unmitigated zones right now.</div>
                      )}
                    </div>
                  </div>

                  {/* Pivots & Candle Patterns */}
                  <div className="elevated-card rounded-xl p-3">
                    <div className="text-[11px] font-semibold text-[var(--text-secondary)] mb-2">
                      Pivots & Patterns
                    </div>
                    <div className="grid grid-cols-3 gap-1.5 font-mono-num text-[10px] mb-2.5">
                      {Object.entries(analysis.smc.pivots).map(([k, v]) => (
                        <div key={k} className="px-2 py-1 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-center">
                          <span className="text-[var(--text-muted)] mr-1">{k}</span>
                          <span>{fmtPrice(v, d)}</span>
                        </div>
                      ))}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {analysis.smc.patterns.length ? (
                        analysis.smc.patterns.map((p, i) => (
                          <span
                            key={i}
                            className={`text-[10px] font-medium px-2 py-0.5 rounded-full border ${biasTone(p.bias).bg} ${biasTone(p.bias).text} ${biasTone(p.bias).border}`}
                          >
                            {p.name}
                          </span>
                        ))
                      ) : (
                        <span className="text-[11px] text-[var(--text-muted)]">No extreme candle pattern on latest bar.</span>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {dockTab === 'JOURNAL' && (
                <div className="overflow-x-auto">
                  {signals.length === 0 ? (
                    <div className="text-center py-6 text-xs text-[var(--text-muted)]">
                      No saved signals yet. Click <strong>Save Signal</strong> on the right to log setups and track accuracy.
                    </div>
                  ) : (
                    <table className="w-full text-[11px] font-mono-num">
                      <thead>
                        <tr className="text-left text-[var(--text-muted)] border-b border-[var(--border-subtle)]">
                          <th className="py-2 pr-3 font-medium">Pair / TF</th>
                          <th className="py-2 pr-3 font-medium">Bias</th>
                          <th className="py-2 pr-3 font-medium">Entry</th>
                          <th className="py-2 pr-3 font-medium">SL</th>
                          <th className="py-2 pr-3 font-medium">TP2</th>
                          <th className="py-2 pr-3 font-medium">Conf</th>
                          <th className="py-2 pr-3 font-medium">Status</th>
                          <th className="py-2 text-right font-medium">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {signals.slice(0, 12).map((s) => {
                          const sd = s.symbol === 'XAUUSD' ? 2 : 5;
                          return (
                            <tr key={s.id} className="border-b border-[var(--border-subtle)]/50 hover:bg-[var(--bg-hover)]/40">
                              <td className="py-2 pr-3 font-semibold">
                                {s.symbol} <span className="text-[var(--text-muted)] font-normal">{s.timeframe}</span>
                              </td>
                              <td className={`py-2 pr-3 font-semibold ${biasTone(s.bias).text}`}>{s.bias}</td>
                              <td className="py-2 pr-3">{fmtPrice(s.entry, sd)}</td>
                              <td className="py-2 pr-3 text-[var(--bear)]">{fmtPrice(s.sl, sd)}</td>
                              <td className="py-2 pr-3 text-[var(--bull)]">{fmtPrice(s.tp2, sd)}</td>
                              <td className="py-2 pr-3">{s.confidence.toFixed(0)}%</td>
                              <td className="py-2 pr-3">
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                                    s.status === 'HIT_TP'
                                      ? 'bg-emerald-500/15 text-emerald-400'
                                      : s.status === 'HIT_SL'
                                      ? 'bg-rose-500/15 text-rose-400'
                                      : 'bg-indigo-500/15 text-indigo-300'
                                  }`}
                                >
                                  {s.status}
                                </span>
                              </td>
                              <td className="py-2 text-right whitespace-nowrap space-x-1">
                                {s.status === 'OPEN' && (
                                  <>
                                    <button
                                      onClick={() => onUpdateSignalStatus(s.id, 'HIT_TP', s.rr)}
                                      className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25 cursor-pointer"
                                    >
                                      TP
                                    </button>
                                    <button
                                      onClick={() => onUpdateSignalStatus(s.id, 'HIT_SL', -1)}
                                      className="px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-400 hover:bg-rose-500/25 cursor-pointer"
                                    >
                                      SL
                                    </button>
                                  </>
                                )}
                                <button
                                  onClick={() => onDeleteSignal(s.id)}
                                  className="p-1 text-[var(--text-muted)] hover:text-rose-400 cursor-pointer align-middle"
                                  title="Delete signal"
                                >
                                  <Trash2 className="w-3 h-3 inline" />
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* RIGHT: Clean Unified AI Predictor Rail */}
      <div className="flex flex-col gap-2.5">
        {/* 1. Directional Bias & Confidence Card */}
        <div className="glass-panel rounded-2xl p-4">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
              <Sparkles className="w-3.5 h-3.5 text-[var(--ai-cyan)]" />
              AI Hybrid Prediction
            </div>
            <span className="text-[10px] font-mono-num text-[var(--text-muted)]">
              Next {analysis.prediction.horizon_bars} bars
            </span>
          </div>

          <div className="flex items-center gap-3.5">
            <ConfidenceGauge value={analysis.prediction.confidence} bias={analysis.prediction.bias} size={92} />
            <div className="min-w-0 flex-1">
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${tone.bg} ${tone.text} ${tone.border}`}
              >
                <span className="w-1.5 h-1.5 rounded-full animate-pulse-dot" style={{ backgroundColor: tone.color }} />
                {analysis.prediction.bias}
              </span>
              <div className="mt-2 text-[11px] text-[var(--text-secondary)] leading-snug line-clamp-3">
                {analysis.prediction.thesis[0]}
              </div>
            </div>
          </div>

          {/* Probability Split Bar (only when trained ML model is available) */}
          {analysis.prediction.probabilities ? (
            <div className="mt-3">
              <div className="flex justify-between text-[10px] font-mono-num mb-1">
                <span className="text-[var(--bull)] font-semibold">
                  Up {analysis.prediction.probabilities.up.toFixed(0)}%
                </span>
                <span className="text-[var(--text-muted)]">
                  Flat {analysis.prediction.probabilities.flat.toFixed(0)}%
                </span>
                <span className="text-[var(--bear)] font-semibold">
                  Down {analysis.prediction.probabilities.down.toFixed(0)}%
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full overflow-hidden flex bg-slate-500/15">
                <div
                  className="bg-emerald-500 transition-all duration-500"
                  style={{ width: `${analysis.prediction.probabilities.up}%` }}
                />
                <div
                  className="bg-slate-400/35 transition-all duration-500"
                  style={{ width: `${analysis.prediction.probabilities.flat}%` }}
                />
                <div
                  className="bg-rose-500 transition-all duration-500"
                  style={{ width: `${analysis.prediction.probabilities.down}%` }}
                />
              </div>
            </div>
          ) : (
            <div className="mt-3 px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[10px] text-[var(--text-muted)]">
              ML Probabilities: <strong className="text-[var(--text-secondary)]">Unavailable</strong> — showing indicator confluence only.
            </div>
          )}

          {/* Quick Thesis Notes */}
          {analysis.prediction.thesis.length > 1 && (
            <ul className="mt-2.5 pt-2.5 border-t border-[var(--border-subtle)] space-y-1">
              {analysis.prediction.thesis.slice(1, 3).map((line, i) => (
                <li key={i} className="text-[10.5px] text-[var(--text-secondary)] flex items-start gap-2 leading-snug">
                  <span className="w-1 h-1 rounded-full bg-indigo-400 mt-1.5 shrink-0" />
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* 2. Trade Plan Card (Signals-Only; NEVER fabricated on NEUTRAL) + Broker-Accurate Risk Calc */}
        <div className="glass-panel rounded-2xl p-4">
          <div className="flex items-center justify-between mb-2.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <ShieldCheck className="w-4 h-4 text-[var(--bull)]" aria-hidden="true" />
              Signal Setup
              <span className="text-[10px] font-normal text-[var(--text-muted)]">(Sim Only)</span>
            </div>
            {analysis.trade_plan ? (
              <span className="text-[10px] font-mono-num font-semibold px-2 py-0.5 rounded-full bg-[var(--ai-soft)] text-indigo-300">
                R:R 1:{analysis.trade_plan.rr_tp2}
              </span>
            ) : (
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-400">
                NO SETUP
              </span>
            )}
          </div>

          {analysis.trade_plan ? (
            <>
              <div className="grid grid-cols-2 gap-1.5 text-xs font-mono-num">
                <div className="elevated-card rounded-xl p-2">
                  <div className="text-[10px] text-[var(--text-muted)] font-sans">Entry Zone</div>
                  <div className="font-semibold text-[var(--text-primary)] mt-0.5">
                    {fmtPrice(analysis.trade_plan.entry, d)}
                  </div>
                </div>
                <div className="elevated-card rounded-xl p-2 border-rose-500/20">
                  <div className="text-[10px] text-[var(--bear)] font-sans">Stop Loss</div>
                  <div className="font-semibold text-[var(--bear)] mt-0.5">
                    {fmtPrice(analysis.trade_plan.sl, d)}
                    <span className="text-[9.5px] opacity-75 ml-1">({analysis.trade_plan.risk_pips}p)</span>
                  </div>
                </div>
                <div className="elevated-card rounded-xl p-2">
                  <div className="text-[10px] text-[var(--bull)] font-sans">TP1 (1.5R)</div>
                  <div className="font-semibold text-[var(--bull)] mt-0.5">
                    {fmtPrice(analysis.trade_plan.tp1, d)}
                  </div>
                </div>
                <div className="elevated-card rounded-xl p-2 border-emerald-500/25">
                  <div className="text-[10px] text-[var(--bull)] font-sans">TP2 ({analysis.trade_plan.rr_tp2}R)</div>
                  <div className="font-semibold text-[var(--bull)] mt-0.5">
                    {fmtPrice(analysis.trade_plan.tp2, d)}
                  </div>
                </div>
              </div>

              {/* Broker-Accurate Position Size Calculator (never rounds UP above budget) */}
              <div className="mt-2.5 p-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
                <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-muted)] mb-1.5">
                  <span>Risk Lot Calc (incl. costs)</span>
                  {riskResult?.allowed ? (
                    <span className="font-mono-num text-[var(--text-primary)] font-semibold">
                      {riskResult.recommended_lots.toFixed(2)} Lots (${riskResult.actual_estimated_loss.toFixed(2)} / {riskResult.actual_risk_pct.toFixed(2)}%)
                    </span>
                  ) : (
                    <span className="font-mono-num text-rose-400 font-semibold">
                      REFUSED (0.00 Lots)
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <label className="block">
                    <span className="sr-only">Account Balance</span>
                    <input
                      type="number"
                      min="1"
                      value={balance}
                      onChange={(e) => onChangeRisk(Math.max(1, Number(e.target.value) || 0), riskPct)}
                      className="w-full px-2.5 py-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] font-mono-num text-[11px] focus:outline-none focus:border-indigo-500/40"
                      placeholder="Balance $"
                    />
                  </label>
                  <label className="block">
                    <span className="sr-only">Risk Percent</span>
                    <div className="relative">
                      <input
                        type="number"
                        step="0.1"
                        min="0.05"
                        max="10"
                        value={riskPct}
                        onChange={(e) => onChangeRisk(balance, Math.max(0.05, Math.min(10, Number(e.target.value) || 0)))}
                        className="w-full px-2.5 py-1 pr-6 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] font-mono-num text-[11px] focus:outline-none focus:border-indigo-500/40"
                        placeholder="Risk %"
                      />
                      <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] text-[var(--text-muted)]">%</span>
                    </div>
                  </label>
                </div>
                {riskResult && !riskResult.allowed && riskResult.reason && (
                  <p className="mt-1.5 text-[10px] text-rose-400 leading-snug">{riskResult.reason}</p>
                )}
              </div>

              {/* Primary Actions */}
              <div className="grid grid-cols-3 gap-1.5 mt-2.5">
                <button
                  onClick={handleSave}
                  disabled={saving}
                  className="flex items-center justify-center gap-1.5 py-1.5 rounded-xl text-[11px] font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition cursor-pointer disabled:opacity-50"
                >
                  <BookmarkPlus className="w-3.5 h-3.5" aria-hidden="true" />
                  Save
                </button>
                <button
                  onClick={handleCopyPlan}
                  className="flex items-center justify-center gap-1.5 py-1.5 rounded-xl text-[11px] font-medium elevated-card hover:bg-[var(--bg-hover)] transition cursor-pointer"
                >
                  {copiedPlan ? <Check className="w-3.5 h-3.5 text-[var(--bull)]" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
                  Copy
                </button>
                <button
                  onClick={onOpenAlert}
                  className="flex items-center justify-center gap-1.5 py-1.5 rounded-xl text-[11px] font-medium elevated-card hover:bg-[var(--bg-hover)] transition cursor-pointer"
                >
                  <Bell className="w-3.5 h-3.5" aria-hidden="true" />
                  Alert
                </button>
              </div>
            </>
          ) : (
            <div className="rounded-xl p-3 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)] space-y-2">
              <p>Market bias is <strong>NEUTRAL</strong>. No directional entry, stop loss, or take-profit plan is generated.</p>
              <button
                onClick={onOpenAlert}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-medium elevated-card hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <Bell className="w-3.5 h-3.5" aria-hidden="true" />
                Set Price Alert
              </button>
            </div>
          )}
        </div>

        {/* 3. Confluence Pillars Card */}
        <div className="glass-panel rounded-2xl p-4 sm:p-5">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-semibold">Confluence Breakdown</span>
            <span className="text-[10px] font-mono-num text-[var(--text-muted)]">
              {analysis.prediction.model.ready && analysis.prediction.model.oos_accuracy !== null
                ? `OOS ${analysis.prediction.model.oos_accuracy.toFixed(1)}%`
                : 'ML Unavailable'}
            </span>
          </div>

          <div className="space-y-2.5">
            {analysis.prediction.pillars.map((p) => {
              const bull = p.score >= 55;
              const bear = p.score <= 45;
              const barColor = bull ? '#10b981' : bear ? '#f43f5e' : '#f59e0b';
              return (
                <div key={p.label}>
                  <div className="flex items-center justify-between text-[11px] mb-1">
                    <span className="text-[var(--text-secondary)]">
                      {p.label}{' '}
                      <span className="text-[10px] text-[var(--text-muted)]">({p.weight})</span>
                    </span>
                    <span className="font-mono-num font-semibold" style={{ color: barColor }}>
                      {p.score.toFixed(0)}
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-slate-500/15 overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-500"
                      style={{ width: `${p.score}%`, backgroundColor: barColor }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <button
            onClick={() => setShowIndicators((s) => !s)}
            className="mt-3.5 w-full flex items-center justify-between text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] pt-2.5 border-t border-[var(--border-subtle)] cursor-pointer"
          >
            <span>Raw Indicator Readings</span>
            {showIndicators ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>

          {showIndicators && (
            <div className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11px] font-mono-num">
              {[
                ['EMA 20', fmtPrice(analysis.indicators.ema20, d)],
                ['EMA 50', fmtPrice(analysis.indicators.ema50, d)],
                ['EMA 200', fmtPrice(analysis.indicators.ema200, d)],
                ['RSI (14)', analysis.indicators.rsi.toFixed(2)],
                ['Stoch RSI K', analysis.indicators.stoch_rsi_k.toFixed(1)],
                ['ADX (14)', analysis.indicators.adx.toFixed(1)],
                ['BB %B', `${analysis.indicators.bb_pct.toFixed(0)}%`],
                ['ATR Pips', analysis.indicators.atr_pips.toFixed(1)],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between">
                  <span className="text-[var(--text-muted)]">{k}</span>
                  <span>{v}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
