import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Cable,
  CandlestickChart,
  FlaskConical,
  LayoutGrid,
  Moon,
  Sun,
} from 'lucide-react';
import type {
  AlertRecord,
  AnalysisResponse,
  AppSettings,
  MT5Status,
  MTFResponse,
  OverviewResponse,
  PairSymbol,
  Quote,
  SignalRecord,
  Timeframe,
} from './types';
import { api, fmtPrice, getReadToken, getWsUrl, hasLiveBackend } from './api';
import { localEngine } from './localEngine';
import { AnalyzeView } from './components/AnalyzeView';
import { AlertModal } from './components/AlertModal';

const OverviewView = lazy(() =>
  import('./components/OverviewView').then((m) => ({ default: m.OverviewView }))
);
const BacktestView = lazy(() =>
  import('./components/BacktestView').then((m) => ({ default: m.BacktestView }))
);
const BridgeView = lazy(() =>
  import('./components/BridgeView').then((m) => ({ default: m.BridgeView }))
);

type ViewTab = 'ANALYZE' | 'OVERVIEW' | 'BACKTEST' | 'BRIDGE';

const PAIR_LIST: Array<{ symbol: PairSymbol; digits: number; accent: string }> = [
  { symbol: 'AUDUSD', digits: 5, accent: '#38BDF8' },
  { symbol: 'EURUSD', digits: 5, accent: '#6366F1' },
  { symbol: 'GBPUSD', digits: 5, accent: '#10B981' },
  { symbol: 'NZDUSD', digits: 5, accent: '#A78BFA' },
  { symbol: 'XAUUSD', digits: 2, accent: '#F59E0B' },
];

