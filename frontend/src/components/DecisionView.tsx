import { useMemo, useState } from 'react';
import {
  ArrowRight,
  Bell,
  BookmarkPlus,
  Calculator,
  ChevronRight,
  Copy,
  Check,
  HelpCircle,
  Layers,
  ListChecks,
  RefreshCw,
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
import {
  INSTRUMENT_META,
  buildPlainExplanation,
  getDecisionVerdict,
  getMethodLabel,
  getSetupLifecycle,
  getVerdictLabel,
  type MarketStatusMeta,
} from '../plainLanguage';
import { ProChart, type ChartOverlays } from './ProChart';
import { Sheet } from './Sheet';
import { StatusBadge } from './StatusBadge';

const TFS: Timeframe[] = ['M5', 'M15', 'H1', 'H4', 'D1'];

const PREVIEW_OVERLAYS: ChartOverlays = {
  emas: true,
  bb: false,
  sr: false,
  smc: false,
  signal: true,
  forecast: false,
  volume: false,
};

interface DecisionViewProps {
  symbol: PairSymbol;
  timeframe: Timeframe;
  analysis: AnalysisResponse | null;
  analysisError: string | null;
  status: MarketStatusMeta;
  mtf: MTFResponse | null;
  signals: SignalRecord[];
  loading: boolean;
  theme: 'dark' | 'light';
  livePrice?: number | null;
  spreadPips?: number;
  balance: number;
  riskPct: number;
  onChangeRisk: (balance: number, riskPct: number) => void;
  onSelectTimeframe: (tf: Timeframe) => void;
  onRefresh: () => void;
  onOpenCharts: () => void;
  onOpenConnections: () => void;
  onSaveSignal?: () => Promise<void>;
  onUpdateSignalStatus?: (id: number, status: string, pnl_r?: number) => Promise<void>;
  onDeleteSignal?: (id: number) => Promise<void>;
  onOpenAlert?: () => void;
  onNotify: (msg: string) => void;
  fallbackChart?: Pick<AnalysisResponse, 'symbol' | 'timeframe' | 'digits' | 'bars'> | null;
  fallbackPrice?: number | null;
  fallbackDigits?: number;
}

type OpenSheet = 'SIZE' | 'WHY' | 'TFS' | 'JOURNAL' | null;

export function DecisionView({
  symbol,
  timeframe,
  analysis,
  analysisError,
  status,
  mtf,
  signals,
  loading,
  theme,
  livePrice,
  spreadPips,
  balance,
  riskPct,
  onChangeRisk,
  onSelectTimeframe,
  onRefresh,
  onOpenCharts,
  onOpenConnections,
  onSaveSignal,
  onUpdateSignalStatus,
  onDeleteSignal,
  onOpenAlert,
  onNotify,
  fallbackChart,
  fallbackPrice,
  fallbackDigits,
}: DecisionViewProps) {
  const [sheet, setSheet] = useState<OpenSheet>(null);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);

  const meta = INSTRUMENT_META[symbol];
  const verdict = getDecisionVerdict(analysis, status);
  const verdictLabel = getVerdictLabel(verdict);
  const lifecycle = getSetupLifecycle(analysis, status, verdict);
  const explanation = buildPlainExplanation(analysis, status, verdict);
  const method = getMethodLabel(analysis);
  const d = analysis?.digits ?? fallbackDigits ?? (symbol === 'XAUUSD' ? 2 : 5);
  const shownPrice = livePrice ?? analysis?.price ?? fallbackPrice ?? null;
  const plan = verdict !== 'NO_TRADE' && analysis?.trade_plan ? analysis.trade_plan : null;

  const riskResult = useMemo(() => {
    if (!analysis || !plan) return null;
    return calculatePositionSize({
      balance,
      riskPct,
      stopPips: plan.risk_pips,
      symbol: analysis.symbol,
      spreadPips,
    });
  }, [analysis, plan, balance, riskPct, spreadPips]);

  const verdictColor =
    verdict === 'BUY'
      ? 'text-[var(--bull)]'
      : verdict === 'SELL'
      ? 'text-[var(--bear)]'
      : 'text-[var(--text-primary)]';

  const handleSave = async () => {
    if (!onSaveSignal) return;
    setSaving(true);
    try {
      await onSaveSignal();
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = () => {
    if (!analysis || !plan) return;
    const sizeText = riskResult
      ? riskResult.allowed
        ? `Suggested max size (${riskPct}% of $${balance}): ${riskResult.recommended_lots.toFixed(2)} lots`
        : `Size refused: ${riskResult.reason}`
      : '';
    const text = [
      `${meta.name} (${symbol}) · ${timeframe} · ${verdictLabel}`,
      `Entry: ${fmtPrice(plan.entry, d)}`,
      `Stop loss: ${fmtPrice(plan.sl, d)} (${plan.risk_pips} pips)`,
      `Take profit 1: ${fmtPrice(plan.tp1, d)} | Take profit 2: ${fmtPrice(plan.tp2, d)}`,
      sizeText,
      explanation,
    ]
      .filter(Boolean)
      .join('\n');
    navigator.clipboard.writeText(text).catch(() => {});
    setCopied(true);
    onNotify('Setup copied.');
    setTimeout(() => setCopied(false), 1600);
  };

  const chartData = analysis ?? fallbackChart ?? null;
  const canShowJournal = Boolean(onSaveSignal && onUpdateSignalStatus && onDeleteSignal);
  const nearestSup = analysis?.smc.nearest_support;
  const nearestRes = analysis?.smc.nearest_resistance;

  return (
    <div className="space-y-4">
      {/* Main decision + calm chart preview grid */}
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(360px,460px)_minmax(0,1fr)] gap-4 items-start">
        {/* PRIMARY DECISION SURFACE — crisp single container, zero nested cards */}
        <section
          aria-live="polite"
          className="panel p-5 sm:p-6 flex flex-col gap-5"
        >
          {/* Context header: instrument, timeframe, market status */}
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-[18px] font-semibold tracking-tight text-[var(--text-primary)] leading-tight">
                  {meta.name}
                </h1>
                <span className="text-[12px] font-mono-num text-[var(--text-muted)]">
                  {symbol}
                </span>
              </div>
              <div className="mt-1 flex items-center gap-2.5 flex-wrap">
                <span className="font-mono-num text-[14px] font-medium text-[var(--text-primary)]">
                  {shownPrice !== null ? fmtPrice(shownPrice, d) : '—'}
                </span>
                {spreadPips !== undefined && spreadPips !== null && (
                  <span className="text-[11.5px] font-mono-num text-[var(--text-muted)]">
                    Spread {spreadPips.toFixed(1)}p
                  </span>
                )}
              </div>
            </div>

            <StatusBadge
              label={status.label}
              tone={status.tone}
              dot
              pulse={status.kind === 'live'}
            />
          </div>

          {/* Timeframe selector — clean segmented bar */}
          <div
            role="group"
            aria-label="Chart timeframe"
            className="grid grid-cols-5 gap-1 p-1 rounded-[6px] bg-[var(--bg-canvas)] border border-[var(--border-subtle)]"
          >
            {TFS.map((tf) => {
              const active = timeframe === tf;
              return (
                <button
                  key={tf}
                  type="button"
                  onClick={() => onSelectTimeframe(tf)}
                  aria-pressed={active}
                  className={`min-h-[34px] rounded-[4px] text-[12px] font-medium transition cursor-pointer ${
                    active
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-strong)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] border border-transparent'
                  }`}
                >
                  {tf}
                </button>
              );
            })}
          </div>

          {/* Honest loading state when first fetching */}
          {loading && !analysis && !analysisError ? (
            <div className="py-6 space-y-3" aria-busy="true">
              <div className="h-9 w-36 rounded-[4px] bg-[var(--bg-elevated)] animate-pulse" />
              <div className="h-4 w-full rounded-[4px] bg-[var(--bg-elevated)] animate-pulse" />
              <div className="h-4 w-3/4 rounded-[4px] bg-[var(--bg-elevated)] animate-pulse" />
            </div>
          ) : (
            <>
              {/* THE VERDICT — unmistakable within 5 seconds */}
              <div className="space-y-2.5 pt-1 border-t border-[var(--border-subtle)]">
                <div className="flex items-center justify-between gap-2 pt-3">
                  <span className="text-[12px] text-[var(--text-muted)]">{lifecycle}</span>
                  <span className="text-[11.5px] text-[var(--text-muted)]">{method.label}</span>
                </div>

                <div className={`text-[36px] sm:text-[42px] font-semibold tracking-[-0.03em] leading-none ${verdictColor}`}>
                  {verdictLabel}
                </div>

                <p className="text-[14px] text-[var(--text-secondary)] leading-relaxed max-w-[42ch]">
                  {analysisError && !analysis ? analysisError : explanation}
                </p>
              </div>

              {/* TRADE PLAN — strictly ONLY when valid setup & usable market status */}
              {plan ? (
                <div className="pt-4 border-t border-[var(--border-subtle)] space-y-3">
                  <div className="grid grid-cols-3 gap-3 font-mono-num">
                    <div>
                      <div className="text-[11px] font-sans text-[var(--text-muted)]">Entry</div>
                      <div className="text-[15px] font-semibold text-[var(--text-primary)] mt-1">
                        {fmtPrice(plan.entry, d)}
                      </div>
                      <div className="text-[10.5px] text-[var(--text-muted)] mt-0.5">
                        {fmtPrice(plan.entry_zone[0], d)}–{fmtPrice(plan.entry_zone[1], d)}
                      </div>
                    </div>

                    <div>
                      <div className="text-[11px] font-sans text-[var(--text-muted)]">Stop loss</div>
                      <div className="text-[15px] font-semibold text-[var(--bear)] mt-1">
                        {fmtPrice(plan.sl, d)}
                      </div>
                      <div className="text-[10.5px] text-[var(--text-muted)] mt-0.5">
                        {plan.risk_pips} pips away
                      </div>
                    </div>

                    <div>
                      <div className="text-[11px] font-sans text-[var(--text-muted)]">Take profit</div>
                      <div className="text-[15px] font-semibold text-[var(--bull)] mt-1">
                        {fmtPrice(plan.tp2, d)}
                      </div>
                      <div className="text-[10.5px] text-[var(--text-muted)] mt-0.5 leading-snug">
                        TP1 {fmtPrice(plan.tp1, d)}
                        <span className="ml-1.5 whitespace-nowrap">1:{plan.rr_tp2}</span>
                      </div>
                    </div>
                  </div>

                  {/* Single quiet size preview when available */}
                  {riskResult && (
                    <div className="flex items-center justify-between gap-2 text-[12px] pt-2 border-t border-[var(--border-subtle)]">
                      <span className="text-[var(--text-muted)]">
                        Risk {riskPct}% of ${balance.toLocaleString()}
                      </span>
                      <button
                        type="button"
                        onClick={() => setSheet('SIZE')}
                        className={`font-mono-num font-medium cursor-pointer hover:underline ${
                          riskResult.allowed ? 'text-[var(--text-primary)]' : 'text-[var(--bear)]'
                        }`}
                      >
                        {riskResult.allowed
                          ? `${riskResult.recommended_lots.toFixed(2)} lots max`
                          : 'Too small for min lot'}
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                /* Confident, clean NO TRADE state with watch levels when real S/R exists */
                status.canTradeDecision && (nearestSup || nearestRes) ? (
                  <div className="pt-4 border-t border-[var(--border-subtle)] flex items-center justify-between gap-4 text-[12px]">
                    <div className="min-w-0">
                      <div className="text-[11px] text-[var(--text-muted)]">Floor to watch</div>
                      <div className="font-mono-num font-medium text-[var(--text-primary)] mt-0.5">
                        {nearestSup ? fmtPrice(nearestSup.price, d) : '—'}
                      </div>
                    </div>
                    <div className="min-w-0 text-right">
                      <div className="text-[11px] text-[var(--text-muted)]">Ceiling to watch</div>
                      <div className="font-mono-num font-medium text-[var(--text-primary)] mt-0.5">
                        {nearestRes ? fmtPrice(nearestRes.price, d) : '—'}
                      </div>
                    </div>
                  </div>
                ) : null
              )}

              {/* Primary Action + quiet secondary actions */}
              <div className="pt-2 flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2">
                {status.kind === 'disconnected' ? (
                  <button type="button" onClick={onOpenConnections} className="btn-primary min-h-[44px] sm:min-h-[42px] w-full sm:w-auto sm:flex-1 whitespace-nowrap">
                    Connect MT5
                    <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                ) : (
                  <button type="button" onClick={onOpenCharts} className="btn-primary min-h-[44px] sm:min-h-[42px] w-full sm:w-auto sm:flex-1 whitespace-nowrap">
                    Open full chart
                    <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}

                <div className="flex items-center gap-2">
                  {plan && (
                    <button
                      type="button"
                      onClick={handleCopy}
                      aria-label="Copy setup levels"
                      className="btn-secondary min-h-[42px] flex-1 sm:flex-none px-3 whitespace-nowrap"
                    >
                      {copied ? <Check className="w-4 h-4 text-[var(--bull)]" /> : <Copy className="w-4 h-4" />}
                      <span>Copy</span>
                    </button>
                  )}

                  {plan && onSaveSignal && (
                    <button
                      type="button"
                      onClick={handleSave}
                      disabled={saving}
                      aria-label="Save setup"
                      className="btn-secondary min-h-[42px] flex-1 sm:flex-none px-3 whitespace-nowrap"
                    >
                      <BookmarkPlus className="w-4 h-4" />
                      <span>Save</span>
                    </button>
                  )}

                  {onOpenAlert && (
                    <button
                      type="button"
                      onClick={onOpenAlert}
                      aria-label="Set price alert"
                      className="btn-secondary min-h-[42px] w-[42px] p-0 shrink-0"
                    >
                      <Bell className="w-4 h-4" />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={onRefresh}
                    aria-label="Refresh decision"
                    className="btn-secondary min-h-[42px] w-[42px] p-0 shrink-0"
                  >
                    <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>

              <p className="text-[11px] text-[var(--text-muted)] leading-snug">
                {status.kind === 'demo'
                  ? 'Demo mode uses simulated prices. Research only — no automatic trading.'
                  : 'Research only — no orders are placed automatically.'}
                {analysis?.freshness?.last_candle_at
                  ? ` Updated ${fmtUtcTime(analysis.freshness.last_candle_at)}.`
                  : ''}
              </p>
            </>
          )}
        </section>

        {/* RIGHT: Calm Chart Preview (kept alongside decision on desktop, clean stack on mobile) */}
        <section className="panel overflow-hidden flex flex-col">
          <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-[var(--border-subtle)]">
            <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
              {symbol} · {timeframe} price chart
            </div>
            <button
              type="button"
              onClick={onOpenCharts}
              className="btn-ghost min-h-[28px] px-2 text-[11.5px]"
            >
              Tools & layers
              <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
          {chartData ? (
            <div className="h-[280px] sm:h-[360px] lg:h-[430px] w-full bg-[var(--bg-surface)]">
              <ProChart
                analysis={chartData}
                overlays={{ ...PREVIEW_OVERLAYS, signal: Boolean(plan) }}
                theme={theme}
                livePrice={status.kind === 'demo' ? livePrice : null}
              />
            </div>
          ) : (
            <div className="h-[260px] sm:h-[360px] lg:h-[430px] flex flex-col items-center justify-center gap-2 p-6 text-center">
              <p className="text-[13px] font-medium text-[var(--text-primary)]">No chart data yet</p>
              <p className="text-[12px] text-[var(--text-muted)] max-w-xs">
                {status.detail}
              </p>
            </div>
          )}
        </section>
      </div>

      {/* ONE-TAP DEEP RESEARCH LIST — flush hairline rows, progressive disclosure */}
      <section aria-label="Research details" className="panel divide-y divide-[var(--border-subtle)] overflow-hidden">
        <button
          type="button"
          onClick={() => setSheet('WHY')}
          className="w-full min-h-[52px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[var(--bg-hover)] transition cursor-pointer"
        >
          <div className="flex items-center gap-3 min-w-0">
            <HelpCircle className="w-4 h-4 text-[var(--text-muted)] shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-[var(--text-primary)]">Why this decision?</div>
              <div className="text-[11.5px] text-[var(--text-muted)] truncate">
                {analysis
                  ? `${method.label} · Key signals and model status`
                  : 'See how decisions and probabilities are produced'}
              </div>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-[var(--text-muted)] shrink-0" aria-hidden="true" />
        </button>

        {plan && (
          <button
            type="button"
            onClick={() => setSheet('SIZE')}
            className="w-full min-h-[52px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[var(--bg-hover)] transition cursor-pointer"
          >
            <div className="flex items-center gap-3 min-w-0">
              <Calculator className="w-4 h-4 text-[var(--text-muted)] shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <div className="text-[13px] font-medium text-[var(--text-primary)]">Position size calculator</div>
                <div className="text-[11.5px] text-[var(--text-muted)] truncate">
                  {riskResult
                    ? riskResult.allowed
                      ? `Up to ${riskResult.recommended_lots.toFixed(2)} lots (est. loss $${riskResult.actual_estimated_loss.toFixed(2)})`
                      : 'Trade refused — minimum lot exceeds your risk budget'
                    : 'Calculate safe lot size including trading costs'}
                </div>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-[var(--text-muted)] shrink-0" aria-hidden="true" />
          </button>
        )}

        {mtf && (
          <button
            type="button"
            onClick={() => setSheet('TFS')}
            className="w-full min-h-[52px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[var(--bg-hover)] transition cursor-pointer"
          >
            <div className="flex items-center gap-3 min-w-0">
              <Layers className="w-4 h-4 text-[var(--text-muted)] shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <div className="text-[13px] font-medium text-[var(--text-primary)]">Other timeframes</div>
                <div className="text-[11.5px] text-[var(--text-muted)] truncate">
                  {mtf.alignment} ({mtf.bull_count} up / {mtf.bear_count} down across 5 charts)
                </div>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-[var(--text-muted)] shrink-0" aria-hidden="true" />
          </button>
        )}

        {canShowJournal && (
          <button
            type="button"
            onClick={() => setSheet('JOURNAL')}
            className="w-full min-h-[52px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[var(--bg-hover)] transition cursor-pointer"
          >
            <div className="flex items-center gap-3 min-w-0">
              <ListChecks className="w-4 h-4 text-[var(--text-muted)] shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <div className="text-[13px] font-medium text-[var(--text-primary)]">Saved setups</div>
                <div className="text-[11.5px] text-[var(--text-muted)] truncate">
                  {signals.length === 0 ? 'No saved setups yet' : `${signals.length} saved in your journal`}
                </div>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-[var(--text-muted)] shrink-0" aria-hidden="true" />
          </button>
        )}
      </section>

      {/* SHEET: Why this decision? */}
      <Sheet
        open={sheet === 'WHY'}
        title="Why this decision?"
        subtitle={`${meta.name} (${symbol}) · ${timeframe}`}
        onClose={() => setSheet(null)}
      >
        {!analysis ? (
          <p className="text-[13px] text-[var(--text-secondary)] leading-relaxed">{status.detail}</p>
        ) : (
          <div className="space-y-5">
            <div className="space-y-1.5">
              <div className="text-[12px] font-medium text-[var(--text-primary)]">Summary</div>
              <p className="text-[13px] text-[var(--text-secondary)] leading-relaxed">{explanation}</p>
            </div>

            {analysis.prediction.thesis.length > 0 && (
              <div className="pt-4 border-t border-[var(--border-subtle)] space-y-2">
                <div className="text-[12px] font-medium text-[var(--text-primary)]">Supporting observations</div>
                <ul className="space-y-1.5">
                  {analysis.prediction.thesis.map((t, i) => (
                    <li key={i} className="text-[12.5px] text-[var(--text-secondary)] leading-snug flex gap-2">
                      <span className="text-[var(--text-muted)] select-none">–</span>
                      <span>{t}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="pt-4 border-t border-[var(--border-subtle)] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-[var(--text-primary)]">Method</span>
                <StatusBadge label={method.label} tone={method.isModelBased ? 'bull' : 'neutral'} />
              </div>
              {method.isModelBased && analysis.prediction.probabilities ? (
                <div className="space-y-2 text-[12px]">
                  <div className="flex justify-between font-mono-num">
                    <span className="text-[var(--bull)]">Up {analysis.prediction.probabilities.up.toFixed(0)}%</span>
                    <span className="text-[var(--text-muted)]">Flat {analysis.prediction.probabilities.flat.toFixed(0)}%</span>
                    <span className="text-[var(--bear)]">Down {analysis.prediction.probabilities.down.toFixed(0)}%</span>
                  </div>
                  <div className="h-1.5 rounded-[2px] overflow-hidden flex bg-[var(--bg-elevated)]">
                    <div style={{ width: `${analysis.prediction.probabilities.up}%`, background: 'var(--bull)' }} />
                    <div style={{ width: `${analysis.prediction.probabilities.flat}%`, background: 'var(--border-strong)' }} />
                    <div style={{ width: `${analysis.prediction.probabilities.down}%`, background: 'var(--bear)' }} />
                  </div>
                  {analysis.prediction.model.oos_accuracy !== null && (
                    <p className="text-[11.5px] text-[var(--text-muted)]">
                      Out-of-sample accuracy: {analysis.prediction.model.oos_accuracy.toFixed(1)}%
                      {analysis.prediction.model.baseline_accuracy != null
                        ? ` vs ${analysis.prediction.model.baseline_accuracy.toFixed(1)}% baseline`
                        : ''}
                      .
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-[12px] text-[var(--text-muted)] leading-relaxed">
                  {analysis.prediction.model.reason ||
                    'Indicator rules only. No trained machine learning probability is shown when historical data is insufficient.'}
                </p>
              )}
            </div>

            <div className="pt-4 border-t border-[var(--border-subtle)] space-y-2.5">
              <div className="text-[12px] font-medium text-[var(--text-primary)]">Signal breakdown</div>
              {analysis.prediction.pillars.map((p) => {
                const col = p.score >= 55 ? 'var(--bull)' : p.score <= 45 ? 'var(--bear)' : 'var(--gold)';
                return (
                  <div key={p.label} className="space-y-1">
                    <div className="flex justify-between text-[12px]">
                      <span className="text-[var(--text-secondary)]">
                        {p.label} <span className="text-[var(--text-muted)]">({p.weight})</span>
                      </span>
                      <span className="font-mono-num" style={{ color: col }}>
                        {p.score.toFixed(0)}/100
                      </span>
                    </div>
                    <div className="h-1 rounded-[2px] bg-[var(--bg-elevated)] overflow-hidden">
                      <div className="h-full" style={{ width: `${p.score}%`, backgroundColor: col }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </Sheet>

      {/* SHEET: Position size calculator */}
      <Sheet
        open={sheet === 'SIZE'}
        title="Position size calculator"
        subtitle={plan ? `${symbol} · Stop ${plan.risk_pips} pips away` : symbol}
        onClose={() => setSheet(null)}
      >
        <div className="space-y-4">
          <p className="text-[12.5px] text-[var(--text-secondary)] leading-relaxed">
            Sizes down to your broker volume step and includes spread, slippage, and commission. Refuses trades when the minimum lot exceeds your budget.
          </p>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="dec-balance" className="block text-[11.5px] text-[var(--text-secondary)] mb-1">
                Account (USD)
              </label>
              <input
                id="dec-balance"
                type="number"
                min="1"
                value={balance}
                onChange={(e) => onChangeRisk(Math.max(1, Number(e.target.value) || 0), riskPct)}
                className="field-input font-mono-num min-h-[40px]"
              />
            </div>
            <div>
              <label htmlFor="dec-risk" className="block text-[11.5px] text-[var(--text-secondary)] mb-1">
                Risk (%)
              </label>
              <input
                id="dec-risk"
                type="number"
                step="0.1"
                min="0.05"
                max="10"
                value={riskPct}
                onChange={(e) => onChangeRisk(balance, Math.max(0.05, Math.min(10, Number(e.target.value) || 0)))}
                className="field-input font-mono-num min-h-[40px]"
              />
            </div>
          </div>

          {riskResult ? (
            <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2 text-[13px]">
              <div className="flex justify-between">
                <span className="text-[var(--text-muted)]">Risk budget</span>
                <span className="font-mono-num">${riskResult.risk_budget.toFixed(2)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-muted)]">Recommended max size</span>
                <span
                  className={`font-mono-num font-semibold ${
                    riskResult.allowed ? 'text-[var(--text-primary)]' : 'text-[var(--bear)]'
                  }`}
                >
                  {riskResult.allowed ? `${riskResult.recommended_lots.toFixed(2)} lots` : '0.00 lots (refused)'}
                </span>
              </div>
              {riskResult.allowed ? (
                <div className="flex justify-between">
                  <span className="text-[var(--text-muted)]">Est. loss incl. costs</span>
                  <span className="font-mono-num">
                    ${riskResult.actual_estimated_loss.toFixed(2)} ({riskResult.actual_risk_pct.toFixed(2)}%)
                  </span>
                </div>
              ) : (
                <p className="text-[12px] text-[var(--bear)] leading-relaxed pt-1">{riskResult.reason}</p>
              )}
            </div>
          ) : (
            <p className="text-[12.5px] text-[var(--text-muted)]">
              Position sizing requires an active directional setup with a stop loss.
            </p>
          )}
        </div>
      </Sheet>

      {/* SHEET: Other timeframes */}
      <Sheet
        open={sheet === 'TFS'}
        title="Other timeframes"
        subtitle={`${meta.name} (${symbol})`}
        onClose={() => setSheet(null)}
      >
        <div className="divide-y divide-[var(--border-subtle)]">
          {(mtf?.rows ?? []).map((r) => (
            <button
              key={r.timeframe}
              type="button"
              onClick={() => {
                onSelectTimeframe(r.timeframe);
                setSheet(null);
              }}
              className="w-full min-h-[48px] py-2.5 flex items-center justify-between gap-3 text-left hover:bg-[var(--bg-hover)] px-2 rounded-[4px] cursor-pointer"
            >
              <div>
                <span className="text-[13px] font-semibold text-[var(--text-primary)]">{r.timeframe}</span>
                <span className="text-[11.5px] text-[var(--text-muted)] ml-2 capitalize">
                  {r.unavailable ? 'Unavailable' : r.structure.toLowerCase()}
                </span>
              </div>
              <span className={`text-[12.5px] font-medium ${biasTone(r.bias).text}`}>
                {r.unavailable ? '—' : r.bias}
              </span>
            </button>
          ))}
        </div>
      </Sheet>

      {/* SHEET: Saved setups (only in full dashboard mode) */}
      {canShowJournal && (
        <Sheet
          open={sheet === 'JOURNAL'}
          title="Saved setups"
          subtitle={`${signals.length} recorded`}
          onClose={() => setSheet(null)}
        >
          {signals.length === 0 ? (
            <p className="text-[12.5px] text-[var(--text-muted)] py-4 text-center">
              Save a BUY or SELL setup to track its outcome here.
            </p>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)]">
              {signals.slice(0, 15).map((s) => {
                const sd = s.symbol === 'XAUUSD' ? 2 : 5;
                return (
                  <div key={s.id} className="py-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12.5px] font-semibold">
                        {s.symbol}{' '}
                        <span className="font-normal text-[var(--text-muted)]">{s.timeframe}</span>{' '}
                        <span className={biasTone(s.bias).text}>{s.bias}</span>
                      </span>
                      <StatusBadge
                        label={s.status}
                        tone={s.status === 'HIT_TP' ? 'bull' : s.status === 'HIT_SL' ? 'bear' : 'neutral'}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11.5px] font-mono-num text-[var(--text-secondary)]">
                      <span>In {fmtPrice(s.entry, sd)}</span>
                      <span>SL {fmtPrice(s.sl, sd)}</span>
                      <span>TP {fmtPrice(s.tp2, sd)}</span>
                    </div>
                    <div className="flex justify-end gap-1.5 pt-1">
                      {s.status === 'OPEN' && onUpdateSignalStatus && (
                        <>
                          <button
                            type="button"
                            onClick={() => onUpdateSignalStatus(s.id, 'HIT_TP', s.rr)}
                            className="btn-secondary min-h-[28px] px-2 text-[11px] text-[var(--bull)]"
                          >
                            Mark TP
                          </button>
                          <button
                            type="button"
                            onClick={() => onUpdateSignalStatus(s.id, 'HIT_SL', -1)}
                            className="btn-secondary min-h-[28px] px-2 text-[11px] text-[var(--bear)]"
                          >
                            Mark SL
                          </button>
                        </>
                      )}
                      {onDeleteSignal && (
                        <button
                          type="button"
                          onClick={() => onDeleteSignal(s.id)}
                          aria-label="Delete saved setup"
                          className="btn-ghost w-7 h-7 p-0 hover:text-[var(--bear)]"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Sheet>
      )}
    </div>
  );
}
