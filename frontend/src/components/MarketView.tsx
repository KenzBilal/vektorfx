import { useMemo, useState } from 'react';
import { Cable } from 'lucide-react';
import { fmtPrice } from '../api';
import { useMarket } from '../useMarket';
import { LOCAL_PAIRS, LOCAL_TFS, localEngine } from '../localEngine';
import { connection, LOCAL_ORIGIN, LOCAL_READER, type Connection, type Snapshot } from '../market';
import type { PairSymbol, Timeframe } from '../types';
import { ProChart, type ChartOverlays } from './ProChart';

export function MarketConnect({ active, onConnect, onExit }: {
  active: boolean;
  onConnect: (session: Connection) => void;
  onExit: () => void;
}) {
  const local = location.origin === LOCAL_ORIGIN;
  const [url, setUrl] = useState(local ? LOCAL_READER : '');
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const field = 'min-w-0 max-w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs';
  return (
    <section className="glass-panel rounded-2xl p-5 space-y-3">
      <h2 className="flex gap-2 items-center text-sm font-semibold">
        <Cable className="w-4 h-4 text-[var(--ai-cyan)]" /> Arch Linux · MT5 read-only
      </h2>
      <p className="text-xs text-[var(--text-muted)]">
        Use VektorFX_Spool.mq5 with an investor login. Only quotes and closed bars are available.
        {local ? ' Enter the session token from the local reader on port 8767.' : ' Use only your trusted HTTPS reader. Reloading clears the token.'}
      </p>
      <div className="flex flex-wrap gap-2">
        {!local && !active && (
          <input aria-label="Reader HTTPS origin" className={field} placeholder="https://reader.example.org"
            value={url} onChange={e => setUrl(e.target.value)} />
        )}
        {!active && <input aria-label="Session token" className={field} type="password" autoComplete="off"
            placeholder="Session token" value={token} onChange={e => setToken(e.target.value)} />}

        {!active && <button className="px-4 py-2 rounded-xl text-xs font-semibold bg-indigo-600 text-white cursor-pointer"
          onClick={() => {
            try {
              onConnect(connection(url.trim(), token.trim(), location.origin));
              setToken('');
              setError('');
            } catch {
              setError('Check the HTTPS origin and current session token.');
            }
          }}>Connect read-only</button>}
        {active && <button className={field} onClick={onExit}>Disconnect</button>}
      </div>
      {error && <p role="alert" className="text-xs text-amber-400">{error}</p>}
    </section>
  );
}

const overlays: ChartOverlays = {
  emas: true, volume: true, bb: false, sr: false, smc: false, signal: false, forecast: false,
};

export function MarketView({ data, symbol, timeframe, theme, onFrame, onPair, overview }: {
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
  const chart = useMemo(() => rows?.length && digits !== undefined ? {
    symbol, timeframe, digits, bars: localEngine.enrichBars(rows, digits).bars,
  } : null, [symbol, timeframe, rows, digits]);

  const cards = (overview ? LOCAL_PAIRS : [symbol]).map(pair => {
    const q = data?.quotes[pair];
    return (
      <button key={pair} onClick={() => onPair(pair)} className="glass-panel rounded-2xl min-w-0 break-words p-5 text-left space-y-3">
        <div className="flex justify-between gap-3 text-sm font-semibold">
          {pair} <span className={q?.state === 'fresh' ? 'text-[var(--bull)]' : 'text-amber-400'}>
            {q?.state ?? (data?.state === 'connected' ? 'waiting' : data?.state ?? 'offline')}
          </span>
        </div>
        {q && <>
          <p className="text-xs text-[var(--text-muted)]">{q.alias} · Quote session {q.session}</p>
          <div className="font-mono-num text-sm">Bid {fmtPrice(q.bid, q.digits)} · Ask {fmtPrice(q.ask, q.digits)}</div>
          <p className="text-xs text-[var(--text-muted)]">{new Date(q.utc_ms).toISOString()} · {q.age_seconds}s old</p>
        </>}
      </button>
    );
  });
  if (overview) return <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{cards}</div>;
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_356px] items-start">
      <div className="glass-panel rounded-2xl overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 px-4 py-3 border-b border-[var(--border-subtle)]">
          {LOCAL_TFS.map(tf => (
            <button key={tf} onClick={() => onFrame(tf)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${tf === timeframe ? 'bg-indigo-600 text-white' : ''}`}>
              {tf}
            </button>
          ))}
          <span className="text-xs ml-auto">Closed bars · {data?.history.state ?? 'waiting'}</span>
        </div>
        {chart ? (
          <div className="h-[510px]"><ProChart key={symbol + timeframe} analysis={chart} theme={theme} overlays={overlays} /></div>
        ) : <p className="p-6 text-sm">Waiting for {symbol} {timeframe} history from MT5.</p>}
      </div>
      <div className="grid gap-3">
        {cards}
        <div className="glass-panel rounded-2xl p-5 text-xs text-[var(--text-secondary)] space-y-2">
          <p>MT5 · FILE_COMMON · Read-only</p>
          <p>Times use the configured server offset ({data?.offset_minutes ?? '—'} min). History is limited to the verified offset window.</p>
          {rows?.length ? <p>Last closed bar opened {new Date(rows[rows.length - 1].time * 1000).toISOString()}</p> : null}
          <p>Volume counts ticks. Session times follow the weekly quote schedule.</p>
        </div>
      </div>
    </div>
  );
}

function ConnectedMarket({ session }: { session: Connection }) {
  const [symbol, selectPair] = useState<PairSymbol>('XAUUSD');
  const [frame, selectFrame] = useState<Timeframe>('H1');
  const { data, error } = useMarket(session, symbol, frame);
  const quote = data?.quotes[symbol];
  const live = data?.state === 'connected' && quote?.state === 'fresh' && data.history.state === 'available';
  return <>
    <h2 className="text-sm font-semibold">{symbol} · {live ? 'MT5 LIVE' : 'MT5 STALE'} · {data?.state ?? 'waiting'}</h2>
    {error && <p role="alert" className="text-amber-400">{error}</p>}
    {[true, false].map(overview => (
      <MarketView key={String(overview)} overview={overview} data={data} symbol={symbol}
        timeframe={frame} theme="dark" onFrame={selectFrame} onPair={selectPair} />
    ))}
  </>;
}

export default function MarketApp() {
  const [session, setSession] = useState<Connection | null>(null);
  return (
    <main className="mx-auto max-w-[1500px] p-3 sm:p-6 space-y-4">
      <h1 className="text-lg font-semibold">VektorFX · MT5</h1>
      <MarketConnect active={!!session} onConnect={setSession} onExit={() => setSession(null)} />
      {session && <ConnectedMarket session={session} />}
      <a href="#" className="block text-xs underline">Return to standard app</a>
    </main>
  );
}
