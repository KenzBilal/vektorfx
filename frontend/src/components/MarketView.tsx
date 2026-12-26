import { useMemo, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { fmtPrice } from '../api';
import { useMarket } from '../useMarket';
import { LOCAL_PAIRS, LOCAL_TFS, localEngine } from '../localEngine';
import { connection, LOCAL_ORIGIN, LOCAL_READER, type Connection, type Snapshot } from '../market';
import type { PairSymbol, Timeframe } from '../types';
import { ProChart, type ChartOverlays } from './ProChart';
import { StatusBadge } from './StatusBadge';

export function MarketConnect({
  active,
  onConnect,
  onExit,
}: {
  active: boolean;
  onConnect: (session: Connection) => void;
  onExit: () => void;
}) {
  const local = location.origin === LOCAL_ORIGIN;
  const [url, setUrl] = useState(local ? LOCAL_READER : '');
  const [token, setToken] = useState('');
  const [error, setError] = useState('');

  return (
    <section className="panel p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
          Arch Linux · MT5 read-only reader
        </h2>
        <StatusBadge label={active ? 'Session active' : 'Disconnected'} tone={active ? 'bull' : 'neutral'} dot />
      </div>
      <p className="text-[12px] text-[var(--text-secondary)] leading-relaxed max-w-2xl">
        Uses <code className="font-mono-num">VektorFX_Spool.mq5</code> with an investor login. Only quotes and closed bars are exposed.{' '}
        {local
          ? 'Enter the session token from the local reader on port 8767.'
          : 'Use only your trusted HTTPS reader. Reloading clears the token.'}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {!local && !active && (
          <input
            aria-label="Reader HTTPS origin"
            className="field-input font-mono-num sm:max-w-[280px]"
            placeholder="https://reader.example.org"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        )}
        {!active && (
          <input
            aria-label="Session token"
            className="field-input font-mono-num sm:max-w-[280px]"
            type="password"
            autoComplete="off"
            placeholder="Session token"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        )}
        {!active && (
          <button
            type="button"
            className="btn-primary min-h-[36px]"
            onClick={() => {
              try {
                onConnect(connection(url.trim(), token.trim(), location.origin));
                setToken('');
                setError('');
              } catch {
                setError('Check the HTTPS origin and current session token.');
              }
            }}
          >
            Connect read-only
          </button>
        )}
        {active && (
          <button type="button" className="btn-secondary min-h-[36px]" onClick={onExit}>
            Disconnect
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-[12px] text-[var(--gold)]">
          {error}
        </p>
      )}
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

  const cards = (overview ? LOCAL_PAIRS : [symbol]).map((pair) => {
    const q = data?.quotes[pair];
    const fresh = q?.state === 'fresh';
    const stateLabel = q?.state ?? (data?.state === 'connected' ? 'waiting' : data?.state ?? 'offline');
    return (
      <button
        key={pair}
        type="button"
        onClick={() => onPair(pair)}
        className={`panel p-3.5 min-w-0 text-left space-y-1.5 transition cursor-pointer hover:border-[var(--border-strong)] ${
          !overview && pair === symbol ? 'bg-[var(--bg-surface)]' : ''
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] font-semibold text-[var(--text-primary)]">{pair}</span>
          <StatusBadge label={stateLabel} tone={fresh ? 'bull' : 'warn'} />
        </div>
        {q ? (
          <>
            <div className="font-mono-num text-[12.5px] text-[var(--text-primary)]">
              Bid {fmtPrice(q.bid, q.digits)} · Ask {fmtPrice(q.ask, q.digits)}
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              {q.alias} · Session {q.session} · {q.age_seconds}s old
            </div>
          </>
        ) : (
          <div className="text-[11px] text-[var(--text-muted)]">Waiting for quote snapshot…</div>
        )}
      </button>
    );
  });

  if (overview) return <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">{cards}</div>;

  return (
    <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_328px] items-start">
      <section className="panel overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-0.5 p-0.5 rounded-[5px] bg-[var(--bg-canvas)] border border-[var(--border-subtle)]">
            {LOCAL_TFS.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => onFrame(tf)}
                aria-pressed={tf === timeframe}
                className={`px-2 py-1 rounded-[3px] text-[11px] font-medium cursor-pointer transition ${
                  tf === timeframe
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-strong)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] border border-transparent'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
          <span className="text-[11px] text-[var(--text-muted)]">
            Closed bars · {data?.history.state ?? 'waiting'}
          </span>
        </div>
        {chart ? (
          <div className="h-[380px] sm:h-[480px]">
            <ProChart key={symbol + timeframe} analysis={chart} theme={theme} overlays={overlays} />
          </div>
        ) : (
          <p className="p-6 text-[12px] text-[var(--text-muted)]">
            Waiting for {symbol} {timeframe} history from MT5.
          </p>
        )}
      </section>

      <aside className="space-y-3">
        {cards}
        <div className="panel p-4 text-[11.5px] text-[var(--text-secondary)] space-y-1.5 leading-relaxed">
          <div className="font-semibold text-[var(--text-primary)]">MT5 · FILE_COMMON · Read-only</div>
          <p>
            Server offset: <span className="font-mono-num">{data?.offset_minutes ?? '—'}</span> min. History is restricted to the verified offset window.
          </p>
          {rows?.length ? (
            <p className="font-mono-num text-[11px] text-[var(--text-muted)]">
              Last closed bar: {new Date(rows[rows.length - 1].time * 1000).toISOString()}
            </p>
          ) : null}
          <p className="text-[var(--text-muted)]">Volume counts ticks. Sessions follow the weekly quote schedule.</p>
        </div>
      </aside>
    </div>
  );
}

function ConnectedMarket({ session }: { session: Connection }) {
  const [symbol, selectPair] = useState<PairSymbol>('XAUUSD');
  const [frame, selectFrame] = useState<Timeframe>('H1');
  const { data, error } = useMarket(session, symbol, frame);
  const quote = data?.quotes[symbol];
  const live = data?.state === 'connected' && quote?.state === 'fresh' && data.history.state === 'available';

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">{symbol}</h2>
          <StatusBadge label={live ? 'MT5 live' : 'MT5 stale'} tone={live ? 'bull' : 'warn'} dot pulse={live} />
          <span className="text-[11px] text-[var(--text-muted)]">{data?.state ?? 'waiting'}</span>
        </div>
      </div>
      {error && (
        <p role="alert" className="panel px-3.5 py-2.5 text-[12px] text-[var(--gold)] border-[var(--gold-border)] bg-[var(--gold-soft)]">
          {error}
        </p>
      )}
      <MarketView
        overview
        data={data}
        symbol={symbol}
        timeframe={frame}
        theme="dark"
        onFrame={selectFrame}
        onPair={selectPair}
      />
      <MarketView
        overview={false}
        data={data}
        symbol={symbol}
        timeframe={frame}
        theme="dark"
        onFrame={selectFrame}
        onPair={selectPair}
      />
    </div>
  );
}

export default function MarketApp() {
  const [session, setSession] = useState<Connection | null>(null);
  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <header className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <div className="max-w-[1500px] mx-auto px-3 sm:px-4 h-12 flex items-center justify-between gap-3">
          <h1 className="text-[13px] font-semibold tracking-tight">VektorFX · MT5 Reader</h1>
          <a href="#" className="btn-ghost text-[12px]">
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            Workspace
          </a>
        </div>
      </header>
      <main className="mx-auto max-w-[1500px] p-3 sm:p-4 space-y-3">
        <MarketConnect active={!!session} onConnect={setSession} onExit={() => setSession(null)} />
        {session && <ConnectedMarket session={session} />}
      </main>
    </div>
  );
}
