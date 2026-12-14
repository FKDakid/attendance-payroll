import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { attendanceRecords, auditLog, leaveLedger, payrollSnapshots } from "../src/db/schema";
import { saveAttendance, submitDay, verifyDay } from "../src/server/attendance-service";
import { updateEmployee } from "../src/server/employee-service";
import { DomainError } from "../src/server/errors";
import { advanceMonth, exportPayrollCsv, getMonthOverview, listMonths } from "../src/server/month-service";
import { getOwnerReport } from "../src/server/report-service";
import { at, makeWorld, nowAt, type World } from "./fixtures";

let w: World;
const owner = { id: null, fullName: "Olga Owner", role: "OWNER" as const };
const code = async (p: Promise<unknown>) => (await p.then(() => null, (e) => e)) as DomainError | null;
const APRIL = nowAt("2026-04-02", "10:00");
const MARCH_WORKING = nowAt("2026-03-02", "18:00");

async function markMarchDay(date = "2026-03-02") {
  const n = nowAt(date, "18:00");
  await saveAttendance(w.db, w.manager, { employeeId: w.alice.id, date, status: "PRESENT", timeInAt: at(date, "08:00"), timeOutAt: at(date, "17:00") }, { now: n });
  await saveAttendance(w.db, w.manager, { employeeId: w.bob.id, date, status: "UNEXCUSED_ABSENCE", absenceReason: "No call, no show" }, { now: n });
  await submitDay(w.db, w.manager, date, { now: n });
  await verifyDay(w.db, w.manager, date, { now: n });
}
beforeEach(async () => { w = await makeWorld(); });

describe("month overview and visibility (FR-4.1)", () => {
  it("lists 12 months, newest first", async () => {
    const l = await listMonths(w.db, w.manager, { now: APRIL });
    expect(l).toHaveLength(12);
    expect(l[0]).toEqual({ month: "2026-04", state: "OPEN" });
  });
  it("Admin/Owner see money, Managers see counts only, Employees see nothing", async () => {
    await markMarchDay();
    const a = await getMonthOverview(w.db, w.admin, "2026-03", { now: APRIL });
    const bob = a.rows.find((r) => r.staffNumber === "S002")!;
    expect(bob.summary.unexcusedAbsences).toBe(1);
    expect(bob.summary.deductionsCents).toBe(14000);
    expect(bob.summary.grossPayoutCents).toBe(350000 - 14000);
    expect(a.totals!.grossCents).toBe(350000 + 336000);
    const m = await getMonthOverview(w.db, w.manager, "2026-03", { now: APRIL });
    expect(m.totals).toBeNull();
    expect(m.rows.every((r) => r.salaryCents === null && r.summary.grossPayoutCents === 0 && r.summary.baseEarningsCents === 0)).toBe(true);
    expect(m.rows.find((r) => r.staffNumber === "S002")!.summary.unexcusedAbsences).toBe(1);
    expect((await code(getMonthOverview(w.db, w.employeeActor, "2026-03", { now: APRIL })))?.code).toBe("FORBIDDEN");
  });
  it("uses each employee's own salary", async () => {
    await markMarchDay();
    await updateEmployee(w.db, w.admin, w.bob.id, { monthlySalaryCents: 500_000 }, "Agreed salary");
    const a = await getMonthOverview(w.db, w.admin, "2026-03", { now: APRIL });
    expect(a.rows.find((r) => r.staffNumber === "S002")!.summary.deductionsCents).toBe(20000); // 5000/25
  });
});

