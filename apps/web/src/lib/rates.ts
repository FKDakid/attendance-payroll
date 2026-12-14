import { DEFAULT_CONFIG, payForMinutes, ratesFor } from "attendance-payroll-engine";

/** What this person earns per day / hour / overtime hour, exactly as payroll calculates it (section 3.2). Safe to use in the browser. */
export function previewRates(monthlySalaryCents: number, shiftMinutes: number) {
  const r = ratesFor({ id: "preview", fullName: "", employmentStart: "2000-01-01", monthlySalaryCents, shiftMinutes }, DEFAULT_CONFIG);
  return {
    dailyCents: r.dailyCents,
    /** 4 decimal places of a Lilangeni, e.g. 175000 = E17.5000 */
    hourlyUnits: r.hourlyUnits,
    overtimeNormalHourCents: payForMinutes(r.hourlyUnits, 60, DEFAULT_CONFIG.overtimeMultiplierNormalMilli),
    overtimeRestHolidayHourCents: payForMinutes(r.hourlyUnits, 60, DEFAULT_CONFIG.overtimeMultiplierRestHolidayMilli),
    shiftEnd: `${String(Math.floor(r.shiftEndMinutes / 60)).padStart(2, "0")}:${String(r.shiftEndMinutes % 60).padStart(2, "0")}`,
  };
}

/** "4,500.50", "E4500", "4 500" -> 450050 cents, or null if it is not a valid amount. */
export function parseRand(text: string): number | null {
  const t = text.replace(/[\sE,]/gi, "");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}
export const formatHourly = (units: number) => `E${(units / 10_000).toFixed(4)}`;
