import { eachDay, monthBounds } from "./dates.js";
import { classifyDay } from "./calendar.js";
import { calculateDay } from "./attendance.js";
import { leaveAwardForMonth } from "./leave.js";
import { roundHalfUp } from "./money.js";
import type { DayResult, Employee, MonthState, PayLine, PayrollConfig, DayRecord, Role } from "./types.js";

/* ---------------- Month workflow (section 7, FR-4.0) ---------------- */

export interface Actor {
  id: string;
  fullName: string;
  role: Role;
}

export interface MonthAuditEntry {
  month: string;
  action: "TRANSITION" | "REOPEN";
  from: MonthState;
  to: MonthState;
  actor: Actor;
  at: string;
  reason?: string;
}

const FORWARD: Record<MonthState, MonthState | undefined> = {
  OPEN: "REVIEW",
  REVIEW: "LOCKED",
  LOCKED: "EXPORTED",
  EXPORTED: undefined,
};
const REOPEN_ROLES: Role[] = ["ADMINISTRATOR", "OWNER"];
const ADVANCE_ROLES: Role[] = ["MANAGER", "ADMINISTRATOR", "OWNER"];

/** Moves a payroll month. Returns the new state plus the audit entry to append (NFR-10). */
export function transitionMonth(
  month: string,
  from: MonthState,
  to: MonthState,
  actor: Actor,
  nowIso: string,
  reason?: string,
): { state: MonthState; audit: MonthAuditEntry } {
  const reopening = (from === "LOCKED" || from === "EXPORTED") && (to === "REVIEW" || to === "OPEN");
  if (reopening) {
    if (!REOPEN_ROLES.includes(actor.role)) throw new Error("NOT_AUTHORIZED_TO_REOPEN");
    if (!reason?.trim()) throw new Error("REOPEN_REASON_REQUIRED");
    return { state: to, audit: { month, action: "REOPEN", from, to, actor, at: nowIso, reason } };
  }
  if (from === "REVIEW" && to === "OPEN") {
    if (!ADVANCE_ROLES.includes(actor.role)) throw new Error("NOT_AUTHORIZED");
    return { state: to, audit: { month, action: "TRANSITION", from, to, actor, at: nowIso, reason } };
  }
  if (FORWARD[from] !== to) throw new Error(`ILLEGAL_TRANSITION ${from} -> ${to}`);
  if (!ADVANCE_ROLES.includes(actor.role)) throw new Error("NOT_AUTHORIZED");
  return { state: to, audit: { month, action: "TRANSITION", from, to, actor, at: nowIso, reason } };
}

/** Records may only be edited in the normal workflow while the month is Open or Review. */
export const monthAllowsEdits = (state: MonthState): boolean => state === "OPEN" || state === "REVIEW";

/* ---------------- Monthly calculation (sections 6.2 and 8) ---------------- */

export interface MonthInput {
  employee: Employee;
  /** 'YYYY-MM' */
  month: string;
  records: DayRecord[];
  config: PayrollConfig;
  /** Applying the lock turns unresolved Red Flags / unproven absences into deductions. */
  monthLocked: boolean;
  asOfMs?: number;
  openingLeaveBalance: number;
}

export interface MonthSummary {
  employeeId: string;
  fullName: string;
  month: string;
  regularDaysWorked: number;
  redFlagDaysResolved: number;
  redFlagDaysUnresolved: number;
  lateDays: number;
  halfDays: number;
  leaveDaysTaken: number;
  excusedAbsences: number;
  /** Excused absences whose proof is not yet verified. */
  excusedAbsencesUnproven: number;
  unexcusedAbsences: number;
  totalRegularMinutes: number;
  verifiedOvertimeMinutes: number;
  rejectedOvertimeMinutes: number;
  calendarWorkingDays: number;
  standardDays: number;
  baseEarningsCents: number;
  deductionsCents: number;
  verifiedOvertimePayCents: number;
  /** FR-4.2: (Base - Deductions) + Verified Overtime. Gross; statutory deductions come later (FR-4.4). */
  grossPayoutCents: number;
  /** Preview only: extra deductions if nothing more is resolved before lock. */
  provisionalDeductionsCents: number;
  leaveAwarded: number;
  /** Award is only credited when the month is locked. */
  projectedLeaveAward: number;
  closingLeaveBalance: number;
  lines: PayLine[];
  days: DayResult[];
  /** Working days with no Verified record. They do not feed payroll (section 4.3). */
  datesWithoutVerifiedRecord: string[];
  issues: { date: string; issue: string }[];
}