describe("locking (FR-4.0, FR-4.3)", () => {
  it("cannot lock before the month ends or with unverified records", async () => {
    await markMarchDay();
    await advanceMonth(w.db, w.manager, "2026-03", "REVIEW", null, { now: MARCH_WORKING });
    expect((await code(advanceMonth(w.db, w.manager, "2026-03", "LOCKED", null, { now: MARCH_WORKING })))?.code).toBe("INCOMPLETE_REGISTER");
    const date = "2026-03-03";
    const n = nowAt(date, "18:00");
    await saveAttendance(w.db, w.manager, { employeeId: w.alice.id, date, status: "PRESENT", timeInAt: at(date, "08:00"), timeOutAt: at(date, "17:00") }, { now: n });
    const ov = await getMonthOverview(w.db, w.manager, "2026-03", { now: APRIL });
    expect(ov.blockers.join(" ")).toMatch(/not verified/);
    expect((await code(advanceMonth(w.db, w.manager, "2026-03", "LOCKED", null, { now: APRIL })))?.message).toMatch(/Draft or Submitted/);
  });
  it("cannot skip REVIEW, and Exported only happens through the export", async () => {
    expect((await code(advanceMonth(w.db, w.manager, "2026-03", "LOCKED", null, { now: APRIL })))?.code).toBe("BAD_STATE");
    expect((await code(advanceMonth(w.db, w.admin, "2026-03", "EXPORTED", null, { now: APRIL })))?.code).toBe("BAD_STATE");
    expect((await code(advanceMonth(w.db, w.employeeActor, "2026-03", "REVIEW", null, { now: APRIL })))?.code).toBe("FORBIDDEN");
  });
  it("lock freezes figures, credits leave once, and rejects changes", async () => {
    await markMarchDay();
    await advanceMonth(w.db, w.manager, "2026-03", "REVIEW", null, { now: APRIL });
    const locked = await advanceMonth(w.db, w.manager, "2026-03", "LOCKED", null, { now: APRIL });
    expect(locked).toMatchObject({ state: "LOCKED", lockSeq: 1, frozen: true });
    expect(await w.db.select().from(payrollSnapshots)).toHaveLength(2);
    const awards = await w.db.select().from(leaveLedger).where(and(eq(leaveLedger.employeeId, w.alice.id), eq(leaveLedger.kind, "AWARD"), eq(leaveLedger.month, "2026-03")));
    expect(awards).toHaveLength(1);

    // Later salary changes do not touch the locked month.
    await updateEmployee(w.db, w.admin, w.bob.id, { monthlySalaryCents: 900_000 }, "Raise");
    const a = await getMonthOverview(w.db, w.admin, "2026-03", { now: APRIL });
    expect(a.rows.find((r) => r.staffNumber === "S002")!.summary.grossPayoutCents).toBe(336000);
    expect(a.rows.find((r) => r.staffNumber === "S001")!.summary.closingLeaveBalance).toBeGreaterThan(0);

    expect((await code(saveAttendance(w.db, w.manager, { employeeId: w.alice.id, date: "2026-03-02", status: "PRESENT", timeInAt: at("2026-03-02", "09:00"), timeOutAt: at("2026-03-02", "17:00"), reason: "x" }, { now: APRIL })))?.code).toBe("MONTH_LOCKED");
    expect((await w.db.select().from(auditLog)).map((r) => r.action)).toContain("MONTH_LOCKED");
    // The snapshot table is append-only.
    await expect(w.db.delete(payrollSnapshots)).rejects.toThrow();
  });
  it("reopen needs Admin/Owner and a reason; relock freezes a new set without crediting leave twice", async () => {
    await markMarchDay();
    await advanceMonth(w.db, w.manager, "2026-03", "REVIEW", null, { now: APRIL });
    await advanceMonth(w.db, w.manager, "2026-03", "LOCKED", null, { now: APRIL });
    expect((await code(advanceMonth(w.db, w.manager, "2026-03", "REVIEW", "oops", { now: APRIL })))?.code).toBe("FORBIDDEN");
    expect((await code(advanceMonth(w.db, w.admin, "2026-03", "REVIEW", " ", { now: APRIL })))?.code).toBe("REASON_REQUIRED");
    const re = await advanceMonth(w.db, w.admin, "2026-03", "REVIEW", "Wrong clock-off for Alice", { now: APRIL });
    expect(re).toMatchObject({ state: "REVIEW", frozen: false });
    // Editable again, and the edit is audited.
    await saveAttendance(w.db, w.manager, { employeeId: w.alice.id, date: "2026-03-02", status: "PRESENT", timeInAt: at("2026-03-02", "08:00"), timeOutAt: at("2026-03-02", "16:00"), reason: "Corrected" }, { now: APRIL });
    await submitDay(w.db, w.manager, "2026-03-02", { now: APRIL });
    await verifyDay(w.db, w.manager, "2026-03-02", { now: APRIL });
    const again = await advanceMonth(w.db, w.manager, "2026-03", "LOCKED", null, { now: APRIL });
    expect(again.lockSeq).toBe(2);
    expect(await w.db.select().from(payrollSnapshots)).toHaveLength(4);
    expect(await w.db.select().from(leaveLedger).where(and(eq(leaveLedger.employeeId, w.alice.id), eq(leaveLedger.kind, "AWARD")))).toHaveLength(
      (await w.db.select().from(leaveLedger).where(and(eq(leaveLedger.employeeId, w.alice.id), eq(leaveLedger.kind, "AWARD")))).length);
    expect(await w.db.select().from(leaveLedger).where(and(eq(leaveLedger.employeeId, w.alice.id), eq(leaveLedger.month, "2026-03")))).toHaveLength(1);
    expect((await w.db.select().from(auditLog)).map((r) => r.action)).toContain("MONTH_REOPENED");
  });
});

