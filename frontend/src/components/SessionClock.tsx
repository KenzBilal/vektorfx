import { useEffect, useState } from 'react';
import { GLOBAL_SESSIONS, getSessionUtcWindow, isFxWeekend, isSessionActive } from '../sessionClockUtils';
import { StatusBadge } from './StatusBadge';

export function SessionClock() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(id);
  }, []);

  const utcHour = now.getUTCHours() + now.getUTCMinutes() / 60;
  const utcStr = now.toISOString().slice(11, 16) + ' UTC';
  const weekend = isFxWeekend(now);
  const londonOpen = isSessionActive(now, GLOBAL_SESSIONS[2]);
  const nyOpen = isSessionActive(now, GLOBAL_SESSIONS[3]);
  const overlap = !weekend && londonOpen && nyOpen;

  return (
    <section className="panel p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-[13px] font-semibold text-[var(--text-primary)]">FX Sessions</h3>
          <span className="text-[11px] text-[var(--text-muted)]">DST-aware (IANA)</span>
          {weekend ? (
            <StatusBadge label="Weekend closed" tone="neutral" />
          ) : overlap ? (
            <StatusBadge label="London–NY overlap" tone="warn" />
          ) : null}
        </div>
        <span className="text-[11px] font-mono-num text-[var(--text-secondary)]">{utcStr}</span>
      </div>

      <div className="space-y-2.5">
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
            <div key={s.name} className="grid grid-cols-[76px_1fr_50px] sm:grid-cols-[96px_1fr_56px] items-center gap-2.5">
              <div className="min-w-0">
                <div className="text-[12px] font-medium text-[var(--text-primary)] truncate">{s.name}</div>
                <div className="text-[10px] text-[var(--text-muted)] truncate">{s.city}</div>
              </div>

              <div className="relative h-2 rounded-[2px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] overflow-hidden">
                {segments.map((seg, i) => (
                  <div
                    key={i}
                    className="absolute top-0 bottom-0"
                    style={{
                      left: `${seg.left}%`,
                      width: `${seg.width}%`,
                      backgroundColor: active ? 'var(--text-secondary)' : 'var(--border-strong)',
                      opacity: active ? 0.65 : 0.45,
                    }}
                  />
                ))}
                <div
                  className="absolute top-0 bottom-0 w-[2px] bg-[var(--text-primary)]"
                  style={{ left: `${(utcHour / 24) * 100}%` }}
                />
              </div>

              <div className="text-right">
                <span className={`text-[11px] font-medium ${active ? 'text-[var(--bull)]' : 'text-[var(--text-muted)]'}`}>
                  {active ? 'Open' : 'Closed'}
                </span>
              </div>
            </div>
          );
        })}

        <div className="grid grid-cols-[76px_1fr_50px] sm:grid-cols-[96px_1fr_56px] gap-2.5 pt-0.5">
          <div />
          <div className="flex justify-between text-[10px] font-mono-num text-[var(--text-muted)]">
            <span>00</span>
            <span>06</span>
            <span>12</span>
            <span>18</span>
            <span>24 UTC</span>
          </div>
          <div />
        </div>
      </div>
    </section>
  );
}
