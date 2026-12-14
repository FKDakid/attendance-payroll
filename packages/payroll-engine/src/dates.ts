/** Date helpers. Dates are 'YYYY-MM-DD' strings in SAST (UTC+2, no DST: NFR-16). */

export const SAST_OFFSET_MINUTES = 120;
const DAY_MS = 86_400_000;

export function toUtcMs(date: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new RangeError(`Invalid date: ${date}`);
  const ms = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!);
  if (new Date(ms).toISOString().slice(0, 10) !== date) throw new RangeError(`Invalid date: ${date}`);
  return ms;
}

export const addDays = (date: string, n: number): string =>
  new Date(toUtcMs(date) + n * DAY_MS).toISOString().slice(0, 10);

/** 0 = Sunday ... 6 = Saturday */
export const dayOfWeek = (date: string): number => new Date(toUtcMs(date)).getUTCDay();

export const monthOf = (date: string): string => date.slice(0, 7);

export function monthBounds(ym: string): { first: string; last: string } {
  const first = `${ym}-01`;
  toUtcMs(first);
  const next = new Date(toUtcMs(first));
  next.setUTCMonth(next.getUTCMonth() + 1);
  return { first, last: addDays(next.toISOString().slice(0, 10), -1) };
}

export function eachDay(start: string, end: string): string[] {
  const out: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
  return out;
}

/** "08:30" -> 510 minutes since midnight. */
export function parseClock(hhmm: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m || +m[1]! > 47 || +m[2]! > 59) throw new RangeError(`Invalid clock time: ${hhmm}`);
  return +m[1]! * 60 + +m[2]!;
}

/**
 * Convert a UTC instant (ISO string or epoch ms) to minutes since 00:00 SAST of the
 * attendance date. Values above 1440 mean the shift crossed midnight but still belongs
 * to its start date (section 4.4).
 */
export function sastMinutesOnDate(instant: string | number, date: string): number {
  const ms = typeof instant === "number" ? instant : Date.parse(instant);
  if (Number.isNaN(ms)) throw new RangeError(`Invalid instant: ${instant}`);
  const midnightSastUtc = toUtcMs(date) - SAST_OFFSET_MINUTES * 60_000;
  return Math.floor((ms - midnightSastUtc) / 60_000);
}

/** Proof deadline = end of the following day, SAST (exclusive epoch ms). */
export function proofDeadlineMs(eventDate: string): number {
  return toUtcMs(addDays(eventDate, 2)) - SAST_OFFSET_MINUTES * 60_000;
}
