import {
  DEFAULT_CONFIG, sastMinutesOnDate, type DayRecord, type Employee, type PayrollConfig, type Role,
} from "attendance-payroll-engine";
import { eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { holidays, payrollMonths, type attendanceRecords, type employees } from "../db/schema";
import { DomainError } from "./errors";

export interface Actor {
  id: string | null; // null = the system itself (scheduled red-flag sweep)
  fullName: string;
  role: Role | "SYSTEM";
  employeeId?: string | null;
}
export const SYSTEM_ACTOR: Actor = { id: null, fullName: "System", role: "SYSTEM" };

export type AttendanceRow = typeof attendanceRecords.$inferSelect;
export type EmployeeRow = typeof employees.$inferSelect;
export interface Opts { now?: Date }
export const clock = (o?: Opts): Date => o?.now ?? new Date();

export function assertManager(actor: Actor): void {
  if (actor.role !== "MANAGER") throw new DomainError("FORBIDDEN", "Only Managers can do this (NFR-6).");
}
export function assertStaff(actor: Actor): void {
  if (!["MANAGER", "ADMINISTRATOR", "OWNER"].includes(actor.role))
    throw new DomainError("FORBIDDEN", "Not allowed to view this.");
}

/** Today's date in SAST (UTC+2, no DST). */
export const sastToday = (now: Date): string => new Date(now.getTime() + 120 * 60_000).toISOString().slice(0, 10);

export async function loadConfig(db: Db): Promise<PayrollConfig> {
  const rows = await db.select().from(holidays);
  return { ...DEFAULT_CONFIG, publicHolidays: rows.map((h) => h.date) };
}

export async function assertMonthEditable(db: Db, date: string): Promise<void> {
  const [row] = await db.select().from(payrollMonths).where(eq(payrollMonths.month, date.slice(0, 7)));
  if (row && (row.state === "LOCKED" || row.state === "EXPORTED"))
    throw new DomainError("MONTH_LOCKED", `Payroll month ${row.month} is ${row.state}; changes need an authorized reopen.`);
}

export const toEngineEmployee = (e: EmployeeRow): Employee => ({
  id: e.id,
  fullName: [e.firstName, e.middleName, e.surname].filter(Boolean).join(" "),
  monthlySalaryCents: e.monthlySalaryCents ?? undefined,
  shiftMinutes: e.shiftMinutes,
  employmentStart: e.employmentStart,
  employmentEnd: e.employmentEnd ?? undefined,
});

export const toEngineRecord = (r: AttendanceRow): DayRecord => ({
  date: r.date,
  dayType: r.dayType,
  status: r.status,
  timeInMinutes: r.timeInAt ? sastMinutesOnDate(r.timeInAt.getTime(), r.date) : undefined,
  timeOutMinutes: r.timeOutAt ? sastMinutesOnDate(r.timeOutAt.getTime(), r.date) : undefined,
  timeInSource: r.timeInSource ?? undefined,
  timeOutSource: r.timeOutSource ?? undefined,
  workflowState: r.workflowState,
  proofVerified: r.proofVerified,
  redFlagEvidenceVerified: r.redFlagEvidenceVerified,
  overtimeReasonProvided: !!r.overtimeReason?.trim(),
  overtimeProofVerified: r.overtimeProofVerified,
  leavePlanConfirmed: r.leavePlanConfirmed,
});

export const fullName = (e: EmployeeRow): string => [e.firstName, e.middleName, e.surname].filter(Boolean).join(" ");

/** Employee as shown to browsers: never includes the salary (visible only on the Employees page to Administrators/Owners). */
export type PublicEmployee = Omit<EmployeeRow, "monthlySalaryCents">;
export function publicEmployee(e: EmployeeRow): PublicEmployee {
  const { monthlySalaryCents: _salary, ...rest } = e;
  return rest;
}
