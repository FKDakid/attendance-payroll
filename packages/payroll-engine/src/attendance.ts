import { proofDeadlineMs, toUtcMs } from "./dates.js";
import { payForMinutes } from "./money.js";
import { ratesFor } from "./rates.js";
import type {
  AttendanceStatus,
  DayRecord,
  DayResult,
  Employee,
  PayLine,
  PayrollConfig,
} from "./types.js";

export interface DayContext {
  /** Evaluation instant (epoch ms). Defaults to "after everything", i.e. batch/lock evaluation. */
  asOfMs?: number;
  /** True when the payroll month is being locked: unresolved items turn into deductions. */
  monthLocked: boolean;
}

const WORKED_STATUSES: AttendanceStatus[] = ["PRESENT", "LATE", "HALF_DAY"];

/**
 * Applies the system-derived statuses (FR-1.5 Late, FR-1.3 Red Flag). Manager-set statuses
 * (Half-Day, Leave, Excused/Unexcused Absence) are kept as entered.
 */
export function resolveStatus(
  rec: DayRecord,
  employee: Employee,
  config: PayrollConfig,
  ctx: DayContext,
): AttendanceStatus {
  if (!["PRESENT", "LATE", "RED_FLAG"].includes(rec.status)) return rec.status;
  const { shiftEndMinutes } = ratesFor(employee, config);
  const hasIn = rec.timeInMinutes !== undefined;
  const hasOut = rec.timeOutMinutes !== undefined && (!hasIn || rec.timeOutMinutes > rec.timeInMinutes!);
  if (hasIn && !hasOut) {
    const redFlagAtMs = toUtcMs(rec.date) - 120 * 60_000 + shiftEndMinutes * 60_000;
    if (ctx.monthLocked || ctx.asOfMs === undefined || ctx.asOfMs >= redFlagAtMs) return "RED_FLAG";
    return rec.status === "RED_FLAG" ? "RED_FLAG" : "PRESENT";
  }
  if (hasIn && rec.timeInMinutes! > config.shiftStartMinutes + config.lateGraceMinutes) return "LATE";
  return "PRESENT";
}

const ceilHours = (minutes: number) => Math.ceil(minutes / 60);

