export type DayType = "WORKING_DAY" | "REST_DAY" | "PUBLIC_HOLIDAY";

export type AttendanceStatus =
  | "PRESENT"
  | "LATE"
  | "HALF_DAY"
  | "RED_FLAG"
  | "LEAVE"
  | "EXCUSED_ABSENCE"
  | "UNEXCUSED_ABSENCE";

export type WorkflowState = "DRAFT" | "SUBMITTED" | "VERIFIED";
export type ClockSource = "MANAGER" | "SELF" | "DEVICE";
export type MonthState = "OPEN" | "REVIEW" | "LOCKED" | "EXPORTED";
export type Role = "MANAGER" | "EMPLOYEE" | "ADMINISTRATOR" | "OWNER";

export interface PayrollConfig {
  /** E3,500.00 = 350000 */
  baselineMonthlySalaryCents: number;
  /** Fixed divisor (25). */
  standardMonthlyDays: number;
  monthlyLeaveAwardDays: number;
  /** Minutes since midnight. 08:00 = 480 */
  shiftStartMinutes: number;
  lunchBreakMinutes: number;
  /** Default paid shift length in minutes (480). Per employee: 450, 480 or 540. */
  defaultShiftMinutes: number;
  lateGraceMinutes: number;
  /** Multipliers in thousandths: 1500 = 1.5x */
  overtimeMultiplierNormalMilli: number;
  overtimeMultiplierRestHolidayMilli: number;
  /** Smallest overtime increment in minutes (rounded down). Default 1. */
  overtimeIncrementMinutes: number;
  /** ROUND_UP_HOUR follows the late rule (assumption 1 in section 11). ACTUAL prorates exact minutes. */
  earlyDepartureProration: "ROUND_UP_HOUR" | "ACTUAL";
  /** 0 = Sunday. Rest days are not working days. */
  restDays: number[];
  /** 'YYYY-MM-DD' list from the administrator's holiday calendar (FR-1.6). */
  publicHolidays: string[];
}

export const DEFAULT_CONFIG: PayrollConfig = {
  baselineMonthlySalaryCents: 350_000,
  standardMonthlyDays: 25,
  monthlyLeaveAwardDays: 1,
  shiftStartMinutes: 8 * 60,
  lunchBreakMinutes: 60,
  defaultShiftMinutes: 8 * 60,
  lateGraceMinutes: 30,
  overtimeMultiplierNormalMilli: 1500,
  overtimeMultiplierRestHolidayMilli: 2000,
  overtimeIncrementMinutes: 1,
  earlyDepartureProration: "ROUND_UP_HOUR",
  restDays: [0],
  publicHolidays: [],
};

export interface Employee {
  id: string;
  fullName: string;
  /** Overrides the baseline salary if set. */
  monthlySalaryCents?: number;
  /** 450, 480 or 540. Falls back to config default. */
  shiftMinutes?: number;
  /** First day of employment, 'YYYY-MM-DD'. */
  employmentStart: string;
  /** Last day of employment, inclusive. */
  employmentEnd?: string;
}

export interface DayRecord {
  date: string;
  dayType: DayType;
  /** Manager-entered. PRESENT / LATE / RED_FLAG are re-derived from the clock times. */
  status: AttendanceStatus;
  /** Minutes since 00:00 SAST of `date`; may exceed 1440 for shifts crossing midnight. */
  timeInMinutes?: number;
  timeOutMinutes?: number;
  timeInSource?: ClockSource;
  timeOutSource?: ClockSource;
  workflowState: WorkflowState;
  /** Absence / late / early-departure / half-day proof verified by a manager. */
  proofVerified?: boolean;
  /** Red Flag evidence verified by a manager (FR-1.3). */
  redFlagEvidenceVerified?: boolean;
  /** FR-3.2: both must be true for overtime to count. */
  overtimeReasonProvided?: boolean;
  overtimeProofVerified?: boolean;
  /** FR-2.2a / FR-2.7: a leave plan confirmed by both manager and employee exists for this date. */
  leavePlanConfirmed?: boolean;
}

export interface PayLine {
  kind: "DEDUCTION" | "OVERTIME";
  code:
    | "UNEXCUSED_ABSENCE"
    | "UNRESOLVED_RED_FLAG"
    | "LATE_PRORATION"
    | "EARLY_DEPARTURE_PRORATION"
    | "HALF_DAY_PRORATION"
    | "LEAVE_WITHOUT_PLAN"
    | "OVERTIME";
  /** Always a positive amount; `kind` says whether it adds or subtracts. */
  cents: number;
  minutes?: number;
  date: string;
}

export interface DayResult {
  date: string;
  dayType: DayType;
  effectiveStatus: AttendanceStatus;
  regularMinutes: number;
  candidateOvertimeMinutes: number;
  verifiedOvertimeMinutes: number;
  rejectedOvertimeMinutes: number;
  overtimeMultiplierMilli: number;
  lines: PayLine[];
  deductionCents: number;
  overtimePayCents: number;
  /** Deduction that WILL apply if nothing is resolved before lock (preview only). */
  provisionalDeductionCents: number;
  issues: string[];
  pending: string[];
}
