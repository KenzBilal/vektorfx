import { useLayoutEffect, useRef } from 'react';
import { focusTimeframe } from '../focus';
import { LOCAL_PAIRS, LOCAL_TFS } from '../localEngine';
import type { PairSymbol, Timeframe } from '../types';

export function PairSelector({ symbol, select, quote }: {
  symbol: PairSymbol;
  select: (pair: PairSymbol) => void;
  quote: (pair: PairSymbol) => { price: string; change?: number; warning?: string };
}) {
  return (
    <div role="group" aria-label="Instrument" className="instruments">
      {LOCAL_PAIRS.map(pair => {
        const { price, change, warning } = quote(pair);
        return (
          <button key={pair} type="button" aria-pressed={symbol === pair} onClick={() => select(pair)}>
            <span className="font-semibold">{pair}</span>
            <span className="font-mono-num">{warning || price}</span>
            {change != null && !warning && (
              <span className={`hidden lg:inline font-mono-num ${change >= 0 ? 'text-[var(--bull)]' : 'text-[var(--bear)]'}`}>
                {change >= 0 ? '+' : ''}{change.toFixed(2)}%
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

const duration = { M5: '5 minutes', M15: '15 minutes', H1: '1 hour', H4: '4 hours', D1: '1 day' };

export function Timeframes({ value, select }: {
  value: Timeframe;
  select: (tf: Timeframe) => void;
}) {
  const group = useRef<HTMLDivElement>(null);

  // Loading, error and chart toolbars can replace one another during a selection.
  useLayoutEffect(() => {
    const element = group.current;
    return () => {
      if (!element?.contains(document.activeElement)) return;
      queueMicrotask(() => {
        if (document.activeElement === document.body) focusTimeframe();
      });
    };
  }, []);

  return (
    <div ref={group} role="group" aria-label="Chart timeframe" className="timeframes">
      {LOCAL_TFS.map(tf => (
        <button key={tf} type="button" title={duration[tf]} aria-pressed={value === tf}
          onClick={() => select(tf)}>
          {tf}
        </button>
      ))}
    </div>
  );
}
