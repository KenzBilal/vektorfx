import { useEffect, useRef, useState } from 'react';
import { AreaSeries, ColorType, createChart, type Time } from 'lightweight-charts';
import { Play, Upload } from 'lucide-react';
import type { BacktestResponse, PairSymbol, Timeframe } from '../types';
import { api, fmtPrice } from '../api';
import { StatusBadge } from './StatusBadge';

const PAIRS: PairSymbol[] = ['AUDUSD', 'EURUSD', 'GBPUSD', 'NZDUSD', 'XAUUSD'];
const TFS: Timeframe[] = ['M5', 'M15', 'H1', 'H4', 'D1'];

interface BacktestViewProps {
  defaultSymbol: PairSymbol;
  defaultTimeframe: Timeframe;
  theme: 'dark' | 'light';
  onNotify: (msg: string) => void;
  reader?: {
    run: (rr: number, confidence: number) => Promise<BacktestResponse>;
    selectPair: (symbol: PairSymbol) => void;
    selectFrame: (tf: Timeframe) => void;
  };
}

function EquityChart({ points, theme }: { points: Array<{ time: number; equity: number }>; theme: 'dark' | 'light' }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const isDark = theme === 'dark';

  useEffect(() => {
    const el = ref.current;
    if (!el || points.length < 2) return;
    const borderColor = isDark ? '#242830' : '#dfe3e8';
    const chart = createChart(el, {
      handleScroll: { vertTouchDrag: false },
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: isDark ? '#8e96a4' : '#555d6b',
        fontFamily: "'JetBrains Mono', ui-monospace, monospace",
        fontSize: 10,
      },
      grid: {
        vertLines: { color: isDark ? 'rgba(255,255,255,0.04)' : 'rgba(17,19,24,0.04)' },
        horzLines: { color: isDark ? 'rgba(255,255,255,0.04)' : 'rgba(17,19,24,0.04)' },
      },
      rightPriceScale: { borderColor },
      timeScale: { borderColor, timeVisible: true },
    });

    const profitable = points[points.length - 1].equity >= points[0].equity;
    const lineColor = profitable ? (isDark ? '#40c98a' : '#157f52') : isDark ? '#d03b51' : '#c43248';
    const topColor = profitable ? 'rgba(43,182,115,0.18)' : 'rgba(229,83,101,0.18)';
    const series = chart.addSeries(AreaSeries, {
      lineColor,
      topColor,
      bottomColor: 'rgba(0,0,0,0)',
      lineWidth: 2,
    });
    series.setData(points.map((p) => ({ time: p.time as Time, value: p.equity })));
    chart.timeScale().fitContent();

    const ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        if (e.contentRect.width > 0 && e.contentRect.height > 0) {
          chart.applyOptions({ width: e.contentRect.width, height: e.contentRect.height });
        }
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
    };
  }, [points, isDark]);

  return <div ref={ref} className="w-full h-[220px]" />;
}

