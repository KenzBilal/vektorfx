import { useEffect, useState } from 'react';
import { ageMarket, LOCAL_READER, readMarket, sessionRejected, type Connection, type Snapshot } from './market';
import type { PairSymbol, Timeframe } from './types';

type MarketState = { data: Snapshot | null; reader: Connection; error: string };

export function watchMarket(session: Connection, symbol: PairSymbol, tf: Timeframe, update: (state: MarketState) => void) {
  const interval = session.origin === LOCAL_READER ? 2000 : 10000;
  let controller: AbortController | undefined;
  let timer: number;
  let freshness: number;

  function pause() {
    controller?.abort();
    window.clearTimeout(timer);
    window.clearTimeout(freshness);
  }

  function stop() {
    document.removeEventListener('visibilitychange', visibility);
    pause();
  }

  function visibility() {
    pause();
    update({ data: null, reader: session, error: '' });
    if (document.hidden) return;

    // One lifetime for the poll and both projections. Ignore late responses after hide or cleanup.
    controller = new AbortController();
    const { signal } = controller;
    const reader = {
      ...session, signal,
      onRejected() {
        stop();
        update({ data: null, reader: session, error: sessionRejected });
        session.onRejected?.();
      },
    };
    let previous: Snapshot | null = null;

    function display(next: Snapshot) {
      if (signal.aborted) return;
      const { snapshot, delay } = ageMarket(next);
      update({ data: snapshot, reader, error: '' });
      if (delay !== null) freshness = window.setTimeout(() => display(snapshot), delay);
    }

    async function poll() {
      if (signal.aborted || document.hidden) return;
      const started = performance.now();
      try {
        const next = await readMarket(reader, symbol, tf);
        if (signal.aborted) return;
        // Keep chart identity and zoom while only quotes change.
        if (previous && previous.quotes[symbol]?.digits === next.quotes[symbol]?.digits &&
            JSON.stringify(previous.history.bars) === JSON.stringify(next.history.bars)) {
          next.history.bars = previous.history.bars;
        }
        previous = next;
        window.clearTimeout(freshness);
        display(next);
      } catch {
        if (signal.aborted) return;
        window.clearTimeout(freshness);
        previous = null;
        update({ data: null, reader, error: 'MT5 reader unavailable. Retrying…' });
      }
      // Keep remote starts ten seconds apart without overlapping slow requests.
      const elapsed = session.origin === LOCAL_READER ? 0 : performance.now() - started;
      timer = window.setTimeout(poll, Math.max(0, interval - elapsed));
    }
    void poll();
  }

  document.addEventListener('visibilitychange', visibility);
  visibility();
  return stop;
}

export function useMarket(session: Connection, symbol: PairSymbol, tf: Timeframe) {
  const [state, setState] = useState<MarketState>({ data: null, reader: session, error: '' });
  useEffect(() => watchMarket(session, symbol, tf, setState), [session, symbol, tf]);
  const { data } = state;
  return data?.symbol === symbol && data.timeframe === tf ? state : { ...state, data: null };
}
