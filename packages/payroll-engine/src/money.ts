/**
 * Money helpers (FR-3.7 to FR-3.9).
 * All money is integer cents. Hourly rates are held in "rate units" of 1/10,000 of a
 * Lilangeni (4 decimal places), so E17.5000 = 175000 units.
 */

/** Half-up integer division for non-negative integers: round(n / d). */
export function roundHalfUp(n: number, d: number): number {
  if (d <= 0) throw new RangeError("divisor must be positive");
  if (n < 0) return -roundHalfUp(-n, d);
  return Math.floor((2 * n + d) / (2 * d));
}

export function dailyRateCents(monthlySalaryCents: number, divisor: number): number {
  return roundHalfUp(monthlySalaryCents, divisor);
}

/** Hourly rate in 1e-4 E units: daily rate / shift hours, 4 d.p. (FR-3.8). */
export function hourlyRateUnits(dailyCents: number, shiftMinutes: number): number {
  return roundHalfUp(dailyCents * 100 * 60, shiftMinutes);
}

/**
 * Pay for `minutes` at `rateUnits` per hour times a multiplier (given in thousandths,
 * 1500 = 1.5x). Rounded half-up to the cent ONCE (FR-3.9).
 */
export function payForMinutes(rateUnits: number, minutes: number, multiplierMilli = 1000): number {
  return roundHalfUp(rateUnits * minutes * multiplierMilli, 60 * 100 * 1000);
}

export function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}E${whole}.${(abs % 100).toString().padStart(2, "0")}`;
}
