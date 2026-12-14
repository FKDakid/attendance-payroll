import { DEFAULT_CONFIG } from "attendance-payroll-engine";
import { previewRates } from "../lib/rates";
import { and, asc, eq, inArray, max, min } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { attendanceRecords, employees, leavePlans } from "../db/schema";
import { writeAudit } from "./audit";
import type { Actor, EmployeeRow } from "./common";
import { DomainError } from "./errors";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a valid date");
const bad = (m: string) => new DomainError("VALIDATION", m);

export const EmployeeInput = z.object({
  staffNumber: z.string().trim().min(1, "Staff number is required").max(30),
  firstName: z.string().trim().min(1, "First name is required").max(80),
  middleName: z.string().trim().max(80).nullish(),
  surname: z.string().trim().min(1, "Surname is required").max(80),
  department: z.string().trim().min(1, "Department is required").max(80),
  jobTitle: z.string().trim().min(1, "Job title is required").max(80),
  /** Integer cents (FR-3.7). E4,500.00 = 450000. */
  monthlySalaryCents: z.number().int("Salary must be a whole number of cents").min(100, "Salary must be at least E1.00").max(100_000_000, "Salary is unrealistically high"),
  /** 7.5, 8 or 9 hours (FR-3.6). */
  shiftMinutes: z.union([z.literal(450), z.literal(480), z.literal(540)], { errorMap: () => ({ message: "Shift must be 7.5, 8 or 9 hours" }) }),
  employmentStart: isoDate,
  employmentEnd: isoDate.nullish(),
});
export type EmployeeInput = z.infer<typeof EmployeeInput>;

function assertAdmin(actor: Actor) {
  if (!["MANAGER", "ADMINISTRATOR"].includes(actor.role)) throw new DomainError("FORBIDDEN", "Only a Manager or Administrator can register or change employees.");
}
function assertAdminOrOwner(actor: Actor) {
  if (!["MANAGER", "ADMINISTRATOR", "OWNER"].includes(actor.role)) throw new DomainError("FORBIDDEN", "Only a Manager, Administrator or Owner can see salaries.");
}

export { previewRates };
export type EmployeeWithRates = EmployeeRow & { rates: ReturnType<typeof previewRates> };

export async function listEmployees(db: Db, actor: Actor, opts: { includeInactive?: boolean } = {}): Promise<EmployeeWithRates[]> {
  assertAdminOrOwner(actor);
  const rows = await db.select().from(employees).orderBy(asc(employees.surname), asc(employees.firstName));
  return rows.filter((e) => opts.includeInactive || e.active).map((e) => {
    const salary = e.monthlySalaryCents ?? DEFAULT_CONFIG.baselineMonthlySalaryCents;
    return { ...e, monthlySalaryCents: salary, rates: previewRates(salary, e.shiftMinutes) };
  });
}

async function assertStaffNumberFree(db: Db, staffNumber: string, exceptId?: string) {
  const [dupe] = await db.select({ id: employees.id }).from(employees).where(eq(employees.staffNumber, staffNumber));
  if (dupe && dupe.id !== exceptId) throw bad(`Staff number ${staffNumber} is already used by another employee.`);
}

export async function createEmployee(db: Db, actor: Actor, raw: z.input<typeof EmployeeInput>): Promise<EmployeeRow> {
  assertAdmin(actor);
  const v = EmployeeInput.parse(raw);
  if (v.employmentEnd && v.employmentEnd < v.employmentStart) throw bad("The last day of employment is before the first day.");
  await assertStaffNumberFree(db, v.staffNumber);
  return db.transaction(async (tx0) => {
    const tx = tx0 as unknown as Db;
    const [row] = await tx.insert(employees).values({ ...v, middleName: v.middleName || null, employmentEnd: v.employmentEnd || null }).returning();
    await writeAudit(tx, actor, "EMPLOYEE_CREATED", "employee", row!.id, null, row);
    return row!;
  });
}

const PAY_FIELDS = ["monthlySalaryCents", "shiftMinutes"] as const;

/**
 * Edit an employee. Changing salary or shift length changes how pay is calculated, so it needs a reason.
 * It applies to payroll months that are not yet locked; step 6 freezes the figures of a month when it is locked.
 */
export async function updateEmployee(
  db: Db, actor: Actor, id: string,
  patch: Partial<z.input<typeof EmployeeInput>> & { active?: boolean }, reason?: string | null,
): Promise<EmployeeRow> {
  assertAdmin(actor);
  const [cur] = await db.select().from(employees).where(eq(employees.id, id));
  if (!cur) throw new DomainError("NOT_FOUND", "Employee not found.");
  const { active, ...rest } = patch;
  const merged = EmployeeInput.parse({
    staffNumber: cur.staffNumber, firstName: cur.firstName, middleName: cur.middleName, surname: cur.surname,
    department: cur.department, jobTitle: cur.jobTitle, monthlySalaryCents: cur.monthlySalaryCents ?? DEFAULT_CONFIG.baselineMonthlySalaryCents,
    shiftMinutes: cur.shiftMinutes, employmentStart: cur.employmentStart, employmentEnd: cur.employmentEnd, ...rest,
  });
  if (merged.employmentEnd && merged.employmentEnd < merged.employmentStart) throw bad("The last day of employment is before the first day.");
  if (merged.staffNumber !== cur.staffNumber) await assertStaffNumberFree(db, merged.staffNumber, id);

  const effectiveCur = { ...cur, monthlySalaryCents: cur.monthlySalaryCents ?? DEFAULT_CONFIG.baselineMonthlySalaryCents };
  const payChanged = PAY_FIELDS.some((f) => merged[f] !== effectiveCur[f]);
  if (payChanged && !reason?.trim()) throw new DomainError("REASON_REQUIRED", "A reason is required when changing salary or shift length.");

  // Dates must not contradict records that already exist.
  const [{ first, last }] = (await db.select({ first: min(attendanceRecords.date), last: max(attendanceRecords.date) }).from(attendanceRecords)
    .where(eq(attendanceRecords.employeeId, id))) as [{ first: string | null; last: string | null }];
  if (first && merged.employmentStart > first) throw bad(`Attendance already exists from ${first}; the start date cannot be later than that.`);
  if (last && merged.employmentEnd && merged.employmentEnd < last) throw bad(`Attendance is recorded up to ${last}; the last day of employment cannot be earlier.`);
  if (merged.employmentEnd) {
    const open = await db.select({ end: leavePlans.endDate }).from(leavePlans)
      .where(and(eq(leavePlans.employeeId, id), inArray(leavePlans.status, ["PLANNED", "CONFIRMED"])));
    if (open.some((p) => p.end > merged.employmentEnd!)) throw bad("A leave plan runs past this last day of employment. Cancel it first.");
  }

  return db.transaction(async (tx0) => {
    const tx = tx0 as unknown as Db;
    const [row] = await tx.update(employees).set({
      ...merged, middleName: merged.middleName || null, employmentEnd: merged.employmentEnd || null, ...(active === undefined ? {} : { active }),
    }).where(eq(employees.id, id)).returning();
    const action = active === false && cur.active ? "EMPLOYEE_DEACTIVATED" : active === true && !cur.active ? "EMPLOYEE_REACTIVATED"
      : payChanged ? "EMPLOYEE_PAY_CHANGED" : "EMPLOYEE_UPDATED";
    await writeAudit(tx, actor, action, "employee", id, cur, row, reason);
    return row!;
  });
}
