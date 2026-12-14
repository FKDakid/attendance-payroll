/** Wall-clock helpers. The whole system works in SAST (UTC+2, no daylight saving). */
const OFFSET = "+02:00";

export function addDaysStr(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** "08:30" on a date -> ISO instant with +02:00. nextDay is for shifts that cross midnight. */
export function toIso(date: string, hhmm: string, nextDay = false): string | null {
  if (!/^\d{2}:\d{2}$/.test(hhmm)) return null;
  return `${nextDay ? addDaysStr(date, 1) : date}T${hhmm}:00${OFFSET}`;
}

/** ISO instant -> SAST "HH:MM" and whether it is on the day after `date`. */
export function fromIso(iso: string | null | undefined, date: string): { hhmm: string; nextDay: boolean } {
  if (!iso) return { hhmm: "", nextDay: false };
  const sast = new Date(new Date(iso).getTime() + 120 * 60_000).toISOString();
  return { hhmm: sast.slice(11, 16), nextDay: sast.slice(0, 10) > date };
}

export function sastDateOf(iso: string): string {
  return new Date(new Date(iso).getTime() + 120 * 60_000).toISOString().slice(0, 10);
}
export function todaySast(): string { return sastDateOf(new Date().toISOString()); }

export const STATUS_LABEL: Record<string, string> = {
  PRESENT: "Present", LATE: "Late", HALF_DAY: "Half-Day", RED_FLAG: "Red Flag (Missing Clock-Off)",
  LEAVE: "Leave", EXCUSED_ABSENCE: "Excused Absence", UNEXCUSED_ABSENCE: "Unexcused Absence",
};
export const STATUS_STYLE: Record<string, string> = {
  PRESENT: "bg-emerald-50 text-emerald-800 ring-emerald-200",
  LATE: "bg-amber-50 text-amber-800 ring-amber-200",
  HALF_DAY: "bg-amber-50 text-amber-800 ring-amber-200",
  RED_FLAG: "bg-red-50 text-red-800 ring-red-300",
  LEAVE: "bg-sky-50 text-sky-800 ring-sky-200",
  EXCUSED_ABSENCE: "bg-sky-50 text-sky-800 ring-sky-200",
  UNEXCUSED_ABSENCE: "bg-red-50 text-red-800 ring-red-200",
};
export const FLOW_STYLE: Record<string, string> = {
  DRAFT: "bg-slate-100 text-slate-700 ring-slate-300",
  SUBMITTED: "bg-indigo-50 text-indigo-800 ring-indigo-200",
  VERIFIED: "bg-emerald-50 text-emerald-800 ring-emerald-200",
  MISSING: "bg-white text-slate-500 ring-slate-300",
};

export const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