export function BacktestView({ defaultSymbol, defaultTimeframe, theme, onNotify, reader }: BacktestViewProps) {
  const [symbol, setSymbol] = useState<PairSymbol>(defaultSymbol);
  const [tf, setTf] = useState<Timeframe>(defaultTimeframe);
  const [target, setTarget] = useState('2');
  const [score, setScore] = useState('55');
  const rr = Number(target);
  const minConf = Number(score);
  const [useCsv, setUseCsv] = useState(false);
  const [result, setResult] = useState<BacktestResponse | null>(null);
  const [running, setRunning] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const run = async (csvOverride?: boolean) => {
    setResult(null);
    if (!(rr >= 1 && rr <= 5) || Number(rr.toFixed(2)) !== rr ||
        !Number.isInteger(minConf) || minConf < 45 || minConf > 90) {
      setRunning(false);
      onNotify('Use R:R 1–5 and an integer setup score of 45–90.');
      return;
    }
    setRunning(true);
    try {
      const data = reader
        ? await reader.run(rr, minConf)
        : await api.runBacktest(symbol, tf, rr, minConf, csvOverride ?? useCsv);
      setResult(data);
    } catch (e) {
      onNotify((e as Error).message);
    } finally {
      setRunning(false);
    }
  };

  useEffect(() => {
    if (reader) return;
    const timer = window.setTimeout(() => void run(false), 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setRunning(true);
    setResult(null);
    try {
      const info = await api.uploadCSV(symbol, tf, file);
      setUseCsv(true);
      onNotify(`Loaded ${info.rows} bars for ${info.symbol} (${info.timeframe}).`);
      await run(true);
    } catch (err) {
      onNotify(`CSV error: ${(err as Error).message}`);
    } finally {
      setRunning(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const d = result?.digits ?? (symbol === 'XAUUSD' ? 2 : 5);
  const m = result?.error ? undefined : result?.metrics;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-[15px] font-semibold tracking-tight text-[var(--text-primary)]">{result?.folds ? 'Walk-forward backtest' : 'Historical simulation'}</h1>
          <p className="text-[11.5px] text-[var(--text-muted)]">
            Simulation only · Next-bar open entry, round-trip costs, conservative SL-first fills
          </p>
        </div>
      </div>

      {/* Parameter toolbar */}
      <section className="panel p-3.5 flex flex-col lg:flex-row lg:items-end justify-between gap-3">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 flex-1">
          <div>
            <label htmlFor="bt-pair" className="block text-[10.5px] text-[var(--text-muted)] mb-1">
              Instrument
            </label>
            <select
              id="bt-pair"
              value={symbol}
              disabled={running}
              onChange={(e) => {
                setResult(null);
                setUseCsv(false);
                (reader?.selectPair ?? setSymbol)(e.target.value as PairSymbol);
              }}
              className="field-input font-medium"
            >
              {PAIRS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="bt-tf" className="block text-[10.5px] text-[var(--text-muted)] mb-1">
              Timeframe
            </label>
            <select
              id="bt-tf"
              value={tf}
              disabled={running}
              onChange={(e) => {
                setResult(null);
                setUseCsv(false);
                (reader?.selectFrame ?? setTf)(e.target.value as Timeframe);
              }}
              className="field-input font-medium"
            >
              {TFS.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="bt-rr" className="block text-[10.5px] text-[var(--text-muted)] mb-1">
              Target R:R
            </label>
            <input
              id="bt-rr"
              type="number"
              step="0.01"
              min="1"
              max="5"
              value={target}
              disabled={running}
              onChange={(e) => {
                setResult(null);
                setTarget(e.target.value);
              }}
              className="field-input font-mono-num"
            />
          </div>
          <div>
            <label htmlFor="bt-conf" className="block text-[10.5px] text-[var(--text-muted)] mb-1">
              Min setup score
            </label>
            <input
              id="bt-conf"
              type="number"
              min="45"
              max="90"
              value={score}
              disabled={running}
              onChange={(e) => {
                setResult(null);
                setScore(e.target.value);
              }}
              className="field-input font-mono-num"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!reader && (
            <>
              <input ref={fileRef} type="file" accept=".csv,.txt" className="hidden" onChange={handleUpload} />
              {useCsv && (
                <button type="button" disabled={running} className="btn-ghost" onClick={() => {
                  setUseCsv(false);
                  setResult(null);
                }}>CSV · Reset</button>
              )}
              <button type="button" disabled={running} onClick={() => fileRef.current?.click()} className="btn-secondary min-h-[36px] flex-1 sm:flex-none">
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                Import CSV
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => run()}
            disabled={running}
            className="btn-primary min-h-[36px] flex-1 sm:flex-none"
          >
            <Play className="w-3.5 h-3.5" aria-hidden="true" />
            {running ? 'Running…' : 'Run test'}
          </button>
        </div>
      </section>

      {!running && !result && <p className="text-sm text-[var(--text-secondary)]" role="status">
        Run test to simulate {symbol} · {tf} with these settings.
      </p>}
      {result?.error && (
        <div role="alert" className="panel p-4 border-[var(--gold-border)] bg-[var(--gold-soft)] text-[12px] text-[var(--gold)]">
          {result.error}
        </div>
      )}

      {result && !result.error && result.is_synthetic && (
        <div className="panel px-3.5 py-2.5 border-[var(--gold-border)] bg-[var(--gold-soft)] text-[12px] text-[var(--gold)]">
          <strong>Synthetic demo simulation.</strong> Results below are not real-market evidence. Import an MT5 CSV to test historical broker data.
        </div>
      )}

      {/* Plain-English takeaway sentence + single compact KPI strip */}
      {m && m.total_trades !== undefined && (
        <section className="panel overflow-hidden">
          <div className="px-4 py-3 border-b border-[var(--border-subtle)] text-[13px] text-[var(--text-secondary)]">
            {m.total_trades === 0 ? (
              'No setups met your filters on this history window. No trades were simulated.'
            ) : (
              <>
                Across <strong className="text-[var(--text-primary)]">{m.total_trades} simulated trades</strong>, this rule finished{' '}
                <strong className={(m.total_return_pct ?? 0) >= 0 ? 'text-[var(--bull)]' : 'text-[var(--bear)]'}>
                  {(m.total_return_pct ?? 0) >= 0 ? '+' : ''}
                  {m.total_return_pct ?? 0}%
                </strong>{' '}
                after costs, with a <strong className="text-[var(--text-primary)]">{m.win_rate ?? 0}% win rate</strong> and{' '}
                <strong className="text-[var(--text-primary)]">{m.max_drawdown_pct ?? 0}% worst drop</strong>.
              </>
            )}
          </div>
          {m.total_trades > 0 && <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-[var(--border-subtle)]">
            {[
              { label: 'Trades', value: String(m.total_trades), tone: 'text-[var(--text-primary)]' },
              { label: 'Win rate', value: `${m.win_rate ?? 0}%`, tone: (m.win_rate ?? 0) >= 45 ? 'text-[var(--bull)]' : 'text-[var(--bear)]' },
              { label: 'Profit factor', value: m.profit_factor?.toFixed(2) ?? '—', tone: (m.profit_factor ?? 0) >= 1.2 ? 'text-[var(--bull)]' : 'text-[var(--text-primary)]' },
              { label: 'Expectancy', value: `${(m.expected_r ?? 0) >= 0 ? '+' : ''}${m.expected_r ?? 0}R`, tone: (m.expected_r ?? 0) >= 0 ? 'text-[var(--bull)]' : 'text-[var(--bear)]' },
              { label: 'Net return', value: `${(m.total_return_pct ?? 0) >= 0 ? '+' : ''}${m.total_return_pct ?? 0}%`, tone: (m.total_return_pct ?? 0) >= 0 ? 'text-[var(--bull)]' : 'text-[var(--bear)]' },
              { label: 'Max drawdown', value: `${m.max_drawdown_pct ?? 0}%`, tone: 'text-[var(--bear)]' },
            ].map((k) => (
              <div key={k.label} className="p-3.5">
                <div className="text-[11px] text-[var(--text-muted)]">{k.label}</div>
                <div className={`font-mono-num text-[17px] font-semibold mt-0.5 ${k.tone}`}>{k.value}</div>
              </div>
            ))}
          </div>}
        </section>
      )}

      {/* Equity curve + costs & feature importance */}
      {result && !result.error && (
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-3">
          <section className="panel p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">Equity curve (1% risk / setup)</h2>
              <StatusBadge label={`Source: ${result.source}`} tone={result.is_synthetic ? 'warn' : 'neutral'} />
            </div>
            {result.equity_curve.length >= 2 ? (
              <EquityChart points={result.equity_curve} theme={theme} />
            ) : (
              <div className="h-[220px] flex items-center justify-center text-[12px] text-[var(--text-muted)]">
                No setups met minimum setup score ({minConf}).
              </div>
            )}
          </section>

          <section className="panel p-4 space-y-3">
            <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">Costs & notes</h2>
            {result.costs && (
              <div className="space-y-1 text-[11.5px] font-mono-num text-[var(--text-secondary)]">
                <div className="flex justify-between">
                  <span className="font-sans text-[var(--text-muted)]">Spread</span>
                  <span>{result.costs.spread_pips}p</span>
                </div>
                <div className="flex justify-between">
                  <span className="font-sans text-[var(--text-muted)]">Slippage</span>
                  <span>{result.costs.slippage_pips}p</span>
                </div>
                <div className="flex justify-between">
                  <span className="font-sans text-[var(--text-muted)]">Commission RT</span>
                  <span>${result.costs.commission_per_lot_rt}/lot</span>
                </div>
                <div className="flex justify-between">
                  <span className="font-sans text-[var(--text-muted)]">Total drag</span>
                  <span>{result.costs.total_cost_r}R</span>
                </div>
                {m?.baseline_buy_hold_pct !== undefined && (
                  <div className="flex justify-between pt-1 border-t border-[var(--border-subtle)]">
                    <span className="font-sans text-[var(--text-muted)]">Buy & hold</span>
                    <span>
                      {m.baseline_buy_hold_pct >= 0 ? '+' : ''}
                      {m.baseline_buy_hold_pct}%
                    </span>
                  </div>
                )}
              </div>
            )}

            <div className="pt-2 border-t border-[var(--border-subtle)]">
              <div className="text-[11px] font-medium text-[var(--text-secondary)] mb-1.5">ML feature importance</div>
              {result.feature_importance.length > 0 ? (
                <div className="space-y-2">
                  {result.feature_importance.map((fi) => (
                    <div key={fi.key}>
                      <div className="flex justify-between text-[11px] mb-0.5">
                        <span className="text-[var(--text-secondary)]">{fi.feature}</span>
                        <span className="font-mono-num">{fi.importance.toFixed(1)}%</span>
                      </div>
                      <div className="h-1 rounded-[2px] bg-[var(--bg-elevated)] overflow-hidden">
                        <div className="h-full bg-[var(--accent-line)]" style={{ width: `${Math.min(100, fi.importance)}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[11px] text-[var(--text-muted)]">
                  Unavailable without a trained ML fold on the Python backend.
                </p>
              )}
            </div>

            {result.limitations && result.limitations.length > 0 && (
              <ul className="pt-2 border-t border-[var(--border-subtle)] space-y-1 text-[11px] text-[var(--text-muted)]">
                {result.limitations.map((lim, idx) => (
                  <li key={idx}>– {lim}</li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      {/* Simulated trades: card list on mobile, table on >= sm */}
      {result && !result.error && result.trades.length > 0 && (
        <section className="panel p-4">
          <h2 className="text-[13px] font-semibold text-[var(--text-primary)] mb-3">
            Simulated trades ({result.trades.length} of {m?.total_trades})
          </h2>

          <div className="sm:hidden space-y-2">
            {result.trades.map((t) => (
              <div key={t.id} className="p-3 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)] space-y-1.5 font-mono-num text-[11px]">
                <div className="flex items-center justify-between font-sans">
                  <span className={`font-semibold ${t.side === 'BUY' ? 'text-[var(--bull)]' : 'text-[var(--bear)]'}`}>
                    #{t.id} {t.side}
                  </span>
                  <div className="flex items-center gap-2">
                    <StatusBadge
                      label={t.outcome}
                      tone={t.outcome === 'TP' ? 'bull' : t.outcome === 'SL' ? 'bear' : 'neutral'}
                    />
                    <span className={`font-mono-num font-semibold ${t.pnl_r > 0 ? 'text-[var(--bull)]' : t.pnl_r < 0 ? 'text-[var(--bear)]' : 'text-[var(--text-muted)]'}`}>
                      {t.pnl_r > 0 ? '+' : ''}
                      {t.pnl_r}R
                    </span>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2 text-[var(--text-secondary)]">
                  <div>In {fmtPrice(t.entry, d)}</div>
                  <div>SL {fmtPrice(t.sl, d)}</div>
                  <div>TP {fmtPrice(t.tp, d)}</div>
                  <div>Out {fmtPrice(t.exit, d)}</div>
                </div>
              </div>
            ))}
          </div>

          <div className="hidden sm:block overflow-x-auto">
            <table className="w-full text-[11.5px] font-mono-num">
              <thead>
                <tr className="text-left text-[var(--text-muted)] border-b border-[var(--border-subtle)] font-sans">
                  <th className="py-2 pr-3 font-medium">#</th>
                  <th className="py-2 pr-3 font-medium">Side</th>
                  <th className="py-2 pr-3 font-medium">Entry</th>
                  <th className="py-2 pr-3 font-medium">SL</th>
                  <th className="py-2 pr-3 font-medium">TP</th>
                  <th className="py-2 pr-3 font-medium">Exit</th>
                  <th className="py-2 pr-3 font-medium">Score</th>
                  <th className="py-2 pr-3 font-medium">Outcome</th>
                  <th className="py-2 text-right font-medium">Result</th>
                </tr>
              </thead>
              <tbody>
                {result.trades.map((t) => (
                  <tr key={t.id} className="border-b border-[var(--border-subtle)] last:border-0">
                    <td className="py-2 pr-3 text-[var(--text-muted)]">{t.id}</td>
                    <td className={`py-2 pr-3 font-semibold ${t.side === 'BUY' ? 'text-[var(--bull)]' : 'text-[var(--bear)]'}`}>
                      {t.side}
                    </td>
                    <td className="py-2 pr-3">{fmtPrice(t.entry, d)}</td>
                    <td className="py-2 pr-3 text-[var(--bear)]">{fmtPrice(t.sl, d)}</td>
                    <td className="py-2 pr-3 text-[var(--bull)]">{fmtPrice(t.tp, d)}</td>
                    <td className="py-2 pr-3">{fmtPrice(t.exit, d)}</td>
                    <td className="py-2 pr-3">{t.confidence}</td>
                    <td className="py-2 pr-3 font-sans">
                      <StatusBadge
                        label={t.outcome}
                        tone={t.outcome === 'TP' ? 'bull' : t.outcome === 'SL' ? 'bear' : 'neutral'}
                      />
                    </td>
                    <td
                      className={`py-2 text-right font-semibold ${
                        t.pnl_r > 0 ? 'text-[var(--bull)]' : t.pnl_r < 0 ? 'text-[var(--bear)]' : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {t.pnl_r > 0 ? '+' : ''}
                      {t.pnl_r}R
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
