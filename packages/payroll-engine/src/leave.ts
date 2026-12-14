import { isWorkingDay } from "./calendar.js";
import { addDays, eachDay, monthBounds, monthOf } from "./dates.js";
import type { PayrollConfig } from "./types.js";

/**
 * FR-2.1: the monthly award is earned only for a FULL calendar month of employment and is
 * credited when the payroll month is locked. Hired 12 March -> no March award, first award
 * when April locks.
 */
export function leaveAwardForMonth(
  month: string,
  employmentStart: string,
  employmentEnd: string | undefined,
  config: PayrollConfig,
): number {
  const { first, last } = monthBounds(month);
  const fullMonth = employmentStart <= first && (employmentEnd === undefined || employmentEnd >= last);
  return fullMonth ? config.monthlyLeaveAwardDays : 0;
}

export interface LeavePlan {
  startDate: string;
  endDate: string;
  managerConfirmedAt?: string;
  employeeConfirmedAt?: string;
}

export interface LeaveValidation {
  ok: boolean;
  errors: string[];
  /** Working days the block would consume (rest days skipped, FR-2.3). */
  workingDays: string[];
}

/**
 * FR-2.2a, 2.3, 2.7. `balance` is the balance on the block's start date.
 * The whole balance must be taken in ONE consecutive block of working days; Sundays inside
 * the block are skipped; a public holiday anywhere in the block rejects it.
 */
export function validateLeaveBlock(plan: LeavePlan, balance: number, config: PayrollConfig): LeaveValidation {
  const errors: string[] = [];
  if (plan.endDate < plan.startDate) errors.push("END_BEFORE_START");
  if (balance <= 0) errors.push("NO_LEAVE_BALANCE");
  if (!plan.managerConfirmedAt) errors.push("MANAGER_CONFIRMATION_MISSING");
  if (!plan.employeeConfirmedAt) errors.push("EMPLOYEE_CONFIRMATION_MISSING");
  if (errors.includes("END_BEFORE_START")) return { ok: false, errors, workingDays: [] };

  const days = eachDay(plan.startDate, plan.endDate);
  if (days.some((d) => config.publicHolidays.includes(d))) errors.push("PUBLIC_HOLIDAY_IN_BLOCK");
  const workingDays = days.filter((d) => isWorkingDay(d, config));
  if (!isWorkingDay(plan.startDate, config) || !isWorkingDay(plan.endDate, config))
    errors.push("BLOCK_MUST_START_AND_END_ON_WORKING_DAYS");
  if (balance > 0 && workingDays.length !== balance) errors.push("BLOCK_MUST_EQUAL_FULL_BALANCE");
  return { ok: errors.length === 0, errors, workingDays };
}

/** Helper for planners: the end date of a block that consumes `balance` working days from `start`. */
export function blockEndForBalance(start: string, balance: number, config: PayrollConfig): string {
  let count = 0;
  let d = start;
  let last = start;
  for (let i = 0; i < 400 && count < balance; i++, d = addDays(d, 1)) {
    if (isWorkingDay(d, config)) {
      count++;
      last = d;
    }
  }
  return last;
}

/** FR-2.6: split a block into per-payroll-month working-day lists. */
export function splitBlockByMonth(workingDays: string[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const d of workingDays) (out[monthOf(d)] ??= []).push(d);
  return out;
}

/** FR-2.4: balance after a month: opening + award credited at lock - leave days taken. */
export function closingLeaveBalance(opening: number, awarded: number, daysTaken: number): number {
  const closing = opening + awarded - daysTaken;
  if (closing < 0) throw new RangeError("Leave taken exceeds balance (FR-2.7)");
  return closing;
}
