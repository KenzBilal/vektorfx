import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CandlestickChart,
  Compass,
  FlaskConical,
  List,
  Moon,
  Sun,
} from 'lucide-react';
import { fmtPrice } from '../api';
import { useViewFocus } from '../focus';
import { useMarket } from '../useMarket';
import { LOCAL_PAIRS, localEngine } from '../localEngine';
import {
  connection,
  LOCAL_ORIGIN,
  LOCAL_READER,
  PRIVATE_DASHBOARD,
  PUBLIC_DASHBOARD,
  marketLive,
  readAnalysis,
  readBacktest,
  sessionRejected,
  type Connection,
  type Snapshot,
} from '../market';
import { hasCurrentPlan, deriveMarketStatus } from '../plainLanguage';
import { PairSelector, Timeframes } from './Selectors';
import { DecisionView } from './DecisionView';
import { AnalyzeView } from './AnalyzeView';
import { BacktestView } from './BacktestView';
import type { AnalysisResponse, PairSymbol, Timeframe } from '../types';
import { ProChart, type ChartOverlays } from './ProChart';
import { StatusBadge } from './StatusBadge';

export function MarketConnect({
  active,
  expired,
  onConnect,
  onExit,
}: {
  active: boolean;
  expired: boolean;
  onConnect: (session: Connection) => void;
  onExit: () => void;
}) {
  const local = location.origin === LOCAL_ORIGIN;
  const [url, setUrl] = useState(local ? LOCAL_READER : '');
  const [token, setToken] = useState('');
  const [error, setError] = useState('');

  if (active) {
    return (
      <div className="flex items-center justify-between gap-3 px-1">
        <span className="text-[12px] text-[var(--text-muted)]">
          MT5 session · No orders enabled
        </span>
        <button type="button" className="btn-secondary shrink-0 min-h-[32px]" onClick={onExit}>
          Disconnect
        </button>
      </div>
    );
  }

  if (location.origin === PUBLIC_DASHBOARD) {
    return (
      <section className="panel p-5 sm:p-6 max-w-lg mx-auto my-6 sm:my-12 space-y-4">
        <div className="space-y-1.5">
          <StatusBadge label="Private read-only MT5" tone="neutral" dot />
          <h2 className="text-[20px] font-semibold tracking-tight text-[var(--text-primary)] pt-1">
            Open the live dashboard
          </h2>
          <p className="text-[13px] text-[var(--text-secondary)] leading-relaxed">
            Sign in with your approved Google account to access live broker prices and analysis. No manual session token is needed.
          </p>
        </div>
        <a href={PRIVATE_DASHBOARD} className="btn-primary w-full min-h-[44px] justify-center">Continue with Google</a>
        <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
          Opens the secure private VektorFX dashboard. The laptop and its internet connection must be online.
        </p>
      </section>
    );
  }

  return (
    <section className="panel p-5 sm:p-6 max-w-lg mx-auto my-6 sm:my-12 space-y-4">
      <div className="space-y-1.5">
        <StatusBadge label="Read-only MT5" tone="neutral" dot />
        <h2 className="text-[20px] font-semibold tracking-tight text-[var(--text-primary)] pt-1">
          Connect your MetaTrader 5 feed
        </h2>
        <p className="text-[13px] text-[var(--text-secondary)] leading-relaxed">
          Enter your trusted reader address and session token to view live prices, decisions, and closed-bar analysis. No orders can be placed from here.
        </p>
      </div>

      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          try {
            onConnect(connection(url.trim(), token.trim(), location.origin));
            setToken('');
            setError('');
          } catch {
            setError('Check the HTTPS reader address and your current 43-character session token.');
          }
        }}
      >
        {!local && (
          <div>
            <label htmlFor="reader-origin" className="block text-[11.5px] text-[var(--text-secondary)] mb-1">
              Reader HTTPS origin
            </label>
            <input
              id="reader-origin"
              aria-label="Reader HTTPS origin"
              className="field-input font-mono-num min-h-[40px]"
              placeholder="https://reader.example"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </div>
        )}
        <div>
          <label htmlFor="reader-token" className="block text-[11.5px] text-[var(--text-secondary)] mb-1">
            Session token
          </label>
          <input
            id="reader-token"
            aria-label="Session token"
            className="field-input font-mono-num min-h-[40px]"
            type="password"
            autoComplete="off"
            placeholder="Paste session token"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </div>
        <button type="submit" className="btn-primary w-full min-h-[42px]">
          Connect read-only
        </button>
      </form>

      {(error || expired) && (
        <p role="alert" className="text-[12px] text-[var(--gold)] leading-snug">
          {error || sessionRejected}
        </p>
      )}

      <p className="text-[11px] text-[var(--text-muted)] pt-2 border-t border-[var(--border-subtle)] leading-relaxed">
        Uses <code className="font-mono-num">VektorFX_Spool.mq5</code> (FILE_COMMON).{' '}
        {local
          ? 'Local reader expected on port 8767.'
          : 'Tokens stay in memory only and clear on reload.'}
      </p>
    </section>
  );
}

