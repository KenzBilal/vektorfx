import { lazy, Suspense, useMemo, useCallback, useEffect, useRef, useState } from 'react';
import {
  Cable,
  CandlestickChart,
  Compass,
  FlaskConical,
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
import { hasCurrentPlan, deriveMarketStatus } from './plainLanguage';
import { DecisionView } from './components/DecisionView';
import { AnalyzeView } from './components/AnalyzeView';
import { AlertModal } from './components/AlertModal';
import { StatusBadge } from './components/StatusBadge';

const OverviewView = lazy(() =>
  import('./components/OverviewView').then((m) => ({ default: m.OverviewView }))
);
const BacktestView = lazy(() =>
  import('./components/BacktestView').then((m) => ({ default: m.BacktestView }))
);
const BridgeView = lazy(() =>
  import('./components/BridgeView').then((m) => ({ default: m.BridgeView }))
);

type ViewTab = 'DECISION' | 'CHARTS' | 'BACKTEST' | 'BRIDGE';
type ChartSubTab = 'CHART' | 'MARKETS';

const NAV_ITEMS: Array<{
  id: ViewTab;
  label: string;
  shortLabel: string;
  icon: typeof Compass;
  keyHint: string;
}> = [
  { id: 'DECISION', label: 'Decision', shortLabel: 'Decision', icon: Compass, keyHint: '1' },
  { id: 'CHARTS', label: 'Charts', shortLabel: 'Charts', icon: CandlestickChart, keyHint: '2' },
  { id: 'BACKTEST', label: 'Backtest', shortLabel: 'Backtest', icon: FlaskConical, keyHint: '3' },
  { id: 'BRIDGE', label: 'Connections', shortLabel: 'Settings', icon: Cable, keyHint: '4' },
];

const PAIR_LIST: Array<{ symbol: PairSymbol; digits: number }> = [
  { symbol: 'AUDUSD', digits: 5 },
  { symbol: 'EURUSD', digits: 5 },
  { symbol: 'GBPUSD', digits: 5 },
  { symbol: 'NZDUSD', digits: 5 },
  { symbol: 'XAUUSD', digits: 2 },
];

export function App() {
  const [view, setView] = useState<ViewTab>('DECISION');
  const [chartSub, setChartSub] = useState<ChartSubTab>('CHART');
  const [symbol, setSymbol] = useState<PairSymbol>('XAUUSD');
  const [timeframe, setTimeframe] = useState<Timeframe>('H1');
  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    localStorage.getItem('vektorfx-theme') === 'light' ? 'light' : 'dark'
  );

  const [source, setSource] = useState<string>('UNAVAILABLE');
  const [now, setNow] = useState(Date.now);
  const [wsOnline, setWsOnline] = useState(false);
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  const requestId = useRef(0);
  const overviewId = useRef(0);
  const [response, setAnalysis] = useState<AnalysisResponse | null>(null);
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

  useEffect(() => window.scrollTo(0, 0), [view, chartSub]);
  const hasQuote = !!quotes[symbol];
  const activePair = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    activePair.current?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [symbol, hasQuote]);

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
      if (document.querySelector('[aria-modal="true"]')) return;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '1') setView('DECISION');
      else if (e.key === '2') setView('CHARTS');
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
    const timer = window.setTimeout(loadMeta, 0);
    return () => window.clearTimeout(timer);
  }, [loadMeta]);

  // Load analysis + MTF for active pair/timeframe
  const loadAnalyze = useCallback(async (sym: PairSymbol, tf: Timeframe, background = false) => {
    const id = ++requestId.current;
    if (!background) {
      setLoadingAnalyze(true);
      setMtf(null);
      api.getMTF(sym).then(m => {
        if (id === requestId.current) setMtf(m);
      }).catch(() => {});
    }
    try {
      const a = await api.analyze(sym, tf);
      if (id !== requestId.current) return;
      if (a.symbol !== sym || a.timeframe !== tf) throw new Error('Analysis does not match the selection.');
      setNow(Date.now());
      setAnalysis(a);
      setAnalysisError(null);
      setSource(a.source);
    } catch (e) {
      if (id !== requestId.current) return;
      const msg = (e as Error).message || 'Market data unavailable.';
      setAnalysis(null);
      setMtf(null);
      setAnalysisError(msg);
      if (!background) notify(msg);
    } finally {
      if (id === requestId.current) setLoadingAnalyze(false);
    }
  }, [notify]);

  const loadOverview = useCallback(async (tf: Timeframe) => {
    const id = ++overviewId.current;
    setOverview(null);
    setLoadingOverview(true);
    setOverviewError(null);
    try {
      const ov = await api.getOverview(tf);
      if (id !== overviewId.current) return;
      setOverview(ov);
    } catch (e) {
      if (id !== overviewId.current) return;
      const msg = (e as Error).message || 'Market overview unavailable.';
      setOverview(null);
      setOverviewError(msg);
      notify(msg);
    } finally {
      if (id === overviewId.current) setLoadingOverview(false);
    }
  }, [notify]);

  useEffect(() => {
    requestId.current++;
    const timer = window.setTimeout(() => {
      setAnalysis(null);
      setAnalysisError(null);
      loadAnalyze(symbol, timeframe);
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [symbol, timeframe, loadAnalyze]);

  useEffect(() => {
    if (view === 'CHARTS' && chartSub === 'MARKETS') {
      overviewId.current++;
      const timer = window.setTimeout(() => loadOverview(timeframe), 0);
      return () => {
        window.clearTimeout(timer);
      };
    }
    if (view === 'BRIDGE') {
      api.getMT5Status().then(setMt5Status).catch(() => {});
      api.getAlerts().then((r) => setAlerts(r.alerts)).catch(() => {});
    }
  }, [view, chartSub, timeframe, loadOverview]);

  // Background refresh every 20s only while visible
  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.hidden) return;
      if (view === 'DECISION' || (view === 'CHARTS' && chartSub === 'CHART')) {
        void loadAnalyze(symbol, timeframe, true);
      } else if (view === 'BRIDGE') {
        api.getAlerts().then((r) => setAlerts(r.alerts)).catch(() => {});
        api.getMT5Status().then(setMt5Status).catch(() => {});
      }
    }, 20_000);
    return () => window.clearInterval(id);
  }, [view, chartSub, symbol, timeframe, loadAnalyze]);

  // Live stream: authenticated WS message or standalone demo ticker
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
          setNow(Date.now());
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
      notify('No setup to save right now.');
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
    notify(`Saved ${analysis.symbol} ${analysis.prediction.bias}.`);
  };

  const handleUpdateSignal = async (id: number, status: string, pnl_r?: number) => {
    await api.updateSignal(id, status, pnl_r);
    const res = await api.getSignals();
    setSignals(res.signals);
    notify(`Updated to ${status}.`);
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
      if (view === 'CHARTS' && chartSub === 'MARKETS') loadOverview(timeframe);
    }
  };

  const handleChangeRisk = (bal: number, risk: number) => {
    setSettings((prev) => (prev ? { ...prev, account_balance: bal, risk_pct: risk } : prev));
    api.updateSettings({ account_balance: bal, risk_pct: risk }).catch(() => {});
  };

  const selected = useMemo(() => response?.symbol === symbol && response.timeframe === timeframe &&
    response.source === source ? response : null, [response, symbol, timeframe, source]);
  const liveActiveQuote = quotes[symbol]?.source === source ? quotes[symbol] : undefined;
  const fresh = selected?.freshness;
  const period = { M5: 300, M15: 900, H1: 3600, H4: 14400, D1: 86400 }[timeframe];
  const expires = Math.min((liveActiveQuote?.updated_at ?? 0) + 30,
    (fresh?.last_closed_candle_at ?? 0) + period * 2 + 30, (selected?.updated_at ?? 0) + 30) * 1000;
  useEffect(() => {
    if (source !== 'MT5' || !expires) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, expires - Date.now()));
    return () => window.clearTimeout(timer);
  }, [source, expires]);

  const isRealLive = wsOnline && now < expires && !!liveActiveQuote?.mid &&
    !liveActiveQuote.is_stale && !liveActiveQuote.market_closed &&
    fresh?.source === 'MT5' && fresh.is_live && !fresh.error && !fresh.is_delayed && !fresh.is_synthetic &&
    fresh.last_closed_candle_at === selected?.bars.at(-1)?.time &&
    fresh.last_closed_candle_at === fresh.last_candle_at &&
    fresh.broker_symbol === liveActiveQuote.broker_symbol;

  const marketStatus = deriveMarketStatus({
    source,
    isSynthetic: selected?.is_synthetic,
    isLive: isRealLive,
    isStale: Boolean(fresh?.is_stale || liveActiveQuote?.is_stale),
    marketClosed: Boolean(fresh?.market_closed || liveActiveQuote?.market_closed),
    hasError: Boolean((analysisError && !selected) || (source === 'MT5' && !wsOnline)),
  });
  const showPlan = hasCurrentPlan(selected, marketStatus, liveActiveQuote?.mid);
  const withoutPlan = useMemo(() => response ? { ...response, trade_plan: null } : null, [response]);
  const analysis = selected?.trade_plan && !showPlan ? withoutPlan : selected;

  return (
    <div className="min-h-screen w-full overflow-x-hidden flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <div className="max-w-[1440px] mx-auto px-3 sm:px-5 h-12 lg:h-[50px] flex items-center justify-between gap-3">
          <div className="flex items-center gap-6 min-w-0">
            <button
              type="button"
              onClick={() => setView('DECISION')}
              className="flex items-center gap-2 shrink-0 cursor-pointer"
              aria-label="VektorFX Decision"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
                <rect x="2" y="2" width="20" height="20" rx="4" fill="var(--bg-elevated)" stroke="var(--border-strong)" strokeWidth="1.5" />
                <path d="M6 15l3.5-5 3 4 3-5.5L18 14" fill="none" stroke="var(--text-primary)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span className="text-[13.5px] font-semibold tracking-tight text-[var(--text-primary)]">
                VektorFX
              </span>
            </button>

            <nav aria-label="Primary navigation" className="hidden lg:flex items-center gap-1 h-[50px]">
              {NAV_ITEMS.map(({ id, label, keyHint }) => {
                const active = view === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setView(id)}
                    aria-current={active ? 'page' : undefined}
                    title={`${label} (key ${keyHint})`}
                    className={`relative h-full px-3 flex items-center text-[12.5px] font-medium transition cursor-pointer ${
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
            {view !== 'DECISION' && (
              <button
                type="button"
                onClick={() => setView('BRIDGE')}
                aria-label={`Market status: ${marketStatus.label}`}
                title="Open Connections"
                className="cursor-pointer rounded-[4px]"
              >
                <span className="hidden sm:inline-flex">
                  <StatusBadge
                    label={marketStatus.label}
                    tone={marketStatus.tone}
                    dot
                    pulse={marketStatus.kind === 'live'}
                  />
                </span>
                <span className="inline-flex sm:hidden">
                  <StatusBadge
                    label={marketStatus.shortLabel}
                    tone={marketStatus.tone}
                    dot
                    pulse={marketStatus.kind === 'live'}
                  />
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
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

        {/* Clean 5-Instrument Selector Strip */}
        <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
          <div className="max-w-[1440px] mx-auto px-2.5 sm:px-5 flex items-center gap-1 overflow-x-auto no-scrollbar h-11 lg:h-10">
            {PAIR_LIST.map(({ symbol: sym, digits }) => {
              const q = quotes[sym]?.source === source ? quotes[sym] : undefined;
              const active = sym === symbol;
              const up = (q?.change_pct ?? 0) >= 0;
              return (
                <button
                  key={sym}
                  ref={active ? activePair : null}
                  type="button"
                  onClick={() => {
                    setSymbol(sym);
                    if (view === 'CHARTS' && chartSub === 'MARKETS') setChartSub('CHART');
                  }}
                  aria-pressed={active}
                  className={`flex items-center gap-2 px-3 min-h-[34px] rounded-[5px] border whitespace-nowrap transition cursor-pointer shrink-0 ${
                    active
                      ? 'bg-[var(--bg-surface)] border-[var(--border-strong)] text-[var(--text-primary)]'
                      : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span className="text-[12px] font-semibold tracking-tight">{sym}</span>
                  <span className="font-mono-num text-[11.5px]">
                    {q ? fmtPrice(q.mid, q.digits ?? digits) : '—'}
                  </span>
                  {q && (
                    <span
                      className={`hidden sm:inline font-mono-num text-[10.5px] ${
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
            <a
              href="#mt5"
              className="ml-auto inline-flex items-center text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] shrink-0 pl-4 transition"
            >
              MT5 Reader →
            </a>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-3 sm:px-5 py-4 pb-20 lg:pb-6 min-w-0">
        {view === 'DECISION' && (
          <DecisionView
            symbol={symbol}
            timeframe={timeframe}
            analysis={analysis}
            analysisError={analysisError}
            status={marketStatus}
            fallbackDigits={liveActiveQuote?.digits}
            mtf={selected ? mtf : null}
            signals={signals}
            loading={loadingAnalyze}
            theme={theme}
            livePrice={liveActiveQuote?.mid}
            spreadPips={liveActiveQuote?.spread_pips ?? undefined}
            balance={settings?.account_balance ?? 10000}
            riskPct={settings?.risk_pct ?? 1.0}
            onChangeRisk={handleChangeRisk}
            onSelectTimeframe={setTimeframe}
            onRefresh={() => loadAnalyze(symbol, timeframe)}
            onOpenCharts={() => {
              setChartSub('CHART');
              setView('CHARTS');
            }}
            onOpenConnections={() => setView('BRIDGE')}
            onSaveSignal={handleSaveSignal}
            onUpdateSignalStatus={handleUpdateSignal}
            onDeleteSignal={handleDeleteSignal}
            onOpenAlert={() => setShowAlertModal(true)}
            onNotify={notify}
          />
        )}

        {view === 'CHARTS' && (
          <div className="space-y-3">
            <div className="flex items-center gap-1 border-b border-[var(--border-subtle)]">
              {(
                [
                  { id: 'CHART', label: `${symbol} chart` },
                  { id: 'MARKETS', label: 'All 5 markets' },
                ] as const
              ).map((tab) => {
                const active = chartSub === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setChartSub(tab.id)}
                    className={`relative px-3 min-h-[38px] text-[12.5px] font-medium transition cursor-pointer ${
                      active ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {tab.label}
                    {active && <span className="absolute bottom-0 left-3 right-3 h-[2px] bg-[var(--text-primary)]" />}
                  </button>
                );
              })}
            </div>

            {chartSub === 'CHART' ? (
              <AnalyzeView
                symbol={symbol}
                analysis={analysis}
                analysisError={analysisError}
                mtf={selected ? mtf : null}
                signals={signals}
                timeframe={timeframe}
                loading={loadingAnalyze}
                theme={theme}
                livePrice={liveActiveQuote?.mid}
                spreadPips={liveActiveQuote?.spread_pips ?? undefined}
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
            ) : (
              <Suspense fallback={<div className="panel h-64 animate-pulse" aria-busy="true" />}>
                <OverviewView
                  overview={overview}
                  error={overviewError}
                  liveQuotes={quotes}
                  timeframe={timeframe}
                  loading={loadingOverview}
                  onSelectTimeframe={setTimeframe}
                  onSelectSymbol={(s) => {
                    setSymbol(s);
                    setChartSub('CHART');
                  }}
                  onRefresh={() => loadOverview(timeframe)}
                />
              </Suspense>
            )}
          </div>
        )}

        <Suspense fallback={<div className="panel h-64 animate-pulse" aria-busy="true" />}>
          {view === 'BACKTEST' && (
            <BacktestView
              key={symbol + timeframe}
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

      {/* Mobile Bottom Tab Bar (< lg) */}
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
                className={`flex flex-col items-center justify-center gap-1 min-h-[56px] text-[10.5px] font-medium transition cursor-pointer ${
                  active ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
                }`}
              >
                <Icon className="w-[18px] h-[18px]" strokeWidth={active ? 2.1 : 1.7} aria-hidden="true" />
                <span>{shortLabel}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Price Alert Sheet */}
      {showAlertModal && analysis && (
        <AlertModal
          symbol={analysis.symbol}
          currentPrice={liveActiveQuote?.mid ?? analysis.price}
          digits={analysis.digits}
          onClose={() => setShowAlertModal(false)}
          onSubmit={handleCreateAlert}
        />
      )}

      {/* Subtle Toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-18 lg:bottom-4 right-3 sm:right-5 z-50 max-w-[calc(100%-24px)] bg-[var(--bg-elevated)] border border-[var(--border-strong)] rounded-md px-3.5 py-2 text-[12px] text-[var(--text-primary)] animate-fade-in"
          style={{ boxShadow: 'var(--shadow-overlay)' }}
        >
          {toast}
        </div>
      )}
    </div>
  );
}

export default App;
