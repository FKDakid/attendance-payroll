import {
  blockEndForBalance, eachDay, leaveAwardForMonth, monthOf, splitBlockByMonth, validateLeaveBlock,
} from "attendance-payroll-engine";
import { and, asc, desc, eq, gte, inArray, lte, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import {
  attendanceRecords, employees, leaveLedger, leavePlanDays, leavePlans,
} from "../db/schema";
import { writeAudit, writeVersion } from "./audit";
import {
  SYSTEM_ACTOR, assertManager, assertMonthEditable, assertStaff, clock, fullName, loadConfig, publicEmployee, sastToday,
  type Actor, type EmployeeRow, type Opts, type PublicEmployee,
} from "./common";
import { DomainError } from "./errors";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export type LeavePlanRow = typeof leavePlans.$inferSelect;
const bad = (msg: string, details?: unknown) => new DomainError("VALIDATION", msg, details);

const MESSAGES: Record<string, string> = {
  END_BEFORE_START: "The end date is before the start date.",
  NO_LEAVE_BALANCE: "There is no leave balance available (FR-2.7).",
  PUBLIC_HOLIDAY_IN_BLOCK: "A public holiday falls inside the block, so it cannot be approved (FR-2.3).",
  BLOCK_MUST_START_AND_END_ON_WORKING_DAYS: "The block must start and end on working days (not a Sunday or public holiday).",
  BLOCK_MUST_EQUAL_FULL_BALANCE:
    "The whole available balance must be taken as one consecutive block of working days; partial redemption is not allowed (FR-2.3).",
};
const sastMonth = (now: Date) => sastToday(now).slice(0, 7);

/* ------------------------------------------------------------------ */
/* Balances and awards                                                  */
/* ------------------------------------------------------------------ */
export interface LeaveBalance { balance: number; reserved: number; available: number }

/** balance = ledger total; reserved = days held by Planned/Confirmed blocks; available = what can still be planned. */
export async function getLeaveBalance(db: Db, employeeId: string): Promise<LeaveBalance> {
  const [{ total }] = (await db.select({ total: sql<number>`coalesce(sum(${leaveLedger.days}), 0)::int` })
    .from(leaveLedger).where(eq(leaveLedger.employeeId, employeeId))) as [{ total: number }];
  const [{ held }] = (await db.select({ held: sql<number>`coalesce(sum(${leavePlans.workingDays}), 0)::int` })
    .from(leavePlans).where(and(eq(leavePlans.employeeId, employeeId), inArray(leavePlans.status, ["PLANNED", "CONFIRMED"])))) as [{ held: number }];
  return { balance: total, reserved: held, available: total - held };
}

/**
 * FR-2.1: credits the monthly award for a COMPLETED month. Step 6 calls this when a month is locked;
 * it is idempotent (one award per employee per month), so calling it twice is harmless.
 */
export async function creditMonthlyAwards(
  db: Db, actor: Actor, month: string, opts?: Opts,
): Promise<{ credited: string[] }> {
  if (!["ADMINISTRATOR", "SYSTEM"].includes(actor.role)) throw new DomainError("FORBIDDEN", "Only an Administrator or the month-lock process can credit awards.");
  z.string().regex(/^\d{4}-\d{2}$/).parse(month);
  if (month >= sastMonth(clock(opts))) throw bad("Awards are credited only after the payroll month is complete.");
  const config = await loadConfig(db);
  const all = await db.select().from(employees);
  const credited: string[] = [];
  await db.transaction(async (tx0) => {
    const tx = tx0 as unknown as Db;
    for (const e of all) {
      const days = leaveAwardForMonth(month, e.employmentStart, e.employmentEnd ?? undefined, config);
      if (days <= 0) continue;
      const res = await tx.insert(leaveLedger)
        .values({ employeeId: e.id, kind: "AWARD", days, month, note: `Monthly leave award ${month}`, createdBy: actor.id, createdByName: actor.fullName })
        .onConflictDoNothing().returning();
      if (res.length) {
        credited.push(e.id);
        await writeAudit(tx, actor, "LEAVE_AWARD_CREDITED", "leave_ledger", res[0]!.id, null, res[0]);
      }
    }
  });
  return { credited };
}

/** Opening balance / correction for staff who already have accumulated leave when the system starts. */
export async function addLeaveAdjustment(
  db: Db, actor: Actor, input: { employeeId: string; days: number; note: string },
): Promise<LeaveBalance> {
  if (actor.role !== "ADMINISTRATOR") throw new DomainError("FORBIDDEN", "Only an Administrator can adjust leave balances.");
  const v = z.object({ employeeId: z.string().uuid(), days: z.number().int().refine((d) => d !== 0, "Days must not be 0"),
    note: z.string().trim().min(3, "A reason is required") }).parse(input);
  const bal = await getLeaveBalance(db, v.employeeId);
  if (bal.available + v.days < 0) throw bad("This adjustment would make the available balance negative.");
  await db.transaction(async (tx0) => {
    const tx = tx0 as unknown as Db;
    const [row] = await tx.insert(leaveLedger).values({ employeeId: v.employeeId, kind: "ADJUSTMENT", days: v.days, note: v.note,
      createdBy: actor.id, createdByName: actor.fullName }).returning();
    await writeAudit(tx, actor, "LEAVE_BALANCE_ADJUSTED", "leave_ledger", row!.id, null, row, v.note);
  });
  return getLeaveBalance(db, v.employeeId);
}

/* ------------------------------------------------------------------ */
/* Planning                                                             */
/* ------------------------------------------------------------------ */
const CreatePlan = z.object({ employeeId: z.string().uuid(), startDate: isoDate, endDate: isoDate });

async function validateBlock(db: Db, emp: EmployeeRow, startDate: string, endDate: string, balanceForBlock: number, confirmed: boolean) {
  const config = await loadConfig(db);
  const v = validateLeaveBlock(
    { startDate, endDate, managerConfirmedAt: confirmed ? "x" : "pending", employeeConfirmedAt: confirmed ? "x" : "pending" },
    balanceForBlock, config,
  );
  if (!v.ok) throw bad(v.errors.map((e) => MESSAGES[e] ?? e).join(" "), v.errors);
  if (startDate < emp.employmentStart || (emp.employmentEnd && endDate > emp.employmentEnd))
    throw bad("The block is outside the employee's employment period.");
  return v.workingDays;
}

export async function createLeavePlan(db: Db, actor: Actor, raw: z.input<typeof CreatePlan>, opts?: Opts): Promise<LeavePlanRow & { monthBreakdown: Record<string, string[]> }> {
  assertManager(actor);
  const input = CreatePlan.parse(raw);
  const now = clock(opts);
  const [emp] = await db.select().from(employees).where(eq(employees.id, input.employeeId));
  if (!emp || !emp.active) throw new DomainError("NOT_FOUND", "Active employee not found.");
  if (input.startDate <= sastToday(now)) throw bad("Leave must be planned in advance: the start date must be after today (FR-2.2a).");

  const { available } = await getLeaveBalance(db, emp.id);
  const workingDays = await validateBlock(db, emp, input.startDate, input.endDate, available, false);
  // Every payroll month the block touches must still be open (FR-2.6).
  for (const m of new Set(eachDay(input.startDate, input.endDate).map(monthOf))) await assertMonthEditable(db, `${m}-01`);

  const overlapping = await db.select({ id: leavePlans.id }).from(leavePlans).where(and(
    eq(leavePlans.employeeId, emp.id), inArray(leavePlans.status, ["PLANNED", "CONFIRMED"]),
    lte(leavePlans.startDate, input.endDate), gte(leavePlans.endDate, input.startDate)));
  if (overlapping.length) throw bad("This overlaps another leave plan for the employee.");
  const records = await db.select({ date: attendanceRecords.date }).from(attendanceRecords).where(and(
    eq(attendanceRecords.employeeId, emp.id), gte(attendanceRecords.date, input.startDate), lte(attendanceRecords.date, input.endDate)));
  if (records.length) throw bad(`Attendance is already recorded inside this block (${records.map((r) => r.date).join(", ")}).`);

  return db.transaction(async (tx0) => {
    const tx = tx0 as unknown as Db;
    const [plan] = await tx.insert(leavePlans).values({
      employeeId: emp.id, startDate: input.startDate, endDate: input.endDate, workingDays: workingDays.length,
      createdBy: actor.id, createdByName: actor.fullName,
    }).returning();
    await writeAudit(tx, actor, "LEAVE_PLAN_CREATED", "leave_plan", plan!.id, null, plan);
    return { ...plan!, monthBreakdown: splitBlockByMonth(workingDays) };
  });
}

/** Manager and employee each confirm once; the plan becomes CONFIRMED when both have (FR-2.2a). */
export async function confirmLeavePlan(db: Db, actor: Actor, planId: string, opts?: Opts): Promise<LeavePlanRow> {
  const now = clock(opts);
  const [plan] = await db.select().from(leavePlans).where(eq(leavePlans.id, planId));
  if (!plan) throw new DomainError("NOT_FOUND", "Leave plan not found.");
  const asManager = actor.role === "MANAGER";
  const asEmployee = actor.role === "EMPLOYEE" && actor.employeeId === plan.employeeId;
  if (!asManager && !asEmployee) throw new DomainError("FORBIDDEN", "Only a Manager or the employee concerned can confirm this plan.");
  if (plan.status !== "PLANNED") throw new DomainError("BAD_STATE", `This plan is ${plan.status.toLowerCase()}.`);
  if (plan.startDate <= sastToday(now)) throw new DomainError("BAD_STATE", "The start date has arrived; an unconfirmed plan can no longer be confirmed.");
  if (asManager ? plan.managerConfirmedAt : plan.employeeConfirmedAt) throw new DomainError("BAD_STATE", "You have already confirmed this plan.");

  // Re-check the rules at confirmation: balance, holidays or locked months may have changed since planning.
  const [emp] = await db.select().from(employees).where(eq(employees.id, plan.employeeId));
  const bal = await getLeaveBalance(db, plan.employeeId);
  await validateBlock(db, emp!, plan.startDate, plan.endDate, bal.available + plan.workingDays, false);
  for (const m of new Set(eachDay(plan.startDate, plan.endDate).map(monthOf))) await assertMonthEditable(db, `${m}-01`);

  return db.transaction(async (tx0) => {
    const tx = tx0 as unknown as Db;
    const mgrAt = asManager ? now : plan.managerConfirmedAt;
    const empAt = asEmployee ? now : plan.employeeConfirmedAt;
    const both = !!mgrAt && !!empAt;
    const [next] = await tx.update(leavePlans).set({
      ...(asManager ? { managerConfirmedAt: now, managerConfirmedBy: actor.id, managerConfirmedByName: actor.fullName } : {}),
      ...(asEmployee ? { employeeConfirmedAt: now, employeeConfirmedBy: actor.id } : {}),
      status: both ? "CONFIRMED" : "PLANNED",
    }).where(and(eq(leavePlans.id, plan.id), eq(leavePlans.status, "PLANNED"))).returning();
    if (!next) throw new DomainError("BAD_STATE", "The plan changed while confirming; please reload.");
    if (both) {
      const config = await loadConfig(tx);
      const days = validateLeaveBlock({ startDate: plan.startDate, endDate: plan.endDate, managerConfirmedAt: "x", employeeConfirmedAt: "x" }, plan.workingDays, config).workingDays;
      await tx.insert(leavePlanDays).values(days.map((date) => ({ planId: plan.id, employeeId: plan.employeeId, date })));
    }
    await writeAudit(tx, actor, both ? "LEAVE_PLAN_CONFIRMED" : asManager ? "LEAVE_PLAN_MANAGER_CONFIRMED" : "LEAVE_PLAN_EMPLOYEE_CONFIRMED",
      "leave_plan", plan.id, plan, next);
    return next;
  });
}

/** FR-2.6: once the block has started its date range is locked, so cancelling is only possible before day one. */
export async function cancelLeavePlan(db: Db, actor: Actor, planId: string, reason: string, opts?: Opts): Promise<LeavePlanRow> {
  assertManager(actor);
  const why = z.string().trim().min(3, "A reason is required").parse(reason);
  const [plan] = await db.select().from(leavePlans).where(eq(leavePlans.id, planId));
  if (!plan) throw new DomainError("NOT_FOUND", "Leave plan not found.");
  if (!["PLANNED", "CONFIRMED"].includes(plan.status)) throw new DomainError("BAD_STATE", `This plan is ${plan.status.toLowerCase()}.`);
  if (plan.startDate <= sastToday(clock(opts))) throw new DomainError("BAD_STATE", "The block has started, so its dates are locked (FR-2.6).");
  return db.transaction(async (tx0) => {
    const tx = tx0 as unknown as Db;
    await tx.delete(leavePlanDays).where(eq(leavePlanDays.planId, plan.id));
    const [next] = await tx.update(leavePlans).set({ status: "CANCELLED", cancelledAt: clock(opts), cancelReason: why })
      .where(eq(leavePlans.id, plan.id)).returning();
    await writeAudit(tx, actor, "LEAVE_PLAN_CANCELLED", "leave_plan", plan.id, plan, next, why);
    return next!;
  });
}

/* ------------------------------------------------------------------ */
/* Daily maintenance: expire, complete, create Leave records            */
/* ------------------------------------------------------------------ */
/**
 * Safe to run repeatedly (on register load and from the cron job):
 *  - an unconfirmed plan whose start date has arrived expires and frees its days;
 *  - a Draft LEAVE attendance record is created for each leave day that has arrived (so the register is complete);
 *  - when a block's last day has passed it is COMPLETED and the days are taken from the balance (FR-2.4).
 */
export async function runLeaveMaintenance(db: Db, opts?: Opts, actor: Actor = SYSTEM_ACTOR) {
  const now = clock(opts);
  const today = sastToday(now);
  const out = { expired: 0, recordsCreated: 0, completed: 0 };

  for (const p of await db.select().from(leavePlans).where(and(eq(leavePlans.status, "PLANNED"), lte(leavePlans.startDate, today)))) {
    await db.transaction(async (tx0) => {
      const tx = tx0 as unknown as Db;
      const [n] = await tx.update(leavePlans).set({ status: "EXPIRED" }).where(and(eq(leavePlans.id, p.id), eq(leavePlans.status, "PLANNED"))).returning();
      if (n) { await writeAudit(tx, actor, "LEAVE_PLAN_EXPIRED", "leave_plan", p.id, p, n, "Start date arrived without both confirmations"); out.expired++; }
    });
  }

  const due = await db.select().from(leavePlanDays).where(lte(leavePlanDays.date, today));
  for (const d of due) {
    const [exists] = await db.select({ id: attendanceRecords.id }).from(attendanceRecords)
      .where(and(eq(attendanceRecords.employeeId, d.employeeId), eq(attendanceRecords.date, d.date)));
    if (exists) continue;
    try { await assertMonthEditable(db, d.date); } catch { continue; }
    await db.transaction(async (tx0) => {
      const tx = tx0 as unknown as Db;
      const [row] = await tx.insert(attendanceRecords).values({
        employeeId: d.employeeId, date: d.date, dayType: "WORKING_DAY", status: "LEAVE", leavePlanConfirmed: true,
        workflowState: "DRAFT", version: 1, recordedByName: "System (confirmed leave plan)", serverReceivedAt: now,
      }).onConflictDoNothing().returning();
      if (!row) return;
      await writeVersion(tx, actor, row, "Created from confirmed leave plan");
      await writeAudit(tx, actor, "LEAVE_RECORD_CREATED", "attendance_record", row.id, null, row);
      out.recordsCreated++;
    });
  }

  for (const p of await db.select().from(leavePlans).where(and(eq(leavePlans.status, "CONFIRMED"), lte(leavePlans.endDate, addDay(today, -1))))) {
    await db.transaction(async (tx0) => {
      const tx = tx0 as unknown as Db;
      const [n] = await tx.update(leavePlans).set({ status: "COMPLETED" }).where(and(eq(leavePlans.id, p.id), eq(leavePlans.status, "CONFIRMED"))).returning();
      if (!n) return;
      const [led] = await tx.insert(leaveLedger).values({ employeeId: p.employeeId, kind: "TAKEN", days: -p.workingDays, month: monthOf(p.endDate),
        planId: p.id, note: `Leave block ${p.startDate} to ${p.endDate}`, createdBy: actor.id, createdByName: actor.fullName }).returning();
      await writeAudit(tx, actor, "LEAVE_BLOCK_COMPLETED", "leave_plan", p.id, p, { plan: n, ledger: led });
      out.completed++;
    });
  }
  return out;
}
const addDay = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/* ------------------------------------------------------------------ */
/* Reads                                                                */
/* ------------------------------------------------------------------ */
export interface LeaveLine {
  employee: PublicEmployee; name: string; balance: LeaveBalance;
  plans: (LeavePlanRow & { monthBreakdown: Record<string, string[]> })[];
}

/** Managers/admins/owners see everyone; an employee sees only their own (NFR-5). */
export async function getLeaveOverview(db: Db, actor: Actor): Promise<LeaveLine[]> {
  let staff: EmployeeRow[];
  if (actor.role === "EMPLOYEE") {
    if (!actor.employeeId) throw new DomainError("FORBIDDEN", "No employee profile is linked to this login.");
    staff = await db.select().from(employees).where(eq(employees.id, actor.employeeId));
  } else {
    assertStaff(actor);
    staff = await db.select().from(employees).where(eq(employees.active, true)).orderBy(asc(employees.surname), asc(employees.firstName));
  }
  const config = await loadConfig(db);
  const lines: LeaveLine[] = [];
  for (const e of staff) {
    const plans = await db.select().from(leavePlans)
      .where(and(eq(leavePlans.employeeId, e.id), ne(leavePlans.status, "CANCELLED"))).orderBy(desc(leavePlans.startDate));
    lines.push({
      employee: publicEmployee(e), name: fullName(e), balance: await getLeaveBalance(db, e.id),
      plans: plans.map((p) => ({
        ...p,
        monthBreakdown: splitBlockByMonth(validateLeaveBlock({ startDate: p.startDate, endDate: p.endDate, managerConfirmedAt: "x", employeeConfirmedAt: "x" }, p.workingDays, config).workingDays),
      })),
    });
  }
  return lines;
}

/** Helper for the planning form: the end date that uses up the whole available balance from a start date. */
export async function suggestLeaveEnd(db: Db, actor: Actor, employeeId: string, startDate: string): Promise<{ available: number; endDate: string | null }> {
  assertManager(actor);
  isoDate.parse(startDate);
  const { available } = await getLeaveBalance(db, employeeId);
  if (available <= 0) return { available, endDate: null };
  return { available, endDate: blockEndForBalance(startDate, available, await loadConfig(db)) };
}