const overlays: ChartOverlays = {
  emas: true,
  volume: true,
  bb: false,
  sr: false,
  smc: false,
  signal: false,
  forecast: false,
};

export function MarketView({
  data,
  symbol,
  timeframe,
  theme,
  onFrame,
  onPair,
  overview,
}: {
  data: Snapshot | null;
  symbol: PairSymbol;
  timeframe: Timeframe;
  theme: 'light' | 'dark';
  onFrame: (tf: Timeframe) => void;
  onPair: (pair: PairSymbol) => void;
  overview: boolean;
}) {
  const current = data?.quotes[symbol];
  const rows = data?.history.bars;
  const digits = current?.digits;
  const chart = useMemo(
    () =>
      rows?.length && digits !== undefined
        ? {
            symbol,
            timeframe,
            digits,
            bars: localEngine.enrichBars(rows, digits).bars,
          }
        : null,
    [symbol, timeframe, rows, digits]
  );

  if (overview) {
    return (
      <section className="panel divide-y divide-[var(--border-subtle)] overflow-hidden">
        {LOCAL_PAIRS.map((pair) => {
          const q = data?.quotes[pair];
          const fresh = q?.state === 'fresh' && q.session === 'open';
          const stateLabel = q?.session === 'closed' ? 'Closed' : q?.state ?? (data?.state === 'connected' ? 'waiting' : data?.state ?? 'offline');
          return (
            <button
              key={pair}
              type="button"
              onClick={() => onPair(pair)}
              className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-[var(--bg-hover)] transition cursor-pointer"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[14px] font-semibold text-[var(--text-primary)]">{pair}</span>
                  <StatusBadge label={stateLabel} tone={fresh ? 'bull' : 'warn'} />
                </div>
                {q ? (
                  <div className="text-[11.5px] text-[var(--text-muted)] mt-0.5">
                    {q.alias} · Session {q.session} · {q.age_seconds}s old
                  </div>
                ) : (
                  <div className="text-[11.5px] text-[var(--text-muted)] mt-0.5">Waiting for quote snapshot…</div>
                )}
              </div>
              <div className="text-right font-mono-num shrink-0">
                {q ? (
                  <>
                    <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                      {fmtPrice(q.bid, q.digits)}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      Ask {fmtPrice(q.ask, q.digits)}
                    </div>
                  </>
                ) : (
                  <span className="text-[12px] text-[var(--text-muted)]">—</span>
                )}
              </div>
            </button>
          );
        })}
      </section>
    );
  }

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px] items-start">
      <section className="panel overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-[var(--border-subtle)]">
          <Timeframes value={timeframe} select={onFrame} />
          <span className="text-[11.5px] text-[var(--text-muted)]">
            Closed bars · {data?.history.state ?? 'waiting'}
          </span>
        </div>
        {chart ? (
          <div className="h-[380px] sm:h-[490px]">
            <ProChart key={symbol + timeframe} analysis={chart} theme={theme} overlays={overlays} />
          </div>
        ) : (
          <p className="p-6 text-[13px] text-[var(--text-muted)]">
            Waiting for {symbol} {timeframe} history from MT5.
          </p>
        )}
      </section>

      <aside className="panel p-4 text-[12px] text-[var(--text-secondary)] space-y-2.5 leading-relaxed">
        <div className="font-semibold text-[var(--text-primary)]">{symbol} quote details</div>
        {current ? (
          <div className="space-y-1 font-mono-num text-[12px]">
            <div className="flex justify-between">
              <span className="font-sans text-[var(--text-muted)]">Bid</span>
              <span>{fmtPrice(current.bid, current.digits)}</span>
            </div>
            <div className="flex justify-between">
              <span className="font-sans text-[var(--text-muted)]">Ask</span>
              <span>{fmtPrice(current.ask, current.digits)}</span>
            </div>
            <div className="flex justify-between">
              <span className="font-sans text-[var(--text-muted)]">Broker symbol</span>
              <span>{current.alias}</span>
            </div>
            <div className="flex justify-between">
              <span className="font-sans text-[var(--text-muted)]">Age</span>
              <span>{current.age_seconds}s</span>
            </div>
          </div>
        ) : (
          <p className="text-[var(--text-muted)]">Waiting for quote snapshot…</p>
        )}
        <div className="pt-2.5 border-t border-[var(--border-subtle)] text-[11.5px] text-[var(--text-muted)] space-y-1">
          <p>MT5 · FILE_COMMON · Read-only</p>
          <p>Server offset: {data?.offset_minutes ?? '—'} min.</p>
          {rows?.length ? (
            <p className="font-mono-num text-[11px]">
              Last closed bar: {new Date(rows[rows.length - 1].time * 1000).toISOString().slice(0, 16)}Z
            </p>
          ) : null}
        </div>
      </aside>
    </div>
  );
}