export function calculateDay(
  rec: DayRecord,
  employee: Employee,
  config: PayrollConfig,
  ctx: DayContext = { monthLocked: false },
): DayResult {
  const rates = ratesFor(employee, config);
  const status = resolveStatus(rec, employee, config, ctx);
  const issues: string[] = [];
  const pending: string[] = [];
  const lines: PayLine[] = [];
  let provisional = 0;

  const isWorkingDay = rec.dayType === "WORKING_DAY";
  const hasIn = rec.timeInMinutes !== undefined;
  let hasOut = rec.timeOutMinutes !== undefined;
  if (hasIn && hasOut && rec.timeOutMinutes! <= rec.timeInMinutes!) {
    issues.push("TIME_OUT_NOT_AFTER_TIME_IN");
    hasOut = false;
  }
  const deadlinePassed =
    ctx.monthLocked || ctx.asOfMs === undefined || ctx.asOfMs >= proofDeadlineMs(rec.date);

  const deduct = (code: PayLine["code"], cents: number, minutes?: number) => {
    if (cents > 0) lines.push({ kind: "DEDUCTION", code, cents, minutes, date: rec.date });
  };
  const hourlyDeduction = (minutes: number) => payForMinutes(rates.hourlyUnits, minutes);

  // Minutes actually worked (FR 4.4): (out - in) - unpaid lunch.
  const workedMinutes =
    hasIn && hasOut ? Math.max(0, rec.timeOutMinutes! - rec.timeInMinutes! - config.lunchBreakMinutes) : 0;

  let regularMinutes = 0;
  let candidateOt = 0;

  switch (status) {
    case "PRESENT":
    case "LATE":
    case "HALF_DAY": {
      if (!hasIn || !hasOut) {
        issues.push("WORKED_STATUS_WITHOUT_CLOCK_TIMES");
        break;
      }
      if (!isWorkingDay) {
        // FR-1.7: every hour on a rest day / public holiday is candidate overtime.
        candidateOt = workedMinutes;
        break;
      }
      regularMinutes = Math.min(workedMinutes, rates.shiftMinutes);
      candidateOt = Math.max(0, rec.timeOutMinutes! - rates.shiftEndMinutes);

      if (status === "HALF_DAY") {
        if (!rec.proofVerified) {
          const short = Math.max(0, rates.shiftMinutes - regularMinutes);
          deduct("HALF_DAY_PRORATION", hourlyDeduction(short), short);
        } else regularMinutes = rates.shiftMinutes;
        break;
      }

      // Late: lost hours counted from 08:00, rounded up to the next full hour (FR-1.5).
      let lostMinutes = 0;
      if (status === "LATE") lostMinutes += ceilHours(rec.timeInMinutes! - config.shiftStartMinutes) * 60;
      // Early departure (assumption 1: same round-up rule, configurable).
      let earlyMinutes = 0;
      if (rec.timeOutMinutes! < rates.shiftEndMinutes) {
        const short = rates.shiftEndMinutes - rec.timeOutMinutes!;
        earlyMinutes = config.earlyDepartureProration === "ROUND_UP_HOUR" ? ceilHours(short) * 60 : short;
      }
      if (!rec.proofVerified) {
        const cap = rates.shiftMinutes;
        const late = Math.min(lostMinutes, cap);
        const early = Math.min(earlyMinutes, cap - late);
        if (late) deduct("LATE_PRORATION", hourlyDeduction(late), late);
        if (early) deduct("EARLY_DEPARTURE_PRORATION", hourlyDeduction(early), early);
      } else if (lostMinutes || earlyMinutes) {
        regularMinutes = rates.shiftMinutes; // valid proof: no proration (FR-1.5)
      }
      break;
    }

    case "RED_FLAG": {
      if (rec.redFlagEvidenceVerified) {
        // Full regular day credited, overtime is 0 (FR-1.3).
        regularMinutes = isWorkingDay ? rates.shiftMinutes : 0;
      } else if (isWorkingDay) {
        if (ctx.monthLocked) deduct("UNRESOLVED_RED_FLAG", rates.dailyCents);
        else {
          provisional += rates.dailyCents;
          pending.push("RED_FLAG_EVIDENCE_REQUIRED");
        }
      } else pending.push("RED_FLAG_EVIDENCE_REQUIRED");
      break;
    }

    case "LEAVE": {
      if (!rec.leavePlanConfirmed) {
        // FR-2.7 / 2.2a: unplanned leave is an Unexcused Absence.
        issues.push("LEAVE_WITHOUT_CONFIRMED_PLAN");
        if (isWorkingDay) deduct("LEAVE_WITHOUT_PLAN", rates.dailyCents);
      }
      break;
    }

    case "EXCUSED_ABSENCE": {
      if (!rec.proofVerified && isWorkingDay) {
        if (deadlinePassed) deduct("UNEXCUSED_ABSENCE", rates.dailyCents);
        else {
          provisional += rates.dailyCents;
          pending.push("ABSENCE_PROOF_REQUIRED");
        }
      }
      break;
    }

    case "UNEXCUSED_ABSENCE":
      // Never converted into leave, whatever the balance (FR-1.4). Public holidays are paid, not absences.
      if (isWorkingDay) deduct("UNEXCUSED_ABSENCE", rates.dailyCents);
      break;
  }

  // Overtime (FR-3.2 / 3.4). Red Flag days never generate overtime.
  let verifiedOt = 0;
  let rejectedOt = 0;
  const inc = Math.max(1, config.overtimeIncrementMinutes);
  candidateOt = Math.floor(candidateOt / inc) * inc;
  if (candidateOt > 0 && WORKED_STATUSES.includes(status)) {
    if (rec.overtimeReasonProvided && rec.overtimeProofVerified) verifiedOt = candidateOt;
    else {
      rejectedOt = candidateOt;
      pending.push("OVERTIME_PROOF_REQUIRED");
    }
  }
  const multiplier =
    rec.dayType === "WORKING_DAY"
      ? config.overtimeMultiplierNormalMilli
      : config.overtimeMultiplierRestHolidayMilli;
  if (verifiedOt > 0)
    lines.push({
      kind: "OVERTIME",
      code: "OVERTIME",
      cents: payForMinutes(rates.hourlyUnits, verifiedOt, multiplier),
      minutes: verifiedOt,
      date: rec.date,
    });

  const sum = (k: PayLine["kind"]) => lines.filter((l) => l.kind === k).reduce((a, l) => a + l.cents, 0);
  return {
    date: rec.date,
    dayType: rec.dayType,
    effectiveStatus: status,
    regularMinutes,
    candidateOvertimeMinutes: candidateOt,
    verifiedOvertimeMinutes: verifiedOt,
    rejectedOvertimeMinutes: rejectedOt,
    overtimeMultiplierMilli: multiplier,
    lines,
    deductionCents: sum("DEDUCTION"),
    overtimePayCents: sum("OVERTIME"),
    provisionalDeductionCents: provisional,
    issues,
    pending,
  };
}
