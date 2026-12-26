import { useEffect, useState } from 'react';
import { Clock } from 'lucide-react';
import { GLOBAL_SESSIONS, getSessionUtcWindow, isFxWeekend, isSessionActive } from '../sessionClockUtils';

export function SessionClock() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(id);
  }, []);

  const utcHour = now.getUTCHours() + now.getUTCMinutes() / 60;
  const utcStr = now.toISOString().slice(11, 16) + ' UTC';
  const istStr =
    now.toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }) + ' IST';
  const weekend = isFxWeekend(now);
  const londonOpen = isSessionActive(now, GLOBAL_SESSIONS[2]);
  const nyOpen = isSessionActive(now, GLOBAL_SESSIONS[3]);
  const overlap = !weekend && londonOpen && nyOpen;

  return (
    <div className="glass-panel rounded-2xl p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div className="flex flex-wrap items-center gap-2">
          <Clock className="w-4 h-4 text-[var(--ai-cyan)]" aria-hidden="true" />
          <h3 className="text-sm font-semibold">Global Forex Sessions (DST-Aware)</h3>
          {weekend ? (
            <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-slate-500/15 text-[var(--text-secondary)]">
              Weekend Closed
            </span>
          ) : overlap ? (
            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-400 border border-amber-500/25">
              London–NY Overlap · Peak Liquidity
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-3 text-[11px] font-mono-num text-[var(--text-secondary)]">
          <span>{utcStr}</span>
          <span className="opacity-30">|</span>
          <span>{istStr}</span>
        </div>
      </div>

      <div className="space-y-3">
        {GLOBAL_SESSIONS.map((s) => {
          const active = isSessionActive(now, s);
          const { openUtc, closeUtc } = getSessionUtcWindow(now, s);
          const segments =
            openUtc < closeUtc
              ? [{ left: (openUtc / 24) * 100, width: ((closeUtc - openUtc) / 24) * 100 }]
              : [
                  { left: (openUtc / 24) * 100, width: ((24 - openUtc) / 24) * 100 },
                  { left: 0, width: (closeUtc / 24) * 100 },
                ];

          return (
            <div key={s.name} className="grid grid-cols-[88px_1fr_54px] sm:grid-cols-[110px_1fr_64px] items-center gap-2 sm:gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${active ? 'animate-pulse-dot' : 'opacity-25'}`}
                  style={{ backgroundColor: s.color }}
                />
                <div className="min-w-0">
                  <div className="text-xs font-medium leading-tight truncate">{s.name}</div>
                  <div className="text-[10px] text-[var(--text-muted)] truncate">{s.city}</div>
                </div>
              </div>

              <div className="relative h-2.5 rounded-full bg-slate-500/10 overflow-hidden">
                {segments.map((seg, i) => (
                  <div
                    key={i}
                    className="absolute top-0 bottom-0 rounded-full transition-opacity"
                    style={{
                      left: `${seg.left}%`,
                      width: `${seg.width}%`,
                      backgroundColor: s.color,
                      opacity: active ? 0.78 : 0.25,
                    }}
                  />
                ))}
                <div
                  className="absolute top-0 bottom-0 w-[2px] bg-white shadow-[0_0_6px_#fff]"
                  style={{ left: `${(utcHour / 24) * 100}%` }}
                />
              </div>

              <div className="text-right">
                <span
                  className={`text-[10px] font-semibold uppercase tracking-wide ${
                    active ? '' : 'text-[var(--text-muted)]'
                  }`}
                  style={active ? { color: s.color } : undefined}
                >
                  {active ? 'Active' : 'Closed'}
                </span>
              </div>
            </div>
          );
        })}
        <div className="grid grid-cols-[88px_1fr_54px] sm:grid-cols-[110px_1fr_64px] gap-2 sm:gap-3 pt-1">
          <div />
          <div className="flex justify-between text-[9px] font-mono-num text-[var(--text-muted)]">
            <span>00</span>
            <span>06</span>
            <span>12</span>
            <span>18</span>
            <span>24 UTC</span>
          </div>
          <div />
        </div>
      </div>
    </div>
  );
}