// Keep the chart mounted, but never carry a setup into a new revision.
function ReaderAnalysis({
  mode,
  data,
  session,
  theme,
  selectFrame,
  onOpenChart,
  onReconnect,
  onNotify,
  sizing,
  setSizing,
}: {
  mode: 'Decision' | 'Analysis';
  sizing: { balance: number; risk: number };
  setSizing: (value: { balance: number; risk: number }) => void;
  data: Snapshot;
  session: Connection;
  theme: 'dark' | 'light';
  selectFrame: (tf: Timeframe) => void;
  onOpenChart: () => void;
  onReconnect: () => void;
  onNotify: (message: string) => void;
}) {
  const [refreshTick, setRefreshTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = () => {
    setRefreshing(true);
    setError('');
    setRefreshTick(t => t + 1);
  };
  const [result, setAnalysis] = useState<(AnalysisResponse & { revision: string }) | null>(null);
  const [error, setError] = useState('');
  const { balance, risk } = sizing;
  const quote = data.quotes[data.symbol]!;
  const revision = data.history.revision;
  const latestDataRef = useRef(data);
  useEffect(() => {
    latestDataRef.current = data;
  }, [data]);

  useEffect(() => {
    let stopped = false;
    const target = latestDataRef.current;
    const timer = window.setTimeout(() => {
      readAnalysis(session, target)
        .then((result) => {
          if (!stopped) {
            setAnalysis(result);
            setError('');
          }
        })
        .catch(() => {
          if (!stopped) {
            setAnalysis(null);
            setError('MT5 analysis unavailable. Check the reader and retry.');
          }
        })
        .finally(() => { if (!stopped) setRefreshing(false); });
    }, 0);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [session, revision, refreshTick]);

  const updating = !!result && result.revision !== revision;
  const current = updating ? null : result;
  const spreadPips = current ? (quote.ask - quote.bid) / current.pip_size : undefined;
  const status = deriveMarketStatus({
    source: 'MT5',
    isSynthetic: false,
    isLive: marketLive(data),
    isStale: quote.state !== 'fresh' || data.history.state !== 'available',
    marketClosed: quote.session === 'closed',
  });

  const showPlan = hasCurrentPlan(current, status, quote.bid);
  const analysis = useMemo(() => {
    if (!result) return null;
    if (updating) return { ...result, trade_plan: null, forecast_path: [] };
    return result.trade_plan && !showPlan ? { ...result, trade_plan: null } : result;
  }, [result, updating, showPlan]);

  if (mode === 'Decision') {
    return (
      <DecisionView
        symbol={data.symbol}
        timeframe={data.timeframe}
        analysis={updating ? null : analysis}
        fallbackChart={analysis}
        analysisError={error || null}
        status={status}
        mtf={null}
        signals={[]}
        loading={refreshing || (!current && !error)}
        theme={theme}
        livePrice={quote.bid}
        spreadPips={spreadPips}
        balance={balance}
        riskPct={risk}
        onChangeRisk={(balance, risk) => setSizing({ balance, risk })}
        onSelectTimeframe={selectFrame}
        onRefresh={refresh}
        onOpenCharts={onOpenChart}
        onOpenConnections={onReconnect}
        onNotify={onNotify}
        fallbackPrice={quote.bid}
        fallbackDigits={quote.digits}
      />
    );
  }

  return (
    <AnalyzeView
      symbol={data.symbol}
      timeframe={data.timeframe}
      theme={theme}
      analysis={analysis}
      updating={updating}
      livePrice={quote.bid}
      analysisError={error}
      loading={refreshing || (!analysis && !error)}
      mtf={null}
      signals={[]}
      spreadPips={spreadPips}
      balance={balance}
      riskPct={risk}
      onChangeRisk={(balance, risk) => setSizing({ balance, risk })}
      onSelectTimeframe={selectFrame}
      onRefresh={refresh}
      onOpenConnections={onReconnect}
      onNotify={onNotify}
    />
  );
}

type ReaderTab = 'Decision' | 'Analysis' | 'Backtest' | 'Quotes';

const READER_TABS: Array<{ id: ReaderTab; label: string; icon: typeof Compass }> = [
  { id: 'Decision', label: 'Decision', icon: Compass },
  { id: 'Analysis', label: 'Chart', icon: CandlestickChart },
  { id: 'Backtest', label: 'Backtest', icon: FlaskConical },
  { id: 'Quotes', label: 'Quotes', icon: List },
];

function ConnectedMarket({
  session,
  theme,
  onExit,
}: {
  session: Connection;
  theme: 'dark' | 'light';
  onExit: () => void;
}) {
  const [symbol, selectPair] = useState<PairSymbol>('XAUUSD');
  const [frame, selectFrame] = useState<Timeframe>('H1');
  const { data, reader, error } = useMarket(session, symbol, frame);
  const quote = data?.quotes[symbol];
  const [view, setView] = useState<ReaderTab>('Decision');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!notice || view === 'Backtest') return;
    const timer = window.setTimeout(() => setNotice(''), 3200);
    return () => window.clearTimeout(timer);
  }, [notice, view]);
  useViewFocus(view);
  const [sizing, setSizing] = useState({ balance: 10000, risk: 1 });
  const live = Boolean(data && marketLive(data));
  const minimum = view === 'Backtest' ? 200 : 80;
  const ready = Boolean(live && data?.history.revision && data.history.bars.length >= minimum);

  const statusMeta = deriveMarketStatus({
    source: 'MT5',
    isSynthetic: false,
    isLive: live,
    isStale: Boolean(data && !live && quote?.session !== 'closed'),
    marketClosed: quote?.session === 'closed',
    hasError: Boolean(error || (data && data.state !== 'stale' &&
      (data.state !== 'connected' || !quote))),
  });

  const rows = data?.history.bars;
  const digits = quote?.digits;
  const fallbackChart = useMemo(
    () =>
      rows?.length && digits !== undefined
        ? {
            symbol,
            timeframe: frame,
            digits,
            bars: localEngine.enrichBars(rows, digits).bars,
          }
        : null,
    [rows, digits, symbol, frame]
  );

  return (
    <div className="reader space-y-4 pb-16 lg:pb-0">
      {/* Compact instrument selector & desktop reader nav */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border-subtle)]">
        <PairSelector symbol={symbol} select={selectPair} quote={pair => {
          const q = data?.quotes[pair];
          return {
            price: fmtPrice(q?.bid, q?.digits ?? 5),
            warning: q?.session === 'closed' ? 'Closed' : q && q.state !== 'fresh' ? q.state : undefined,
          };
        }} />

        <nav aria-label="Reader navigation" className="hidden lg:flex items-center gap-1">
          {READER_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-current={view === t.id ? 'page' : undefined}
              className={view === t.id ? 'btn-primary min-h-[32px]' : 'btn-ghost min-h-[32px]'}
              onClick={() => {
                setNotice('');
                setView(t.id);
              }}
            >
              {t.label}
            </button>
          ))}
        </nav>
      </div>

      {notice && view !== 'Backtest' && (
        <p role="status" className="toast pointer-events-none fixed bottom-18 lg:bottom-4 right-3 z-50 panel p-3 text-sm">{notice}</p>
      )}

      {error && view !== 'Decision' && (
        <p role="alert" className="panel px-3.5 py-2.5 text-[12px] text-[var(--gold)] border-[var(--gold-border)] bg-[var(--gold-soft)]">
          {error}
        </p>
      )}

      {view !== 'Decision' && view !== 'Quotes' && !ready && data && (
        <p role="status" className="text-[12px] text-[var(--gold)]">
          {statusMeta.label} · {view === 'Backtest' ? 'Backtest' : 'Analysis'} needs an open session and at least {minimum} fresh closed bars.
        </p>
      )}

      {view === 'Quotes' ? (
        <MarketView
          overview
          data={data}
          symbol={symbol}
          timeframe={frame}
          theme={theme}
          onFrame={selectFrame}
          onPair={(p) => {
            selectPair(p);
            setView('Decision');
          }}
        />
      ) : ready && data && (view === 'Decision' || view === 'Analysis') ? (
        <ReaderAnalysis
          key={`${symbol}:${frame}`}
          mode={view}
          data={data}
          session={reader}
          theme={theme}
          selectFrame={selectFrame}
          onOpenChart={() => setView('Analysis')}
          onReconnect={onExit}
          onNotify={setNotice}
          sizing={sizing}
          setSizing={setSizing}
        />
      ) : ready && data && view === 'Backtest' ? (
        <>
          {notice && (
            <p role="alert" className="text-[12px] text-[var(--gold)]">
              {notice}
            </p>
          )}
          <BacktestView
            key={data.history.revision}
            defaultSymbol={symbol}
            defaultTimeframe={frame}
            theme={theme}
            onNotify={(message) => {
              if (!reader.signal?.aborted) setNotice(message);
            }}
            reader={{
              selectPair,
              selectFrame,
              run: (rr, confidence) => {
                setNotice('');
                return readBacktest(reader, data, rr, confidence);
              },
            }}
          />
        </>
      ) : view === 'Decision' ? (
        <DecisionView
          symbol={symbol}
          timeframe={frame}
          analysis={null}
          analysisError={
            error || (data && (quote?.session === 'open' && !rows?.length
              ? 'Waiting for closed candles from MT5.'
              : !live ? statusMeta.detail : `Waiting for at least ${minimum} verified closed bars.`))
          }
          status={statusMeta}
          mtf={null}
          signals={[]}
          loading={!data && !error}
          theme={theme}
          livePrice={quote?.bid ?? null}
          spreadPips={undefined}
          balance={sizing.balance}
          riskPct={sizing.risk}
          onChangeRisk={(balance, risk) => setSizing({ balance, risk })}
          onSelectTimeframe={selectFrame}
          onOpenCharts={() => setView('Analysis')}
          onOpenConnections={onExit}
          onNotify={() => {}}
          fallbackChart={fallbackChart}
          fallbackPrice={quote?.bid ?? null}
          fallbackDigits={quote?.digits}
        />
      ) : (
        <MarketView
          overview={false}
          data={data}
          symbol={symbol}
          timeframe={frame}
          theme={theme}
          onFrame={selectFrame}
          onPair={selectPair}
        />
      )}

      {/* Mobile bottom tab bar for #mt5 reader */}
      <nav
        aria-label="MT5 reader navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-30 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] pb-safe"
      >
        <div className="grid grid-cols-4">
          {READER_TABS.map(({ id, label, icon: Icon }) => {
            const active = view === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setNotice('');
                  setView(id);
                }}
                aria-current={active ? 'page' : undefined}
                className={`flex flex-col items-center justify-center gap-1 min-h-[56px] text-[10.5px] font-medium cursor-pointer ${
                  active ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
                }`}
              >
                <Icon className="w-[18px] h-[18px]" strokeWidth={active ? 2.1 : 1.7} aria-hidden="true" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}

