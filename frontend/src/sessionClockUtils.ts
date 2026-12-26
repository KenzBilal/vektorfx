export interface SessionSpec {
  name: string;
  city: string;
  tz: string;
  openLocalHour: number;
  closeLocalHour: number;
  color: string;
}

export const GLOBAL_SESSIONS: SessionSpec[] = [
  { name: 'Sydney', city: 'AUD / NZD', tz: 'Australia/Sydney', openLocalHour: 8, closeLocalHour: 17, color: '#38bdf8' },
  { name: 'Tokyo', city: 'Asian', tz: 'Asia/Tokyo', openLocalHour: 9, closeLocalHour: 18, color: '#a78bfa' },
  { name: 'London', city: 'EUR / GBP', tz: 'Europe/London', openLocalHour: 8, closeLocalHour: 17, color: '#10b981' },
  { name: 'New York', city: 'USD / XAU', tz: 'America/New_York', openLocalHour: 8, closeLocalHour: 17, color: '#f59e0b' },
];

function localParts(date: Date, tz: string): { weekday: string; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const hourRaw = Number(get('hour'));
  return {
    weekday: get('weekday'),
    hour: hourRaw === 24 ? 0 : hourRaw,
    minute: Number(get('minute')),
  };
}

/** True DST-aware FX weekend check: Fri 17:00 America/New_York through Sun 17:00 America/New_York. */
export function isFxWeekend(date: Date): boolean {
  const ny = localParts(date, 'America/New_York');
  const nyHour = ny.hour + ny.minute / 60;
  if (ny.weekday === 'Sat') return true;
  if (ny.weekday === 'Fri' && nyHour >= 17) return true;
  if (ny.weekday === 'Sun' && nyHour < 17) return true;
  return false;
}

/** Returns whether a session is open in its own IANA local timezone (DST handled automatically). */
export function isSessionActive(date: Date, session: SessionSpec): boolean {
  if (isFxWeekend(date)) return false;
  const p = localParts(date, session.tz);
  if (p.weekday === 'Sat' || p.weekday === 'Sun') {
    // Allow Sydney Sunday evening / Monday morning wrap properly via NY market-open gate
    if (session.name !== 'Sydney') return false;
  }
  const h = p.hour + p.minute / 60;
  return h >= session.openLocalHour && h < session.closeLocalHour;
}

/** Converts a session's local open/close window on `date` to UTC fractional hours [0..24) for timeline plotting. */
export function getSessionUtcWindow(date: Date, session: SessionSpec): { openUtc: number; closeUtc: number } {
  const sampleOffsetHours = (tz: string): number => {
    const p = localParts(date, tz);
    const utcH = date.getUTCHours() + date.getUTCMinutes() / 60;
    const locH = p.hour + p.minute / 60;
    let diff = locH - utcH;
    if (diff > 14) diff -= 24;
    if (diff < -14) diff += 24;
    return Math.round(diff * 2) / 2;
  };
  const off = sampleOffsetHours(session.tz);
  const norm = (h: number) => ((h % 24) + 24) % 24;
  return {
    openUtc: norm(session.openLocalHour - off),
    closeUtc: norm(session.closeLocalHour - off),
  };
}