export function App() {
  const [view, setView] = useState<ViewTab>('ANALYZE');
  const [symbol, setSymbol] = useState<PairSymbol>('XAUUSD');
  const [timeframe, setTimeframe] = useState<Timeframe>('H1');
  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    localStorage.getItem('vektorfx-theme') === 'light' ? 'light' : 'dark'
  );

  const [source, setSource] = useState<string>('UNAVAILABLE');
  const [wsOnline, setWsOnline] = useState(false);
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  const [analysis, setAnalysis] = useState<AnalysisResponse | null>(null);
  const [mtf, setMtf] = useState<MTFResponse | null>(null);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [signals, setSignals] = useState<SignalRecord[]>([]);
  const [alerts, setAlerts] = useState<AlertRecord[]>([]);
  const [mt5Status, setMt5Status] = useState<MT5Status | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);

  const [loadingAnalyze, setLoadingAnalyze] = useState(false);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [showAlertModal, setShowAlertModal] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  // Theme sync
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'light') {
      root.classList.add('light');
      root.classList.remove('dark');
    } else {
      root.classList.add('dark');
      root.classList.remove('light');
    }
    localStorage.setItem('vektorfx-theme', theme);
  }, [theme]);

  // Load initial settings, signals, alerts, MT5 status
  const loadMeta = useCallback(async () => {
    try {
      const [s, sigs, al, st] = await Promise.allSettled([
        api.getSettings(),
        api.getSignals(),
        api.getAlerts(),
        api.getMT5Status(),
      ]);
      if (s.status === 'fulfilled') setSettings(s.value);
      if (sigs.status === 'fulfilled') setSignals(sigs.value.signals);
      if (al.status === 'fulfilled') setAlerts(al.value.alerts);
      if (st.status === 'fulfilled') setMt5Status(st.value);
    } catch {
      // backend still warming up
    }
  }, []);

  useEffect(() => {
    loadMeta();
  }, [loadMeta]);

  // Load analysis + MTF for active pair/timeframe
  const loadAnalyze = useCallback(async (sym: PairSymbol, tf: Timeframe) => {
    setLoadingAnalyze(true);
    try {
      const [a, m] = await Promise.all([api.analyze(sym, tf), api.getMTF(sym)]);
      setAnalysis(a);
      setMtf(m);
      setSource(a.source);
    } catch (e) {
      setAnalysis(null);
      setMtf(null);
      notify((e as Error).message);
    } finally {
      setLoadingAnalyze(false);
    }
  }, [notify]);

  const loadOverview = useCallback(async (tf: Timeframe) => {
    setLoadingOverview(true);
    try {
      const ov = await api.getOverview(tf);
      setOverview(ov);
      setSource(ov.source);
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setLoadingOverview(false);
    }
  }, [notify]);

  useEffect(() => {
    loadAnalyze(symbol, timeframe);
  }, [symbol, timeframe, loadAnalyze]);

  useEffect(() => {
    if (view === 'OVERVIEW') {
      loadOverview(timeframe);
    }
    if (view === 'BRIDGE') {
      api.getMT5Status().then(setMt5Status).catch(() => {});
      api.getAlerts().then((r) => setAlerts(r.alerts)).catch(() => {});
    }
  }, [view, timeframe, loadOverview]);

  // Periodic background refresh of AI predictions every 20s while visible
  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.hidden) return;
      if (view === 'ANALYZE') {
        api.analyze(symbol, timeframe).then(setAnalysis).catch(() => {});
      } else if (view === 'BRIDGE') {
        api.getAlerts().then((r) => setAlerts(r.alerts)).catch(() => {});
        api.getMT5Status().then(setMt5Status).catch(() => {});
      }
    }, 20_000);
    return () => window.clearInterval(id);
  }, [view, symbol, timeframe]);

  // Live stream: WebSocket when FastAPI backend is connected, or smooth client-side tick loop on Vercel
  useEffect(() => {
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let localTimer: number | null = null;
    let disposed = false;

    const startLocalTicker = () => {
      if (disposed) return;
      setWsOnline(true);
      const first = localEngine.tick();
      setQuotes((prev) => {
        const next = { ...prev };
        for (const q of first.quotes) next[q.symbol] = q;
        return next;
      });
      localTimer = window.setInterval(() => {
        if (disposed) return;
        const { quotes: qList, alertsTriggered } = localEngine.tick();
        setQuotes((prev) => {
          const next = { ...prev };
          for (const q of qList) next[q.symbol] = q;
          return next;
        });
        if (alertsTriggered.length > 0) {
          for (const al of alertsTriggered) notify(al.message);
          setAlerts(localEngine.getAlerts());
        }
      }, 1200);
    };

    const connect = async () => {
      const live = await hasLiveBackend();
      if (disposed) return;
      if (!live) {
        startLocalTicker();
        return;
      }
      const wsUrl = getWsUrl();
      if (!wsUrl) return;
      ws = new WebSocket(wsUrl);
      ws.onopen = () => {
        const token = getReadToken();
        if (token) ws?.send(`Bearer ${token}`);
      };
      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          setWsOnline(true);
          if (msg.source) setSource(msg.source);
          if (Array.isArray(msg.quotes)) {
            setQuotes((prev) => {
              const next = { ...prev };
              for (const q of msg.quotes as Quote[]) next[q.symbol] = q;
              return next;
            });
          }
        } catch {
          // ignore malformed packet
        }
      };
      ws.onclose = () => {
        setWsOnline(false);
        if (!disposed) reconnectTimer = window.setTimeout(connect, 2500);
      };
      ws.onerror = () => ws?.close();
    };

    connect();
    return () => {
      disposed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (localTimer) window.clearInterval(localTimer);
      ws?.close();
    };
  }, [notify]);

  const handleSaveSignal = async () => {
    if (!analysis || !analysis.trade_plan) {
      notify('Cannot save a NEUTRAL signal with no trade setup.');
      return;
    }
    const tp = analysis.trade_plan;
    await api.saveSignal({
      symbol: analysis.symbol,
      timeframe: analysis.timeframe,
      bias: analysis.prediction.bias,
      confidence: analysis.prediction.confidence,
      entry: tp.entry,
      sl: tp.sl,
      tp1: tp.tp1,
      tp2: tp.tp2,
      tp3: tp.tp3,
      rr: tp.rr_tp2,
      thesis: analysis.prediction.thesis,
      source: analysis.source,
    });
    const res = await api.getSignals();
    setSignals(res.signals);
    notify(`Saved ${analysis.symbol} ${analysis.prediction.bias} signal to journal`);
  };

  const handleUpdateSignal = async (id: number, status: string, pnl_r?: number) => {
    await api.updateSignal(id, status, pnl_r);
    const res = await api.getSignals();
    setSignals(res.signals);
    notify(`Signal marked ${status}`);
  };

  const handleDeleteSignal = async (id: number) => {
    await api.deleteSignal(id);
    const res = await api.getSignals();
    setSignals(res.signals);
  };

  const handleCreateAlert = async (payload: {
    symbol: PairSymbol;
    condition: 'PRICE_ABOVE' | 'PRICE_BELOW';
    target_value: number;
    message: string;
  }) => {
    await api.createAlert(payload);
    const res = await api.getAlerts();
    setAlerts(res.alerts);
    notify(`Alert active for ${payload.symbol}`);
  };

  const handleDeleteAlert = async (id: number) => {
    await api.deleteAlert(id);
    const res = await api.getAlerts();
    setAlerts(res.alerts);
  };

  const handleUpdateSettings = async (patch: Partial<AppSettings>) => {
    const s = await api.updateSettings(patch);
    setSettings(s);
    setSource(s.active_source);
    if (patch.data_mode) {
      loadAnalyze(symbol, timeframe);
      if (view === 'OVERVIEW') loadOverview(timeframe);
    }
  };

  const handleChangeRisk = (bal: number, risk: number) => {
    setSettings((prev) => (prev ? { ...prev, account_balance: bal, risk_pct: risk } : prev));
    api.updateSettings({ account_balance: bal, risk_pct: risk }).catch(() => {});
  };

  const liveActiveQuote = quotes[symbol]?.source === source ? quotes[symbol] : undefined;
  const live = wsOnline && liveActiveQuote?.updated_at && !liveActiveQuote.is_stale && !liveActiveQuote.market_closed
    && analysis?.symbol === symbol && analysis.timeframe === timeframe && analysis.freshness?.is_live;
  const sourceBadge =
    source === 'MT5'
      ? {
          label: live ? 'MT5 LIVE' : 'MT5 STALE',
          cls: live
            ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/35'
            : 'bg-rose-500/15 text-rose-400 border-rose-500/35',
          dot: live ? 'bg-emerald-400' : 'bg-rose-400',
        }
      : source === 'CSV'
      ? { label: 'CSV DATA', cls: 'bg-violet-500/15 text-violet-300 border-violet-500/35', dot: 'bg-violet-400' }
      : source === 'MARKET'
      ? { label: 'DELAYED FEED', cls: 'bg-sky-500/15 text-sky-400 border-sky-500/35', dot: 'bg-sky-400' }
      : source === 'UNAVAILABLE'
      ? { label: 'NO DATA', cls: 'bg-rose-500/15 text-rose-400 border-rose-500/35', dot: 'bg-rose-400' }
      : { label: 'SYNTHETIC DEMO', cls: 'bg-amber-500/12 text-amber-400 border-amber-500/30', dot: 'bg-amber-400' };

  return (
    <div className="min-h-screen w-full overflow-x-hidden flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Sticky Minimal Command Bar */}
      <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/88 backdrop-blur-xl">
        <div className="max-w-[1600px] mx-auto px-2.5 sm:px-4 h-[58px] sm:h-[60px] flex items-center justify-between gap-2 min-w-0">
          {/* Brand */}
          <div className="flex items-center gap-2 shrink-0">
            <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-gradient-to-br from-indigo-500 to-sky-400 flex items-center justify-center shadow-[0_0_16px_rgba(99,102,241,0.45)]">
              <Activity className="w-4 h-4 text-white" strokeWidth={2.5} aria-hidden="true" />
            </div>
            <div className="leading-tight hidden sm:block">
              <div className="text-sm font-bold tracking-tight flex items-center gap-1.5">
                VektorFX
                <span className="text-[9px] font-semibold uppercase tracking-widest px-1.5 py-0.5 rounded bg-[var(--ai-soft)] text-indigo-300">
                  MT5
                </span>
              </div>
              <div className="text-[10px] text-[var(--text-muted)]">Chart Analyzer · Read-Only</div>
            </div>
          </div>

          {/* Segmented Primary Navigation */}
          <nav aria-label="Primary navigation" className="flex items-center gap-0.5 sm:gap-1 p-1 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] min-w-0">
            {(
              [
                { id: 'ANALYZE', label: 'Analyze', icon: CandlestickChart },
                { id: 'OVERVIEW', label: 'Overview', icon: LayoutGrid },
                { id: 'BACKTEST', label: 'Backtest', icon: FlaskConical },
                { id: 'BRIDGE', label: 'MT5 Bridge', icon: Cable },
              ] as const
            ).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                onClick={() => setView(id)}
                aria-label={label}
                aria-current={view === id ? 'page' : undefined}
                className={`flex items-center gap-1.5 px-2 sm:px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                  view === id
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">{label}</span>
              </button>
            ))}
          </nav>

          {/* Right Utilities */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              onClick={() => setView('BRIDGE')}
              title="Click to configure data source"
              aria-label={`Data source: ${sourceBadge.label}`}
              className={`inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1 rounded-full text-[9px] sm:text-[10px] font-bold tracking-wide border cursor-pointer max-w-[116px] sm:max-w-none truncate ${sourceBadge.cls}`}
            >
              <span className={`w-1.5 h-1.5 shrink-0 rounded-full ${wsOnline ? 'animate-pulse-dot' : ''} ${sourceBadge.dot}`} />
              <span className="truncate">{sourceBadge.label}</span>
            </button>

            <button
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
              className="p-1.5 sm:p-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="w-3.5 h-3.5" aria-hidden="true" /> : <Moon className="w-3.5 h-3.5" aria-hidden="true" />}
            </button>
          </div>
        </div>

        {/* Clean 5-Pair Live Strip (Strictly the 5 requested instruments) */}
        <div className="border-t border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/55">
          <div className="max-w-[1600px] mx-auto px-4 py-1.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            {PAIR_LIST.map(({ symbol: sym, digits, accent }) => {
              const q = quotes[sym];
              const active = sym === symbol && view === 'ANALYZE';
              const up = (q?.change_pct ?? 0) >= 0;
              return (
                <button
                  key={sym}
                  onClick={() => {
                    setSymbol(sym);
                    setView('ANALYZE');
                  }}
                  className={`flex items-center gap-2 px-2.5 py-1 rounded-xl border whitespace-nowrap transition cursor-pointer shrink-0 ${
                    active
                      ? 'bg-[var(--bg-elevated)] border-indigo-500/45 shadow-sm'
                      : 'border-transparent hover:bg-[var(--bg-elevated)]/60'
                  }`}
                >
                  <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: accent }} />
                  <span className={`text-[11px] font-bold ${active ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}`}>
                    {sym}
                  </span>
                  <span className="font-mono-num text-[11px] text-[var(--text-primary)]">
                    {q ? fmtPrice(q.mid, digits) : '—'}
                  </span>
                  {q && (
                    <span
                      className={`font-mono-num text-[10px] font-semibold ${
                        up ? 'text-[var(--bull)]' : 'text-[var(--bear)]'
                      }`}
                    >
                      {up ? '+' : ''}
                      {q.change_pct.toFixed(2)}%
                    </span>
                  )}
                </button>
              );
            })}
            <span className="ml-auto hidden xl:inline text-[10px] text-[var(--text-muted)] shrink-0 pl-2">
              Signals Only · Read-Only
            </span>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-[1600px] w-full mx-auto px-2.5 sm:px-4 py-3.5 min-w-0">
        {view === 'ANALYZE' && (
          <AnalyzeView
            analysis={analysis?.symbol === symbol && analysis.timeframe === timeframe && analysis.source === source ? analysis : null}
            mtf={mtf}
            signals={signals}
            timeframe={timeframe}
            loading={loadingAnalyze}
            theme={theme}
            livePrice={analysis && analysis.symbol === symbol ? liveActiveQuote?.mid ?? null : null}
            spreadPips={analysis && analysis.symbol === symbol ? liveActiveQuote?.spread_pips ?? undefined : undefined}
            balance={settings?.account_balance ?? 10000}
            riskPct={settings?.risk_pct ?? 1.0}
            onChangeRisk={handleChangeRisk}
            onSelectTimeframe={setTimeframe}
            onRefresh={() => loadAnalyze(symbol, timeframe)}
            onSaveSignal={handleSaveSignal}
            onUpdateSignalStatus={handleUpdateSignal}
            onDeleteSignal={handleDeleteSignal}
            onOpenAlert={() => setShowAlertModal(true)}
            onNotify={notify}
            onSelectSymbol={setSymbol}
          />
        )}

        <Suspense fallback={<div className="glass-panel rounded-2xl h-64 animate-pulse" />}>
          {view === 'OVERVIEW' && (
            <OverviewView
              overview={overview?.source === source ? overview : null}
              liveQuotes={quotes}
              timeframe={timeframe}
              loading={loadingOverview}
              onSelectTimeframe={setTimeframe}
              onSelectSymbol={(s) => {
                setSymbol(s);
                setView('ANALYZE');
              }}
              onRefresh={() => loadOverview(timeframe)}
            />
          )}

          {view === 'BACKTEST' && (
            <BacktestView
              defaultSymbol={symbol}
              defaultTimeframe={timeframe}
              theme={theme}
              onNotify={notify}
            />
          )}

          {view === 'BRIDGE' && (
            <BridgeView
              status={mt5Status}
              settings={settings}
              alerts={alerts}
              onRefreshStatus={() => api.getMT5Status().then(setMt5Status).catch(() => {})}
              onUpdateSettings={handleUpdateSettings}
              onDeleteAlert={handleDeleteAlert}
              onNotify={notify}
            />
          )}
        </Suspense>
      </main>

      {/* Price Alert Modal */}
      {showAlertModal && analysis && (
        <AlertModal
          symbol={analysis.symbol}
          currentPrice={liveActiveQuote?.mid ?? analysis.price}
          digits={analysis.digits}
          onClose={() => setShowAlertModal(false)}
          onSubmit={handleCreateAlert}
        />
      )}

      {/* Clean Toast Notification */}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 glass-panel rounded-xl px-4 py-2.5 text-xs font-medium border-indigo-500/35 shadow-xl animate-fade-up">
          {toast}
        </div>
      )}
    </div>
  );
}

export default App;
