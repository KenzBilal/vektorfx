import { useEffect, useState } from 'react';
import { readMarket, type Connection, type Snapshot } from './market';
import type { PairSymbol, Timeframe } from './types';

export function useMarket(session: Connection | null, symbol: PairSymbol, tf: Timeframe) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!session) return;
    let stopped = false;
    let timer: number;
    async function poll() {
      try {
        const next = await readMarket(session!, symbol, tf);
        if (stopped) return;
        setSnapshot(prev => {
          // Keep chart identity and zoom while only quotes change.
          if (prev?.symbol === symbol && prev.timeframe === tf &&
              prev.quotes[symbol]?.digits === next.quotes[symbol]?.digits &&
              JSON.stringify(prev.history.bars) === JSON.stringify(next.history.bars)) {
            next.history.bars = prev.history.bars;
          }
          return next;
        });
        setError('');
      } catch (e) {
        if (stopped) return;
        setSnapshot(null);
        setError(e instanceof Error && e.message.startsWith('Session rejected')
          ? e.message : 'MT5 reader unavailable. Retrying…');
      }
      timer = window.setTimeout(poll, 2000);
    }
    poll();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [session, symbol, tf]);
  const data = snapshot?.symbol === symbol && snapshot.timeframe === tf ? snapshot : null;
  return { data, error };
}