describe("export (FR-4.6)", () => {
  it("is Admin/Owner only, needs a locked month, and marks the month Exported", async () => {
    await markMarchDay();
    expect((await code(exportPayrollCsv(w.db, w.admin, "2026-03", { now: APRIL })))?.code).toBe("BAD_STATE");
    await advanceMonth(w.db, w.manager, "2026-03", "REVIEW", null, { now: APRIL });
    await advanceMonth(w.db, w.manager, "2026-03", "LOCKED", null, { now: APRIL });
    expect((await code(exportPayrollCsv(w.db, w.manager, "2026-03", { now: APRIL })))?.code).toBe("FORBIDDEN");
    const { csv, filename } = await exportPayrollCsv(w.db, owner, "2026-03", { now: APRIL });
    expect(filename).toBe("payroll-2026-03.csv");
    const rows = csv.trim().split("\r\n");
    expect(rows[0]).toContain("Gross payout (E)");
    expect(rows[0]).toContain("Statutory deductions (E)");
    expect(rows).toHaveLength(4); // header + 2 employees + total
    expect(rows[2]).toContain("S002,Bob Nkosi,2026-03,3500.00");
    expect(rows[2]).toContain("3360.00");
    expect(rows[3]).toContain("TOTAL");
    expect(rows[3]).toContain("6860.00");
    expect((await getMonthOverview(w.db, w.admin, "2026-03", { now: APRIL })).state).toBe("EXPORTED");
    await exportPayrollCsv(w.db, w.admin, "2026-03", { now: APRIL }); // a second download is allowed and audited
    const acts = (await w.db.select().from(auditLog)).map((r) => r.action);
    expect(acts).toContain("MONTH_EXPORTED");
    expect(acts).toContain("PAYROLL_EXPORT_DOWNLOADED");
  });
  it("guards spreadsheet formulas in names", async () => {
    await markMarchDay();
    await w.db.update((await import("../src/db/schema")).employees).set({ firstName: "=HYPERLINK(1)" }).where(eq((await import("../src/db/schema")).employees.id, w.bob.id));
    await advanceMonth(w.db, w.manager, "2026-03", "REVIEW", null, { now: APRIL });
    await advanceMonth(w.db, w.manager, "2026-03", "LOCKED", null, { now: APRIL });
    const { csv } = await exportPayrollCsv(w.db, w.admin, "2026-03", { now: APRIL });
    expect(csv).toContain("'=HYPERLINK(1) Nkosi");
  });
});

describe("owner reports (FR-4.5)", () => {
  it("is Owner/Admin only and lists edits, overrides, verifications, overtime and device gaps", async () => {
    expect((await code(getOwnerReport(w.db, w.manager, { from: "2026-03-01", to: "2026-03-31" })))?.code).toBe("FORBIDDEN");
    await markMarchDay();
    // A device clock 3 hours off the server is flagged.
    await saveAttendance(w.db, w.manager, { employeeId: w.alice.id, date: "2026-03-02", status: "PRESENT", timeInAt: at("2026-03-02", "08:00"), timeOutAt: at("2026-03-02", "16:30"), reason: "Left early", deviceTimestamp: new Date(MARCH_WORKING.getTime() - 3 * 3_600_000).toISOString() }, { now: MARCH_WORKING });
    await submitDay(w.db, w.manager, "2026-03-02", { now: MARCH_WORKING });
    await verifyDay(w.db, w.manager, "2026-03-02", { now: MARCH_WORKING });
    await advanceMonth(w.db, w.manager, "2026-03", "REVIEW", null, { now: APRIL });
    await advanceMonth(w.db, w.manager, "2026-03", "LOCKED", null, { now: APRIL });
    await advanceMonth(w.db, w.admin, "2026-03", "REVIEW", "Clock-off was wrong", { now: APRIL });
    // Audit rows carry the real clock time, so the range runs to a far-future date.
    const rep = await getOwnerReport(w.db, owner, { from: "2026-03-01", to: "2099-12-31" });
    expect(rep.editsAfterSubmission.map((e) => e.reason)).toContain("Left early");
    expect(rep.reopenOverrides).toHaveLength(1);
    expect(rep.reopenOverrides[0]).toMatchObject({ actor: "Adam Admin", reason: "Clock-off was wrong" });
    expect(rep.deviceGaps).toHaveLength(1);
    expect(rep.deviceGaps[0]!.employee).toBe("Alice Dlamini");
    expect(rep.thresholdMinutes).toBe(10);
  });
  it("reports approved overtime and rejected overtime", async () => {
    const date = "2026-03-02";
    const n = nowAt(date, "21:00");
    await saveAttendance(w.db, w.manager, { employeeId: w.alice.id, date, status: "PRESENT", timeInAt: at(date, "08:00"), timeOutAt: at(date, "19:00"), overtimeReason: "Late delivery", overtimeProofNote: "Job card 55" }, { now: n });
    await saveAttendance(w.db, w.manager, { employeeId: w.bob.id, date, status: "PRESENT", timeInAt: at(date, "08:00"), timeOutAt: at(date, "18:00") }, { now: n });
    const { setProofVerification } = await import("../src/server/attendance-service");
    const [rec] = await w.db.select().from(attendanceRecords).where(eq(attendanceRecords.employeeId, w.alice.id));
    await setProofVerification(w.db, w.manager, { recordId: rec!.id, kind: "OVERTIME", verified: true }, { now: n });
    await submitDay(w.db, w.manager, date, { now: n });
    await verifyDay(w.db, w.manager, date, { now: n });
    const rep = await getOwnerReport(w.db, w.admin, { from: date, to: "2099-12-31" });
    const a = rep.overtime.find((o) => o.staffNumber === "S001")!;
    const b = rep.overtime.find((o) => o.staffNumber === "S002")!;
    expect(a.approvedMinutes).toBe(120);
    expect(b.rejectedMinutes).toBe(60);
    expect(rep.proofVerifications.map((p) => p.action)).toContain("OVERTIME_PROOF_VERIFICATION");
  });
});
