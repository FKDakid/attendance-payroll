import {
  calculateMonth, monthBounds, transitionMonth, type MonthState, type MonthSummary, type Role,
} from "attendance-payroll-engine";
import { and, asc, desc, eq, gte, inArray, lte, ne, or, isNull, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { attendanceRecords, employees, leaveLedger, payrollMonths, payrollSnapshots } from "../db/schema";
import { writeAudit } from "./audit";
import {
  SYSTEM_ACTOR, assertStaff, clock, loadConfig, sastToday, toEngineEmployee, toEngineRecord, type Actor, type Opts,
} from "./common";
import { DomainError } from "./errors";
import { creditMonthlyAwards, getLeaveBalance } from "./leave-service";

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const checkMonth = (m: string) => { if (!MONTH_RE.test(m)) throw new DomainError("VALIDATION", "Month must look like 2026-03."); return m; };
const MONEY_ROLES: (Actor["role"])[] = ["ADMINISTRATOR", "OWNER"];
export const canSeeMoney = (a: Actor) => MONEY_ROLES.includes(a.role);

export interface MonthRow {
  employeeId: string; staffNumber: string; summary: MonthSummary; salaryCents: number | null;
}
export interface MonthOverview {
  month: string; state: MonthState; lockSeq: number; frozen: boolean; complete: boolean;
  rows: MonthRow[];
  /** Why the month cannot be locked yet (empty = ready). */
  blockers: string[];
  /** Not blocking, but worth a look before locking. */
  warnings: string[];
  totals: { grossCents: number; deductionsCents: number; overtimeCents: number; baseCents: number } | null;
}

/** Money is visible only to Administrators and Owners; Managers see counts and hours. */
function redact(actor: Actor, s: MonthSummary): MonthSummary {
  if (canSeeMoney(actor)) return s;
  return { ...s, baseEarningsCents: 0, deductionsCents: 0, verifiedOvertimePayCents: 0, grossPayoutCents: 0, provisionalDeductionsCents: 0,
    lines: [], days: s.days.map((d) => ({ ...d, lines: [], deductionCents: 0, overtimePayCents: 0, provisionalDeductionCents: 0 })) };
}

async function monthState(db: Db, month: string) {
  const [row] = await db.select().from(payrollMonths).where(eq(payrollMonths.month, month));
  return { state: (row?.state ?? "OPEN") as MonthState, lockSeq: row?.lockSeq ?? 0 };
}

async function employedIn(db: Db, month: string) {
  const { first, last } = monthBounds(month);
  return db.select().from(employees)
    .where(and(lte(employees.employmentStart, last), or(isNull(employees.employmentEnd), gte(employees.employmentEnd, first))))
    .orderBy(asc(employees.staffNumber));
}

async function computeLive(db: Db, month: string, locked: boolean, opts?: Opts) {
  const { first, last } = monthBounds(month);
  const config = await loadConfig(db);
  const emps = await employedIn(db, month);
  const recs = emps.length ? await db.select().from(attendanceRecords)
    .where(and(inArray(attendanceRecords.employeeId, emps.map((e) => e.id)), gte(attendanceRecords.date, first), lte(attendanceRecords.date, last))) : [];
  const rows: (MonthRow & { nonVerified: number })[] = [];
  for (const e of emps) {
    const mine = recs.filter((r) => r.employeeId === e.id);
    const summary = calculateMonth({
      employee: toEngineEmployee(e), month, records: mine.map(toEngineRecord), config, monthLocked: locked,
      asOfMs: clock(opts).getTime(), openingLeaveBalance: 0,
    });
    rows.push({ employeeId: e.id, staffNumber: e.staffNumber, salaryCents: e.monthlySalaryCents ?? config.baselineMonthlySalaryCents, summary,
      nonVerified: mine.filter((r) => r.workflowState !== "VERIFIED").length });
  }
  return rows;
}

const totalsOf = (rows: MonthRow[]) => ({
  grossCents: rows.reduce((a, r) => a + r.summary.grossPayoutCents, 0),
  deductionsCents: rows.reduce((a, r) => a + r.summary.deductionsCents, 0),
  overtimeCents: rows.reduce((a, r) => a + r.summary.verifiedOvertimePayCents, 0),
  baseCents: rows.reduce((a, r) => a + r.summary.baseEarningsCents, 0),
});

/** FR-4.1: the monthly register and payroll summary. Locked months come from the frozen snapshot, never recalculated. */
export async function getMonthOverview(db: Db, actor: Actor, month: string, opts?: Opts): Promise<MonthOverview> {
  assertStaff(actor);
  checkMonth(month);
  const { state, lockSeq } = await monthState(db, month);
  const complete = sastToday(clock(opts)) > monthBounds(month).last;
  const frozen = state === "LOCKED" || state === "EXPORTED";
  let rows: MonthRow[];
  let blockers: string[] = [];
  const warnings: string[] = [];
  if (frozen) {
    const snaps = await db.select().from(payrollSnapshots)
      .where(and(eq(payrollSnapshots.month, month), eq(payrollSnapshots.lockSeq, lockSeq))).orderBy(asc(payrollSnapshots.staffNumber));
    rows = snaps.map((s) => ({ employeeId: s.employeeId, staffNumber: s.staffNumber, salaryCents: s.monthlySalaryCents, summary: s.summary as MonthSummary }));
  } else {
    const live = await computeLive(db, month, false, opts);
    const balances = new Map<string, number>();
    for (const r of live) balances.set(r.employeeId, (await getLeaveBalance(db, r.employeeId)).balance);
    rows = live.map((r) => ({ employeeId: r.employeeId, staffNumber: r.staffNumber, salaryCents: r.salaryCents,
      summary: { ...r.summary, closingLeaveBalance: (balances.get(r.employeeId) ?? 0) + r.summary.projectedLeaveAward } }));
    if (!complete) blockers.push("The month has not ended yet.");
    const pending = live.reduce((a, r) => a + r.nonVerified, 0);
    if (pending > 0) blockers.push(`${pending} attendance record(s) are not verified yet.`);
  }
  const missing = rows.filter((r) => r.summary.datesWithoutVerifiedRecord.length > 0);
  if (missing.length) warnings.push(`${missing.length} employee(s) have working days with no verified record (${missing.reduce((a, r) => a + r.summary.datesWithoutVerifiedRecord.length, 0)} days). Those days are not deducted or paid extra, so check the register is complete.`);
  const out = rows.map((r) => ({ ...r, salaryCents: canSeeMoney(actor) ? r.salaryCents : null, summary: redact(actor, r.summary) }));
  return { month, state, lockSeq, frozen, complete, rows: out, blockers, warnings, totals: canSeeMoney(actor) ? totalsOf(rows) : null };
}

export async function listMonths(db: Db, actor: Actor, opts?: Opts): Promise<{ month: string; state: MonthState }[]> {
  assertStaff(actor);
  const now = sastToday(clock(opts)).slice(0, 7);
  const saved = new Map((await db.select().from(payrollMonths)).map((m) => [m.month, m.state as MonthState]));
  const out: { month: string; state: MonthState }[] = [];
  let [y, m] = now.split("-").map(Number) as [number, number];
  for (let i = 0; i < 12; i++) {
    const key = `${y}-${String(m).padStart(2, "0")}`;
    out.push({ month: key, state: saved.get(key) ?? "OPEN" });
    m--; if (m === 0) { m = 12; y--; }
  }
  return out;
}

export async function advanceMonth(
  db: Db, actor: Actor, month: string, to: MonthState, reason?: string | null, opts?: Opts,
): Promise<MonthOverview> {
  assertStaff(actor);
  checkMonth(month);
  if (to === "EXPORTED") throw new DomainError("BAD_STATE", "A month becomes Exported when the payroll file is downloaded.");
  const now = clock(opts);
  const { state: from, lockSeq } = await monthState(db, month);
  let result;
  try {
    result = transitionMonth(month, from, to, { id: actor.id ?? "system", fullName: actor.fullName, role: actor.role as Role }, now.toISOString(), reason ?? undefined);
  } catch (e) {
    const m = (e as Error).message;
    if (m.startsWith("REOPEN_REASON")) throw new DomainError("REASON_REQUIRED", "Reopening a locked month needs a reason.");
    if (m.startsWith("NOT_AUTHORIZED")) throw new DomainError("FORBIDDEN", from === "LOCKED" || from === "EXPORTED" ? "Only an Administrator or Owner can reopen a locked month." : "You are not allowed to move the month.");
    throw new DomainError("BAD_STATE", `A month cannot move from ${from} to ${to}.`);
  }

  if (to === "LOCKED") {
    const complete = sastToday(now) > monthBounds(month).last;
    if (!complete) throw new DomainError("INCOMPLETE_REGISTER", "A month can only be locked after its last day.");
    const live = await computeLive(db, month, true, opts);
    const pending = live.reduce((a, r) => a + r.nonVerified, 0);
    if (pending > 0) throw new DomainError("INCOMPLETE_REGISTER", `${pending} attendance record(s) are still Draft or Submitted. Verify them before locking.`);
    await db.transaction(async (tx0) => {
      const tx = tx0 as unknown as Db;
      // FR-2.1: the month is complete, so its leave awards are credited now (idempotent).
      await creditMonthlyAwards(tx, SYSTEM_ACTOR, month, opts);
      const seq = lockSeq + 1;
      let gross = 0;
      for (const r of live) {
        const balance = (await getLeaveBalance(tx, r.employeeId)).balance;
        const summary: MonthSummary = { ...r.summary, closingLeaveBalance: balance };
        gross += summary.grossPayoutCents;
        const emp = r.summary;
        await tx.insert(payrollSnapshots).values({
          month, lockSeq: seq, employeeId: r.employeeId, employeeName: emp.fullName, staffNumber: r.staffNumber,
          monthlySalaryCents: r.salaryCents ?? 0, summary, createdByName: actor.fullName,
        });
      }
      await tx.insert(payrollMonths).values({ month, state: "LOCKED", lockSeq: seq, updatedAt: now })
        .onConflictDoUpdate({ target: payrollMonths.month, set: { state: "LOCKED", lockSeq: seq, updatedAt: now } });
      await writeAudit(tx, actor, "MONTH_LOCKED", "payroll_month", month, { state: from }, { state: "LOCKED", lockSeq: seq, employees: live.length, grossCents: gross }, reason);
    });
  } else {
    await db.insert(payrollMonths).values({ month, state: to, lockSeq, updatedAt: now })
      .onConflictDoUpdate({ target: payrollMonths.month, set: { state: to, updatedAt: now } });
    await writeAudit(db, actor, result.audit.action === "REOPEN" ? "MONTH_REOPENED" : "MONTH_STATE_CHANGED", "payroll_month", month, { state: from }, { state: to }, reason);
  }
  return getMonthOverview(db, actor, month, opts);
}

/* ---------------- Export (FR-4.6) ---------------- */
const csvCell = (v: string | number): string => {
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // spreadsheet formula injection guard
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const rand = (c: number) => (c / 100).toFixed(2);
const hrs = (m: number) => (m / 60).toFixed(2);

export const PAYROLL_CSV_HEADER = [
  "Staff number", "Employee", "Month", "Monthly salary (E)", "Regular days worked", "Red Flag days resolved", "Red Flag days unresolved",
  "Late days", "Half days", "Leave days taken", "Excused absences", "Excused absences without verified proof", "Unexcused absences",
  "Regular hours", "Verified overtime hours", "Rejected overtime hours", "Base earnings (E)", "Deductions (E)", "Verified overtime pay (E)",
  "Gross payout (E)", "Statutory deductions (E)", "Leave days awarded", "Closing leave balance",
];

/**
 * Payroll file for a locked month. Gross figures only: the statutory column is left empty so ENPF/PAYE can be
 * added later without changing the layout (FR-4.4). The first download marks the month Exported.
 */
export async function exportPayrollCsv(db: Db, actor: Actor, month: string, opts?: Opts): Promise<{ filename: string; csv: string }> {
  if (!canSeeMoney(actor)) throw new DomainError("FORBIDDEN", "Only an Administrator or Owner can export payroll.");
  checkMonth(month);
  const ov = await getMonthOverview(db, actor, month, opts);
  if (!ov.frozen) throw new DomainError("BAD_STATE", "Lock the month before exporting it.");
  const lines = [PAYROLL_CSV_HEADER.map(csvCell).join(",")];
  for (const r of ov.rows) {
    const s = r.summary;
    lines.push([r.staffNumber, s.fullName, month, rand(r.salaryCents ?? 0), s.regularDaysWorked, s.redFlagDaysResolved, s.redFlagDaysUnresolved,
      s.lateDays, s.halfDays, s.leaveDaysTaken, s.excusedAbsences, s.excusedAbsencesUnproven, s.unexcusedAbsences,
      hrs(s.totalRegularMinutes), hrs(s.verifiedOvertimeMinutes), hrs(s.rejectedOvertimeMinutes), rand(s.baseEarningsCents), rand(s.deductionsCents),
      rand(s.verifiedOvertimePayCents), rand(s.grossPayoutCents), "", s.leaveAwarded, s.closingLeaveBalance].map(csvCell).join(","));
  }
  const t = ov.totals!;
  lines.push(["", "TOTAL", month, "", "", "", "", "", "", "", "", "", "", "", "", "", rand(t.baseCents), rand(t.deductionsCents), rand(t.overtimeCents), rand(t.grossCents), "", "", ""].map(csvCell).join(","));
  const now = clock(opts);
  if (ov.state === "LOCKED") {
    await db.insert(payrollMonths).values({ month, state: "EXPORTED", lockSeq: ov.lockSeq, updatedAt: now })
      .onConflictDoUpdate({ target: payrollMonths.month, set: { state: "EXPORTED", updatedAt: now } });
    await writeAudit(db, actor, "MONTH_EXPORTED", "payroll_month", month, { state: "LOCKED" }, { state: "EXPORTED", lockSeq: ov.lockSeq });
  } else {
    await writeAudit(db, actor, "PAYROLL_EXPORT_DOWNLOADED", "payroll_month", month, null, { lockSeq: ov.lockSeq });
  }
  return { filename: `payroll-${month}.csv`, csv: lines.join("\r\n") + "\r\n" };
}