export default function MarketApp() {
  const [session, setSession] = useState<Connection | null | 'expired'>(null);
  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    typeof localStorage !== 'undefined' && localStorage.getItem('vektorfx-theme') === 'light'
      ? 'light'
      : 'dark'
  );

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'light') {
      root.classList.add('light');
      root.classList.remove('dark');
    } else {
      root.classList.add('dark');
      root.classList.remove('light');
    }
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#f2f3f5' : '#0c0d0f');
    if (typeof localStorage !== 'undefined') localStorage.setItem('vektorfx-theme', theme);
  }, [theme]);

  const active = session === 'expired' ? null : session;

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <header className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <div className="max-w-[1440px] mx-auto px-3 sm:px-5 min-h-12 flex items-center justify-between gap-1">
          <div className="flex items-center flex-wrap gap-x-2 min-w-0">
            <h1 className="text-[13.5px] font-semibold tracking-tight">VektorFX · MT5</h1>
            <StatusBadge
              label={active ? 'Read only' : session === 'expired' ? 'Expired' : 'Disconnected'}
              tone={session === 'expired' ? 'warn' : 'neutral'}
              dot
            />
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
              className="btn-ghost w-8 h-8 p-0"
            >
              {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>
            <a href="#" aria-label="Standard app" className="btn-ghost text-[12px]">
              <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Standard app</span>
            </a>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-[1440px] px-3 sm:px-5 py-4 space-y-3">
        <MarketConnect
          active={!!active}
          expired={session === 'expired'}
          onConnect={(next) => setSession({ ...next, onRejected: () => setSession('expired') })}
          onExit={() => setSession(null)}
        />
        {active && <ConnectedMarket session={active} theme={theme} onExit={() => setSession(null)} />}
      </main>
    </div>
  );
}