/** FR-3.10: base pay for the employment window inside the month. */
export function baseEarningsCents(
  employee: Employee,
  month: string,
  config: PayrollConfig,
): { cents: number; scheduledDays: number } {
  const { first, last } = monthBounds(month);
  const salary = employee.monthlySalaryCents ?? config.baselineMonthlySalaryCents;
  const start = employee.employmentStart > first ? employee.employmentStart : first;
  const end = employee.employmentEnd && employee.employmentEnd < last ? employee.employmentEnd : last;
  if (end < start) return { cents: 0, scheduledDays: 0 };
  if (start === first && end === last) return { cents: salary, scheduledDays: config.standardMonthlyDays };
  // Partial month: daily rate x scheduled days (rest days excluded, paid holidays included), capped at salary.
  const scheduled = eachDay(start, end).filter((d) => classifyDay(d, config) !== "REST_DAY").length;
  const daily = roundHalfUp(salary, config.standardMonthlyDays);
  return { cents: Math.min(salary, daily * scheduled), scheduledDays: scheduled };
}

export function calculateMonth(input: MonthInput): MonthSummary {
  const { employee, month, config } = input;
  const { first, last } = monthBounds(month);
  const seen = new Set<string>();
  const issues: { date: string; issue: string }[] = [];

  const verified = input.records.filter((r) => {
    if (r.date < first || r.date > last) throw new RangeError(`Record ${r.date} is outside ${month}`);
    if (seen.has(r.date)) throw new Error(`Duplicate record for ${r.date}`);
    seen.add(r.date);
    return r.workflowState === "VERIFIED"; // only Verified records count toward payroll
  });

  const days = verified
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((r) => calculateDay(r, employee, config, { asOfMs: input.asOfMs, monthLocked: input.monthLocked }));
  for (const d of days) for (const i of d.issues) issues.push({ date: d.date, issue: i });

  const verifiedDates = new Set(verified.map((r) => r.date));
  const employed = eachDay(first, last).filter(
    (d) => d >= employee.employmentStart && (!employee.employmentEnd || d <= employee.employmentEnd),
  );
  const datesWithoutVerifiedRecord = employed.filter(
    (d) => classifyDay(d, config) === "WORKING_DAY" && !verifiedDates.has(d),
  );

  const lines = days.flatMap((d) => d.lines);
  const sum = (k: PayLine["kind"]) => lines.filter((l) => l.kind === k).reduce((a, l) => a + l.cents, 0);
  const base = baseEarningsCents(employee, month, config);
  const deductions = sum("DEDUCTION");
  const overtime = sum("OVERTIME");

  const onWorkingDay = (d: DayResult) => d.dayType === "WORKING_DAY";
  const count = (f: (d: DayResult) => boolean) => days.filter(f).length;
  const leaveDaysTaken = count((d) => d.effectiveStatus === "LEAVE" && onWorkingDay(d) && !d.issues.length);
  const projectedAward = leaveAwardForMonth(month, employee.employmentStart, employee.employmentEnd, config);
  const awarded = input.monthLocked ? projectedAward : 0;

  return {
    employeeId: employee.id,
    fullName: employee.fullName,
    month,
    regularDaysWorked: count(
      (d) =>
        onWorkingDay(d) &&
        (["PRESENT", "LATE"].includes(d.effectiveStatus) ||
          (d.effectiveStatus === "RED_FLAG" && d.regularMinutes > 0)),
    ),
    redFlagDaysResolved: count((d) => d.effectiveStatus === "RED_FLAG" && d.regularMinutes > 0),
    redFlagDaysUnresolved: count((d) => d.effectiveStatus === "RED_FLAG" && d.regularMinutes === 0),
    lateDays: count((d) => d.effectiveStatus === "LATE"),
    halfDays: count((d) => d.effectiveStatus === "HALF_DAY"),
    leaveDaysTaken,
    excusedAbsences: count(
      (d) => d.effectiveStatus === "EXCUSED_ABSENCE" && !d.lines.some((l) => l.code === "UNEXCUSED_ABSENCE"),
    ),
    excusedAbsencesUnproven: count((d) => d.pending.includes("ABSENCE_PROOF_REQUIRED")),
    unexcusedAbsences: count(
      (d) => d.lines.some((l) => l.code === "UNEXCUSED_ABSENCE" || l.code === "LEAVE_WITHOUT_PLAN"),
    ),
    totalRegularMinutes: days.reduce((a, d) => a + d.regularMinutes, 0),
    verifiedOvertimeMinutes: days.reduce((a, d) => a + d.verifiedOvertimeMinutes, 0),
    rejectedOvertimeMinutes: days.reduce((a, d) => a + d.rejectedOvertimeMinutes, 0),
    calendarWorkingDays: eachDay(first, last).filter((d) => classifyDay(d, config) !== "REST_DAY").length,
    standardDays: config.standardMonthlyDays,
    baseEarningsCents: base.cents,
    deductionsCents: deductions,
    verifiedOvertimePayCents: overtime,
    // Gross can never go below zero from deductions alone.
    grossPayoutCents: Math.max(0, base.cents - deductions) + overtime,
    provisionalDeductionsCents: days.reduce((a, d) => a + d.provisionalDeductionCents, 0),
    leaveAwarded: awarded,
    projectedLeaveAward: projectedAward,
    closingLeaveBalance: input.openingLeaveBalance + awarded - leaveDaysTaken,
    lines,
    days,
    datesWithoutVerifiedRecord,
    issues,
  };
}
