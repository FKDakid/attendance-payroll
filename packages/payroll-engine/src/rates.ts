import { dailyRateCents, hourlyRateUnits } from "./money.js";
import type { Employee, PayrollConfig } from "./types.js";

export interface Rates {
  shiftMinutes: number;
  dailyCents: number;
  /** 1e-4 E per hour */
  hourlyUnits: number;
  /** Shift window end in minutes since midnight (start + paid shift + lunch). 17:00 = 1020 */
  shiftEndMinutes: number;
}

export function ratesFor(employee: Employee, config: PayrollConfig): Rates {
  const shiftMinutes = employee.shiftMinutes ?? config.defaultShiftMinutes;
  const salary = employee.monthlySalaryCents ?? config.baselineMonthlySalaryCents;
  const dailyCents = dailyRateCents(salary, config.standardMonthlyDays);
  return {
    shiftMinutes,
    dailyCents,
    hourlyUnits: hourlyRateUnits(dailyCents, shiftMinutes),
    // FR-3.6: the shift window end moves with the shift length.
    shiftEndMinutes: config.shiftStartMinutes + shiftMinutes + config.lunchBreakMinutes,
  };
}
