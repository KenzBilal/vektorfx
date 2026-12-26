import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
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
import { StatusBadge, type BadgeTone } from './components/StatusBadge';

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

const NAV_ITEMS: Array<{ id: ViewTab; label: string; shortLabel: string; icon: typeof CandlestickChart; keyHint: string }> = [
  { id: 'ANALYZE', label: 'Workspace', shortLabel: 'Chart', icon: CandlestickChart, keyHint: '1' },
  { id: 'OVERVIEW', label: 'Markets', shortLabel: 'Markets', icon: LayoutGrid, keyHint: '2' },
  { id: 'BACKTEST', label: 'Backtest', shortLabel: 'Backtest', icon: FlaskConical, keyHint: '3' },
  { id: 'BRIDGE', label: 'Connections', shortLabel: 'Connect', icon: Cable, keyHint: '4' },
];

const PAIR_LIST: Array<{ symbol: PairSymbol; digits: number }> = [
  { symbol: 'AUDUSD', digits: 5 },
  { symbol: 'EURUSD', digits: 5 },
  { symbol: 'GBPUSD', digits: 5 },
  { symbol: 'NZDUSD', digits: 5 },
  { symbol: 'XAUUSD', digits: 2 },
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
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [mtf, setMtf] = useState<MTFResponse | null>(null);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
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
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'light' ? '#f2f3f5' : '#0c0d0f');
    localStorage.setItem('vektorfx-theme', theme);
  }, [theme]);

  // Keyboard navigation: 1-4 switch views, [ / ] cycle pairs
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '1') setView('ANALYZE');
      else if (e.key === '2') setView('OVERVIEW');
      else if (e.key === '3') setView('BACKTEST');
      else if (e.key === '4') setView('BRIDGE');
      else if (e.key === '[' || e.key === ']') {
        setSymbol((cur) => {
          const idx = PAIR_LIST.findIndex((p) => p.symbol === cur);
          const next = (idx + (e.key === ']' ? 1 : -1) + PAIR_LIST.length) % PAIR_LIST.length;
          return PAIR_LIST[next].symbol;
        });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Load initial settings, signals, alerts, MT5 status (preserving Haiwa's allSettled)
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
    setAnalysisError(null);
    try {
      const [a, m] = await Promise.all([api.analyze(sym, tf), api.getMTF(sym)]);
      setAnalysis(a);
      setMtf(m);
      setSource(a.source);
    } catch (e) {
      const msg = (e as Error).message || 'Market data unavailable.';
      setAnalysis(null);
      setMtf(null);
      setAnalysisError(msg);
      notify(msg);
    } finally {
      setLoadingAnalyze(false);
    }
  }, [notify]);

  const loadOverview = useCallback(async (tf: Timeframe) => {
    setLoadingOverview(true);
    setOverviewError(null);
    try {
      const ov = await api.getOverview(tf);
      setOverview(ov);
      setSource(ov.source);
    } catch (e) {
      const msg = (e as Error).message || 'Overview unavailable.';
      setOverview(null);
      setOverviewError(msg);
      notify(msg);
    } finally {
      setLoadingOverview(false);
    }
  }, [notify]);

  useEffect(() => {
    loadAnalyze(symbol, timeframe);
  }, [symbol, timeframe, loadAnalyze]);

  useEffect(() => {
    if (view === 'OVERVIEW') loadOverview(timeframe);
    if (view === 'BRIDGE') {
      api.getMT5Status().then(setMt5Status).catch(() => {});
      api.getAlerts().then((r) => setAlerts(r.alerts)).catch(() => {});
    }
  }, [view, timeframe, loadOverview]);

  // Background refresh every 20s only while visible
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

  // Live stream: authenticated WS header-in-message or standalone DEMO ticker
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
      }, 1500);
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
      notify('No trade setup to save on a neutral signal.');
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
    notify(`Saved ${analysis.symbol} ${analysis.prediction.bias} to journal.`);
  };

  const handleUpdateSignal = async (id: number, status: string, pnl_r?: number) => {
    await api.updateSignal(id, status, pnl_r);
    const res = await api.getSignals();
    setSignals(res.signals);
    notify(`Signal marked ${status}.`);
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
    notify(`Alert created for ${payload.symbol}.`);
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
  const isRealLive =
    wsOnline &&
    Boolean(liveActiveQuote?.updated_at) &&
    !liveActiveQuote?.is_stale &&
    !liveActiveQuote?.market_closed &&
    analysis?.symbol === symbol &&
    analysis.timeframe === timeframe &&
    Boolean(analysis.freshness?.is_live);

  const sourceBadge: { label: string; shortLabel: string; tone: BadgeTone; pulse: boolean } =
    source === 'MT5'
      ? isRealLive
        ? { label: 'MT5 live', shortLabel: 'MT5 live', tone: 'bull', pulse: true }
        : { label: 'MT5 stale', shortLabel: 'MT5 stale', tone: 'bear', pulse: false }
      : source === 'CSV'
      ? { label: 'CSV dataset', shortLabel: 'CSV', tone: 'neutral', pulse: false }
      : source === 'MARKET'
      ? { label: 'Delayed feed', shortLabel: 'Delayed', tone: 'neutral', pulse: false }
      : source === 'DEMO'
      ? { label: 'Synthetic demo', shortLabel: 'Demo', tone: 'warn', pulse: false }
      : { label: 'Offline', shortLabel: 'Offline', tone: 'bear', pulse: false };

  return (
    <div className="min-h-screen w-full overflow-x-hidden flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Top Command Bar */}
      <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <div className="max-w-[1600px] mx-auto px-3 sm:px-4 h-12 lg:h-11 flex items-center justify-between gap-3">
          <div className="flex items-center gap-5 min-w-0">
            {/* Minimal brand mark — zero glow/gradient */}
            <button
              type="button"
              onClick={() => setView('ANALYZE')}
              className="flex items-center gap-2 shrink-0 cursor-pointer"
              aria-label="VektorFX Workspace"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
                <rect x="2" y="2" width="20" height="20" rx="4" fill="var(--bg-elevated)" stroke="var(--border-strong)" strokeWidth="1.5" />
                <path d="M6 15l3.5-5 3 4 3-5.5L18 14" fill="none" stroke="var(--text-primary)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span className="text-[13px] font-semibold tracking-tight text-[var(--text-primary)]">
                VektorFX
              </span>
            </button>

            {/* Desktop primary nav */}
            <nav aria-label="Primary navigation" className="hidden lg:flex items-center gap-0.5 h-11">
              {NAV_ITEMS.map(({ id, label, keyHint }) => {
                const active = view === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setView(id)}
                    aria-current={active ? 'page' : undefined}
                    title={`${label} (key ${keyHint})`}
                    className={`relative h-full px-3 flex items-center text-[12px] font-medium transition cursor-pointer ${
                      active
                        ? 'text-[var(--text-primary)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {label}
                    {active && (
                      <span className="absolute bottom-0 left-3 right-3 h-[2px] bg-[var(--text-primary)]" />
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setView('BRIDGE')}
              aria-label={`Data source: ${sourceBadge.label}`}
              title="Open Connections"
              className="cursor-pointer rounded-[4px]"
            >
              <span className="hidden sm:inline-flex">
                <StatusBadge
                  label={sourceBadge.label}
                  tone={sourceBadge.tone}
                  dot
                  pulse={sourceBadge.pulse}
                />
              </span>
              <span className="inline-flex sm:hidden">
                <StatusBadge
                  label={sourceBadge.shortLabel}
                  tone={sourceBadge.tone}
                  dot
                  pulse={sourceBadge.pulse}
                />
              </span>
            </button>

            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
              title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
              className="btn-ghost w-8 h-8 p-0"
            >
              {theme === 'dark' ? (
                <Sun className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <Moon className="w-3.5 h-3.5" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {/* Compact Market Selector Strip */}
        <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
          <div className="max-w-[1600px] mx-auto px-2.5 sm:px-4 flex items-center gap-1 overflow-x-auto no-scrollbar h-10 lg:h-9">
            {PAIR_LIST.map(({ symbol: sym, digits }) => {
              const q = quotes[sym];
              const active = sym === symbol;
              const up = (q?.change_pct ?? 0) >= 0;
              return (
                <button
                  key={sym}
                  type="button"
                  onClick={() => {
                    setSymbol(sym);
                    if (view === 'OVERVIEW') setView('ANALYZE');
                  }}
                  aria-pressed={active}
                  className={`flex items-center gap-2 px-2.5 min-h-[30px] rounded-[4px] border whitespace-nowrap transition cursor-pointer shrink-0 ${
                    active
                      ? 'bg-[var(--bg-surface)] border-[var(--border-strong)] text-[var(--text-primary)]'
                      : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span className="text-[11px] font-semibold tracking-tight">{sym}</span>
                  <span className="font-mono-num text-[11px]">
                    {q ? fmtPrice(q.mid, digits) : '—'}
                  </span>
                  {q && (
                    <span
                      className={`font-mono-num text-[10px] ${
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
            <span className="ml-auto hidden xl:inline text-[11px] text-[var(--text-muted)] shrink-0 pl-3">
              Read-only · Simulation only
            </span>
          </div>
        </div>
      </header>

      {/* Main Content Area (bottom padding clears mobile tab bar) */}
      <main className="flex-1 max-w-[1600px] w-full mx-auto px-2.5 sm:px-4 py-3 pb-20 lg:pb-4 min-w-0">
        {view === 'ANALYZE' && (
          <AnalyzeView
            symbol={symbol}
            analysis={analysis}
            analysisError={analysisError}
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
            onOpenConnections={() => setView('BRIDGE')}
            onNotify={notify}
          />
        )}

        <Suspense fallback={<div className="panel h-64 animate-pulse" aria-busy="true" />}>
          {view === 'OVERVIEW' && (
            <OverviewView
              overview={overview}
              error={overviewError}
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

      {/* Mobile Bottom Navigation Bar (< lg) */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-30 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] pb-safe"
      >
        <div className="grid grid-cols-4">
          {NAV_ITEMS.map(({ id, shortLabel, label, icon: Icon }) => {
            const active = view === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setView(id)}
                aria-label={label}
                aria-current={active ? 'page' : undefined}
                className={`flex flex-col items-center justify-center gap-1 min-h-[52px] text-[10px] font-medium transition cursor-pointer ${
                  active ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
                }`}
              >
                <Icon className="w-4 h-4" strokeWidth={active ? 2.1 : 1.7} aria-hidden="true" />
                <span>{shortLabel}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Price Alert Dialog / Bottom Sheet */}
      {showAlertModal && analysis && (
        <AlertModal
          symbol={analysis.symbol}
          currentPrice={liveActiveQuote?.mid ?? analysis.price}
          digits={analysis.digits}
          onClose={() => setShowAlertModal(false)}
          onSubmit={handleCreateAlert}
        />
      )}

      {/* Subtle Toast Notification */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-16 lg:bottom-4 right-3 sm:right-4 z-50 max-w-[calc(100%-24px)] bg-[var(--bg-elevated)] border border-[var(--border-strong)] rounded-md px-3 py-2 text-[12px] text-[var(--text-primary)] animate-fade-in"
          style={{ boxShadow: 'var(--shadow-overlay)' }}
        >
          {toast}
        </div>
      )}
    </div>
  );
}

export default App;
