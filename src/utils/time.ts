// ============================================================================
// Time helpers — timezone-aware day keys, quiet hours, decay math.
// ============================================================================

/** Current epoch milliseconds. */
export function now(): number {
  return Date.now();
}

const dayKeyFormatterCache = new Map<string, Intl.DateTimeFormat>();

function dayKeyFormatter(timeZone: string): Intl.DateTimeFormat {
  let f = dayKeyFormatterCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    dayKeyFormatterCache.set(timeZone, f);
  }
  return f;
}

/** YYYY-MM-DD for the given timezone (en-CA yields ISO-like order). */
export function dateKey(ts: number, timeZone = 'Asia/Tehran'): string {
  return dayKeyFormatter(timeZone).format(new Date(ts));
}

/** Hour of day (0-23) in the given timezone. */
export function hourInTz(ts: number, timeZone = 'Asia/Tehran'): number {
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    hour12: false,
  });
  return Number(f.format(new Date(ts)));
}

export interface HourRange {
  start: number; // inclusive 0-23
  end: number; // exclusive 0-24 (may wrap midnight, e.g. {start:23,end:6})
}

/**
 * Quiet hours check. Ranges may wrap midnight.
 * Returns true when `ts` falls inside any range.
 */
export function isWithinQuietHours(ranges: HourRange[], ts: number, timeZone: string): boolean {
  if (ranges.length === 0) return false;
  const h = hourInTz(ts, timeZone);
  for (const r of ranges) {
    const start = r.start;
    const end = r.end;
    if (start === end) continue;
    if (start < end) {
      if (h >= start && h < end) return true;
    } else {
      // wraps midnight
      if (h >= start || h < end) return true;
    }
  }
  return false;
}

/**
 * Exponential decay of a value toward a baseline over elapsed time.
 * `halfLifeMs` = time for the difference to halve.
 */
export function decayToward(current: number, baseline: number, elapsedMs: number, halfLifeMs: number): number {
  if (elapsedMs <= 0) return current;
  const factor = Math.pow(0.5, elapsedMs / halfLifeMs);
  return baseline + (current - baseline) * factor;
}

/** ISO week-less day string: `YYYY-MM-DD`. */
export function dayString(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

/** Hours between two timestamps. */
export function hoursBetween(aTs: number, bTs: number): number {
  return Math.abs(aTs - bTs) / (1000 * 60 * 60);
}
