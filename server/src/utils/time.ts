const BJ_TZ = 'Asia/Shanghai';

const bjFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: BJ_TZ,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

export interface BjClockParts {
  day: string;
  md: string;
  hhmm: string;
  hour: number;
  minute: number;
  second: number;
}

/** Convert timestamp (ms) into explicit Asia/Shanghai (UTC+8) components. */
export function bjClock(ts: number = Date.now()): BjClockParts {
  const parts: Record<string, string> = {};
  for (const p of bjFormatter.formatToParts(new Date(ts))) {
    parts[p.type] = p.value;
  }
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    md: `${parts.month}-${parts.day}`,
    hhmm: `${parts.hour}:${parts.minute}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

export function bjToday(ts: number = Date.now()): string {
  return bjClock(ts).day;
}

/** Pure calendar arithmetic for YYYY-MM-DD + deltaDays without local TZ interference. */
export function addDaysStr(day: string, deltaDays: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
}

export function nextDayStr(day: string): string {
  return addDaysStr(day, 1);
}

/**
 * Upstream billing/meter/get-user-request-usage returns UTC naive timestamps like
 * "2026-12-07 18:30:00" or ISO strings. Convert to Beijing calendar day (UTC+8).
 */
export function utcNaiveToBjDay(raw: string): string | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  let ms: number;
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) {
    ms = Date.parse(s);
  } else {
    const normalized = s.includes('T') ? `${s}Z` : `${s.replace(' ', 'T')}Z`;
    ms = Date.parse(normalized);
  }
  if (!Number.isFinite(ms)) return null;
  return bjToday(ms);
}

/**
 * Parse a timestamp that is already in Beijing time when naive (e.g. "2026-12-09 09:08:00"
 * returned by /billing/meter/get-user-request-usage), or convert explicit TZ offsets to Asia/Shanghai.
 */
export function parseBjDay(raw: string | number): string | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    const ms = raw >= 1e11 ? raw : raw >= 1e9 ? raw * 1000 : NaN;
    return Number.isFinite(ms) ? bjToday(ms) : null;
  }
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^\d{10,13}$/.test(s)) {
    const n = Number(s);
    const ms = n >= 1e11 ? n : n >= 1e9 ? n * 1000 : NaN;
    return Number.isFinite(ms) ? bjToday(ms) : null;
  }
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) {
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? bjToday(ms) : null;
  }
  const m = s.match(/^(\d{4})[-/](\d{2})[-/](\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/**
 * Compute UTC timestamp for a specific Beijing hour/minute on today (or tomorrow if already passed)
 * with optional deterministic or random jitter.
 */
export function bjTimeTodayOrTomorrow(
  hour: number,
  minute: number,
  jitterMinutes = 0,
  now: number = Date.now(),
): number {
  const today = bjToday(now);
  const targetForDay = (dayStr: string): number => {
    const [y, m, d] = dayStr.split('-').map(Number);
    // Beijing is fixed UTC+8
    const utcMs = Date.UTC(y, m - 1, d, hour - 8, minute, 0, 0);
    return utcMs + jitterMinutes * 60_000;
  };
  const candidate = targetForDay(today);
  if (candidate > now) return candidate;
  return targetForDay(nextDayStr(today));
}
