import { useEffect, useRef, useState } from 'react';
import { AreaSeries, ColorType, createChart, type Time } from 'lightweight-charts';
import { FlaskConical, Play, Upload } from 'lucide-react';
import type { BacktestResponse, PairSymbol, Timeframe } from '../types';
import { api, fmtPrice } from '../api';

const PAIRS: PairSymbol[] = ['AUDUSD', 'EURUSD', 'GBPUSD', 'NZDUSD', 'XAUUSD'];
const TFS: Timeframe[] = ['M5', 'M15', 'H1', 'H4', 'D1'];

interface BacktestViewProps {
  defaultSymbol: PairSymbol;
  defaultTimeframe: Timeframe;
  theme: 'dark' | 'light';
  onNotify: (msg: string) => void;
}

function EquityChart({ points, theme }: { points: Array<{ time: number; equity: number }>; theme: 'dark' | 'light' }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const isDark = theme === 'dark';

  useEffect(() => {
    const el = ref.current;
    if (!el || points.length < 2) return;
    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: isDark ? '#94a3b8' : '#475569',
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 10,
      },
      grid: {
        vertLines: { color: isDark ? 'rgba(148,163,184,0.05)' : 'rgba(15,23,42,0.04)' },
        horzLines: { color: isDark ? 'rgba(148,163,184,0.05)' : 'rgba(15,23,42,0.04)' },
      },
      rightPriceScale: { borderColor: 'rgba(148,163,184,0.12)' },
      timeScale: { borderColor: 'rgba(148,163,184,0.12)', timeVisible: true },
    });

    const profitable = points[points.length - 1].equity >= points[0].equity;
    const series = chart.addSeries(AreaSeries, {
      lineColor: profitable ? '#10b981' : '#f43f5e',
      topColor: profitable ? 'rgba(16,185,129,0.28)' : 'rgba(244,63,94,0.28)',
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

export function BacktestView({ defaultSymbol, defaultTimeframe, theme, onNotify }: BacktestViewProps) {
  const [symbol, setSymbol] = useState<PairSymbol>(defaultSymbol);
  const [tf, setTf] = useState<Timeframe>(defaultTimeframe);
  const [rr, setRr] = useState(2.0);
  const [minConf, setMinConf] = useState(55);
  const [useCsv, setUseCsv] = useState(false);
  const [result, setResult] = useState<BacktestResponse | null>(null);
  const [running, setRunning] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const run = async (csvOverride?: boolean) => {
    setRunning(true);
    try {
      const data = await api.runBacktest(symbol, tf, rr, minConf, csvOverride ?? useCsv);
      setResult(data);
    } catch (e) {
      onNotify((e as Error).message);
    } finally {
      setRunning(false);
    }
  };

  useEffect(() => {
    run(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const info = await api.uploadCSV(symbol, tf, file);
      setUseCsv(true);
      onNotify(`Loaded ${info.rows} MT5 bars for ${info.symbol} (${info.timeframe})`);
      await run(true);
    } catch (err) {
      onNotify(`CSV Error: ${(err as Error).message}`);
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const d = symbol === 'XAUUSD' ? 2 : 5;
  const m = result?.metrics;

  return (
    <div className="space-y-4 animate-fade-up">
      {/* Controls Bar */}
      <div className="glass-panel rounded-2xl p-4 flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="block text-[10px] uppercase tracking-wider text-[var(--text-muted)] mb-1">Pair</label>
            <select
              value={symbol}
              onChange={(e) => setSymbol(e.target.value as PairSymbol)}
              className="px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs font-semibold focus:outline-none"
            >
              {PAIRS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[10px] uppercase tracking-wider text-[var(--text-muted)] mb-1">Timeframe</label>
            <select
              value={tf}
              onChange={(e) => setTf(e.target.value as Timeframe)}
              className="px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs font-semibold focus:outline-none"
            >
              {TFS.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[10px] uppercase tracking-wider text-[var(--text-muted)] mb-1">Target R:R</label>
            <input
              type="number"
              step="0.25"
              min="1"
              max="5"
              value={rr}
              onChange={(e) => setRr(Number(e.target.value) || 2)}
              className="w-20 px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] font-mono-num text-xs focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[10px] uppercase tracking-wider text-[var(--text-muted)] mb-1">Min Conf %</label>
            <input
              type="number"
              min="45"
              max="85"
              value={minConf}
              onChange={(e) => setMinConf(Number(e.target.value) || 55)}
              className="w-20 px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] font-mono-num text-xs focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input ref={fileRef} type="file" accept=".csv,.txt" className="hidden" onChange={handleUpload} />
          <button
            onClick={() => fileRef.current?.click()}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium elevated-card hover:bg-[var(--bg-hover)] transition cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5 text-[var(--ai-cyan)]" />
            Import MT5 CSV
          </button>
          <button
            onClick={() => run()}
            disabled={running}
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition cursor-pointer disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5" />
            {running ? 'Testing…' : 'Run Walk-Forward'}
          </button>
        </div>
      </div>

      {result?.error && (
        <div className="glass-panel rounded-2xl p-4 text-xs text-amber-400 border-amber-500/30">{result.error}</div>
      )}

      {result && !result.error && result.is_synthetic && (
        <div className="glass-panel rounded-2xl px-4 py-2.5 text-xs bg-amber-500/10 text-amber-300 border-amber-500/30">
          <strong>SYNTHETIC DEMO SIMULATION:</strong> Metrics below are computed on generated demo candles — NOT real-market evidence. Import an MT5 CSV or connect live MT5 history to evaluate real data.
        </div>
      )}

      {/* KPI Strip */}
      {m && m.total_trades !== undefined && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {[
            { label: 'Win Rate', value: `${m.win_rate ?? 0}%`, accent: (m.win_rate ?? 0) >= 45 ? 'text-[var(--bull)]' : 'text-[var(--bear)]' },
            { label: 'Profit Factor', value: (m.profit_factor ?? 0).toFixed(2), accent: (m.profit_factor ?? 0) >= 1.2 ? 'text-[var(--bull)]' : 'text-[var(--text-primary)]' },
            { label: 'Expected R', value: `${(m.expected_r ?? 0) >= 0 ? '+' : ''}${m.expected_r ?? 0}R`, accent: (m.expected_r ?? 0) >= 0 ? 'text-[var(--bull)]' : 'text-[var(--bear)]' },
            { label: 'Net Return', value: `${(m.total_return_pct ?? 0) >= 0 ? '+' : ''}${m.total_return_pct ?? 0}%`, accent: (m.total_return_pct ?? 0) >= 0 ? 'text-[var(--bull)]' : 'text-[var(--bear)]' },
            { label: 'Max Drawdown', value: `${m.max_drawdown_pct ?? 0}%`, accent: 'text-[var(--bear)]' },
            { label: 'Setups Tested', value: String(m.total_trades), accent: 'text-[var(--text-primary)]' },
          ].map((k) => (
            <div key={k.label} className="glass-panel rounded-2xl p-4">
              <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">{k.label}</div>
              <div className={`font-mono-num text-xl font-bold mt-1 ${k.accent}`}>{k.value}</div>
            </div>
          ))}
        </div>
      )}

      {result && !result.error && (result.costs || (result.limitations && result.limitations.length > 0)) && (
        <div className="glass-panel rounded-2xl p-4 text-[11px] text-[var(--text-secondary)] space-y-1.5">
          {result.costs && (
            <div className="font-mono-num text-[var(--text-primary)]">
              Costs modeled (round-trip): spread {result.costs.spread_pips}p · slippage {result.costs.slippage_pips}p · comm ${result.costs.commission_per_lot_rt}/lot · total drag {result.costs.total_cost_r}R
              {m?.baseline_buy_hold_pct !== undefined ? ` · Buy&Hold ${m.baseline_buy_hold_pct >= 0 ? '+' : ''}${m.baseline_buy_hold_pct}%` : ''}
            </div>
          )}
          {result.limitations?.map((lim, idx) => (
            <div key={idx} className="text-[var(--text-muted)]">• {lim}</div>
          ))}
        </div>
      )}

      {/* Equity Curve + Feature Importance */}
      {result && !result.error && (
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_340px] gap-4">
          <div className="glass-panel rounded-2xl p-5">
            <div className="flex items-center justify-between mb-3">
              <div className="flex flex-wrap items-center gap-2">
                <FlaskConical className="w-4 h-4 text-[var(--ai-cyan)]" />
                <h3 className="text-sm font-semibold">Out-of-Sample Equity Curve</h3>
              </div>
              <span className="text-[10px] font-mono-num px-2 py-0.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
                Source: {result.source} · 1% risk / setup
              </span>
            </div>
            {result.equity_curve.length >= 2 ? (
              <EquityChart points={result.equity_curve} theme={theme} />
            ) : (
              <div className="h-[220px] flex items-center justify-center text-xs text-[var(--text-muted)]">
                No setups met the confidence filter ({minConf}%). Try lowering Min Conf %.
              </div>
            )}
          </div>

          <div className="glass-panel rounded-2xl p-5">
            <h3 className="text-sm font-semibold mb-1">ML Feature Importance</h3>
            <p className="text-[11px] text-[var(--text-muted)] mb-4">
              Top drivers in the RandomForest + GradientBoosting ensemble
            </p>
            <div className="space-y-2.5">
              {result.feature_importance.length > 0 ? (
                result.feature_importance.map((fi) => (
                  <div key={fi.key}>
                    <div className="flex justify-between text-[11px] mb-1">
                      <span className="text-[var(--text-secondary)]">{fi.feature}</span>
                      <span className="font-mono-num font-semibold text-[var(--ai-cyan)]">{fi.importance.toFixed(1)}%</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-slate-500/15 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-sky-400"
                        style={{ width: `${Math.min(100, fi.importance * 4.5)}%` }}
                      />
                    </div>
                  </div>
                ))
              ) : (
                <div className="text-[11px] text-[var(--text-muted)]">
                  Unavailable — requires a trained ML fold on the Python backend with sufficient bars.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Recent Trades Table */}
      {result && result.trades.length > 0 && (
        <div className="glass-panel rounded-2xl p-5 overflow-x-auto">
          <h3 className="text-sm font-semibold mb-3">Simulated Walk-Forward Setups (Spread Included)</h3>
          <table className="w-full text-[11px] font-mono-num">
            <thead>
              <tr className="text-left text-[var(--text-muted)] border-b border-[var(--border-subtle)]">
                <th className="py-2 pr-3 font-medium">#</th>
                <th className="py-2 pr-3 font-medium">Side</th>
                <th className="py-2 pr-3 font-medium">Entry</th>
                <th className="py-2 pr-3 font-medium">SL</th>
                <th className="py-2 pr-3 font-medium">TP</th>
                <th className="py-2 pr-3 font-medium">Exit</th>
                <th className="py-2 pr-3 font-medium">Conf</th>
                <th className="py-2 pr-3 font-medium">Outcome</th>
                <th className="py-2 text-right font-medium">Result</th>
              </tr>
            </thead>
            <tbody>
              {result.trades.map((t) => (
                <tr key={t.id} className="border-b border-[var(--border-subtle)]/50">
                  <td className="py-2 pr-3 text-[var(--text-muted)]">{t.id}</td>
                  <td className={`py-2 pr-3 font-semibold ${t.side === 'BUY' ? 'text-[var(--bull)]' : 'text-[var(--bear)]'}`}>
                    {t.side}
                  </td>
                  <td className="py-2 pr-3">{fmtPrice(t.entry, d)}</td>
                  <td className="py-2 pr-3 text-[var(--bear)]">{fmtPrice(t.sl, d)}</td>
                  <td className="py-2 pr-3 text-[var(--bull)]">{fmtPrice(t.tp, d)}</td>
                  <td className="py-2 pr-3">{fmtPrice(t.exit, d)}</td>
                  <td className="py-2 pr-3">{t.confidence}%</td>
                  <td className="py-2 pr-3">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                        t.outcome === 'TP'
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : t.outcome === 'SL'
                          ? 'bg-rose-500/15 text-rose-400'
                          : 'bg-slate-500/15 text-[var(--text-secondary)]'
                      }`}
                    >
                      {t.outcome}
                    </span>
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
      )}
    </div>
  );
}
