import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { attendanceRecords, auditLog, employees, holidays, leaveLedger, leavePlanDays, leavePlans, payrollMonths } from "../src/db/schema";
import { getRegister, saveAttendance, submitDay, verifyDay } from "../src/server/attendance-service";
import { SYSTEM_ACTOR } from "../src/server/common";
import { DomainError } from "../src/server/errors";
import {
  addLeaveAdjustment, cancelLeavePlan, confirmLeavePlan, createLeavePlan, creditMonthlyAwards,
  getLeaveBalance, getLeaveOverview, runLeaveMaintenance, suggestLeaveEnd,
} from "../src/server/leave-service";
import { at, makeWorld, nowAt, type World } from "./fixtures";

// 2026-03-02 Mon ... 2026-03-07 Sat, 03-08 Sun, 03-09 Mon, 03-10 Tue = sample holiday.
const PLANNING = { now: nowAt("2026-02-20", "10:00") };
let w: World;
beforeEach(async () => { w = await makeWorld(); });

const code = async (p: Promise<unknown>) => (await p.then(() => null, (e) => e)) as DomainError | null;
const give = (n: number, who = w.alice.id) => addLeaveAdjustment(w.db, w.admin, { employeeId: who, days: n, note: "Opening balance" });
const plan = (start: string, end: string, who = w.alice.id, o = PLANNING) =>
  createLeavePlan(w.db, w.manager, { employeeId: who, startDate: start, endDate: end }, o);
const confirmBoth = async (id: string) => {
  await confirmLeavePlan(w.db, w.manager, id, PLANNING);
  return confirmLeavePlan(w.db, w.employeeActor, id, PLANNING);
};

describe("monthly award (FR-2.1, FR-2.2)", () => {
  it("credits 1 day per full month once, and accumulates", async () => {
    expect((await creditMonthlyAwards(w.db, w.admin, "2026-01", PLANNING)).credited).toHaveLength(2);
    expect((await creditMonthlyAwards(w.db, w.admin, "2026-01", PLANNING)).credited).toHaveLength(0); // idempotent
    await creditMonthlyAwards(w.db, SYSTEM_ACTOR, "2025-12", PLANNING);
    expect((await getLeaveBalance(w.db, w.alice.id)).balance).toBe(2);
  });
  it("does not credit a month that is not finished, or for non-admins", async () => {
    expect((await code(creditMonthlyAwards(w.db, w.admin, "2026-02", PLANNING)))?.code).toBe("VALIDATION");
    expect((await code(creditMonthlyAwards(w.db, w.manager, "2026-01", PLANNING)))?.code).toBe("FORBIDDEN");
  });
  it("hired 12 January: no January award, first award for February", async () => {
    const [carl] = await w.db.insert(employees).values({ staffNumber: "S009", firstName: "Carl", surname: "Zwane", department: "Ops", jobTitle: "Clerk", employmentStart: "2026-01-12" }).returning();
    await creditMonthlyAwards(w.db, w.admin, "2026-01", PLANNING);
    expect((await getLeaveBalance(w.db, carl!.id)).balance).toBe(0);
    await creditMonthlyAwards(w.db, w.admin, "2026-02", { now: nowAt("2026-03-05", "10:00") });
    expect((await getLeaveBalance(w.db, carl!.id)).balance).toBe(1);
  });
  it("opening balances are admin-only, need a reason, and cannot go negative", async () => {
    expect((await code(addLeaveAdjustment(w.db, w.manager, { employeeId: w.alice.id, days: 3, note: "x y z" })))?.code).toBe("FORBIDDEN");
    expect((await code(addLeaveAdjustment(w.db, w.admin, { employeeId: w.alice.id, days: 3, note: "" })))).not.toBeNull();
    expect((await code(addLeaveAdjustment(w.db, w.admin, { employeeId: w.alice.id, days: -1, note: "fix" })))?.code).toBe("VALIDATION");
    expect((await give(3)).available).toBe(3);
  });
  it("the ledger is append-only", async () => {
    await give(3);
    await expect(w.db.update(leaveLedger).set({ days: 99 })).rejects.toThrow();
    await expect(w.db.delete(leaveLedger)).rejects.toThrow();
  });
});

describe("planning (FR-2.2a, 2.3, 2.7)", () => {
  it("creates a block that takes the whole balance and reserves it", async () => {
    await give(3);
    const p = await plan("2026-03-02", "2026-03-04");
    expect(p.workingDays).toBe(3);
    expect(p.status).toBe("PLANNED");
    expect(await getLeaveBalance(w.db, w.alice.id)).toEqual({ balance: 3, reserved: 3, available: 0 });
  });
  it("only Managers can plan", async () => {
    await give(1);
    expect((await code(createLeavePlan(w.db, w.employeeActor, { employeeId: w.alice.id, startDate: "2026-03-02", endDate: "2026-03-02" }, PLANNING)))?.code).toBe("FORBIDDEN");
  });
  it("rejects when there is no balance (FR-2.7)", async () => {
    expect((await code(plan("2026-03-02", "2026-03-02")))?.message).toMatch(/no leave balance/i);
  });
  it("rejects partial redemption: the block must equal the full balance", async () => {
    await give(3);
    expect((await code(plan("2026-03-02", "2026-03-03")))?.message).toMatch(/whole available balance/i);
    expect((await code(plan("2026-03-02", "2026-03-05")))?.message).toMatch(/whole available balance/i);
  });
  it("must be planned in advance", async () => {
    await give(1);
    expect((await code(plan("2026-02-20", "2026-02-20")))?.message).toMatch(/in advance/i);
  });
  it("rejects a block containing a public holiday", async () => {
    await give(2);
    expect((await code(plan("2026-03-09", "2026-03-11")))?.message).toMatch(/public holiday/i);
  });
  it("Sundays inside the block are skipped, not counted", async () => {
    await give(7);
    const p = await plan("2026-03-02", "2026-03-09"); // Mon..Sat + Mon over Sunday 8th
    expect(p.workingDays).toBe(7);
    expect(Object.values(p.monthBreakdown).flat()).not.toContain("2026-03-08");
  });
  it("must start and end on working days", async () => {
    await give(1);
    expect((await code(plan("2026-03-08", "2026-03-09")))).not.toBeNull(); // starts on a Sunday
  });
  it("rejects a second plan while the first holds the balance", async () => {
    await give(2);
    await plan("2026-03-02", "2026-03-03");
    expect((await code(plan("2026-04-06", "2026-04-07")))?.message).toMatch(/no leave balance/i);
  });
  it("rejects a block where attendance is already recorded", async () => {
    await give(1);
    await saveAttendance(w.db, w.manager, { employeeId: w.alice.id, date: "2026-02-19", status: "PRESENT", timeInAt: at("2026-02-19", "08:00"), timeOutAt: at("2026-02-19", "17:00") }, PLANNING);
    await w.db.insert(attendanceRecords).values({ employeeId: w.alice.id, date: "2026-03-02", dayType: "WORKING_DAY", status: "PRESENT", timeInAt: new Date(at("2026-03-02", "08:00")) });
    expect((await code(plan("2026-03-02", "2026-03-02")))?.message).toMatch(/already recorded/i);
  });
  it("a block may span two payroll months (FR-2.6)", async () => {
    await give(5);
    const p = await plan("2026-03-30", "2026-04-03");
    expect(p.monthBreakdown["2026-03"]).toHaveLength(2);
    expect(p.monthBreakdown["2026-04"]).toHaveLength(3);
  });
  it("refuses a block touching a locked month", async () => {
    await give(5);
    await w.db.insert(payrollMonths).values({ month: "2026-04", state: "LOCKED" });
    expect((await code(plan("2026-03-30", "2026-04-03")))?.code).toBe("MONTH_LOCKED");
  });
  it("suggests the end date that uses the whole balance", async () => {
    await give(7);
    expect(await suggestLeaveEnd(w.db, w.manager, w.alice.id, "2026-03-02")).toEqual({ available: 7, endDate: "2026-03-09" });
  });
});

describe("dual confirmation (FR-2.2a)", () => {
  it("needs both parties, each recorded with a timestamp", async () => {
    await give(3);
    const p = await plan("2026-03-02", "2026-03-04");
    const afterMgr = await confirmLeavePlan(w.db, w.manager, p.id, PLANNING);
    expect(afterMgr.status).toBe("PLANNED");
    expect(afterMgr.managerConfirmedAt).not.toBeNull();
    expect(afterMgr.employeeConfirmedAt).toBeNull();
    expect(await w.db.select().from(leavePlanDays)).toHaveLength(0);
    const done = await confirmLeavePlan(w.db, w.employeeActor, p.id, PLANNING);
    expect(done.status).toBe("CONFIRMED");
    expect(done.employeeConfirmedAt).not.toBeNull();
    expect((await w.db.select().from(leavePlanDays)).map((d) => d.date)).toEqual(["2026-03-02", "2026-03-03", "2026-03-04"]);
  });
  it("works in either order", async () => {
    await give(1);
    const p = await plan("2026-03-02", "2026-03-02");
    await confirmLeavePlan(w.db, w.employeeActor, p.id, PLANNING);
    expect((await confirmLeavePlan(w.db, w.manager, p.id, PLANNING)).status).toBe("CONFIRMED");
  });
  it("an employee can confirm only their own plan; admins cannot confirm", async () => {
    await give(1);
    const p = await plan("2026-03-02", "2026-03-02");
    expect((await code(confirmLeavePlan(w.db, w.otherEmployeeActor, p.id, PLANNING)))?.code).toBe("FORBIDDEN");
    expect((await code(confirmLeavePlan(w.db, w.admin, p.id, PLANNING)))?.code).toBe("FORBIDDEN");
  });
  it("cannot confirm twice, nor after the start date", async () => {
    await give(1);
    const p = await plan("2026-03-02", "2026-03-02");
    await confirmLeavePlan(w.db, w.manager, p.id, PLANNING);
    expect((await code(confirmLeavePlan(w.db, w.manager, p.id, PLANNING)))?.code).toBe("BAD_STATE");
    expect((await code(confirmLeavePlan(w.db, w.employeeActor, p.id, { now: nowAt("2026-03-02", "07:00") })))?.code).toBe("BAD_STATE");
  });
  it("re-checks the rules at confirmation (a holiday added meanwhile blocks it)", async () => {
    await give(3);
    const p = await plan("2026-03-02", "2026-03-04");
    await w.db.insert(holidays).values({ date: "2026-03-03", name: "Added later" });
    expect((await code(confirmLeavePlan(w.db, w.manager, p.id, PLANNING)))?.message).toMatch(/public holiday/i);
  });
  it("audits each confirmation", async () => {
    await give(1);
    const p = await plan("2026-03-02", "2026-03-02");
    await confirmBoth(p.id);
    const actions = (await w.db.select().from(auditLog)).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["LEAVE_PLAN_CREATED", "LEAVE_PLAN_MANAGER_CONFIRMED", "LEAVE_PLAN_CONFIRMED"]));
  });
});

describe("attendance integration (FR-2.7, FR-2.5, FR-2.6)", () => {
  const marchNow = { now: nowAt("2026-03-03", "18:30") };
  it("Leave cannot be recorded without a confirmed plan, whatever the balance", async () => {
    await give(5);
    expect((await code(saveAttendance(w.db, w.manager, { employeeId: w.alice.id, date: "2026-03-03", status: "LEAVE" }, marchNow)))?.message).toMatch(/confirmed by both/i);
  });
  it("a confirmed leave day can only be recorded as Leave, and is paid with no deduction", async () => {
    await give(2);
    const p = await plan("2026-03-02", "2026-03-03");
    await confirmBoth(p.id);
    expect((await code(saveAttendance(w.db, w.manager, { employeeId: w.alice.id, date: "2026-03-03", status: "PRESENT", timeInAt: at("2026-03-03", "08:00"), timeOutAt: at("2026-03-03", "17:00") }, marchNow)))?.message).toMatch(/locked/i);
    const r = await saveAttendance(w.db, w.manager, { employeeId: w.alice.id, date: "2026-03-03", status: "LEAVE" }, marchNow);
    expect(r.leavePlanConfirmed).toBe(true);
    const line = (await getRegister(w.db, w.manager, "2026-03-03", marchNow)).lines.find((l) => l.employee.id === w.alice.id)!;
    expect(line.onLeavePlan).toBe(true);
    expect(line.preview!.deductionCents).toBe(0);
  });
  it("maintenance creates Draft Leave records for days that have arrived, once", async () => {
    await give(3);
    await confirmBoth((await plan("2026-03-02", "2026-03-04")).id);
    expect(await runLeaveMaintenance(w.db, marchNow)).toMatchObject({ recordsCreated: 2 }); // 2nd and 3rd; 4th not yet
    expect(await runLeaveMaintenance(w.db, marchNow)).toMatchObject({ recordsCreated: 0 });
    const recs = await w.db.select().from(attendanceRecords).where(eq(attendanceRecords.employeeId, w.alice.id));
    expect(recs.every((r) => r.status === "LEAVE" && r.workflowState === "DRAFT" && r.leavePlanConfirmed)).toBe(true);
  });
  it("leave days flow through submit and verify with the rest of the register", async () => {
    await give(2);
    await confirmBoth((await plan("2026-03-02", "2026-03-03")).id);
    await runLeaveMaintenance(w.db, marchNow);
    await saveAttendance(w.db, w.manager, { employeeId: w.bob.id, date: "2026-03-03", status: "PRESENT", timeInAt: at("2026-03-03", "08:00"), timeOutAt: at("2026-03-03", "17:00") }, marchNow);
    expect((await submitDay(w.db, w.manager, "2026-03-03", marchNow)).submitted).toBe(2);
    expect((await verifyDay(w.db, w.manager, "2026-03-03", marchNow)).verified).toBe(2);
  });
});

describe("completion, reset and expiry (FR-2.4)", () => {
  it("when the block ends the days are taken, the balance resets to 0, and accumulation resumes", async () => {
    await give(3);
    const p = await plan("2026-03-02", "2026-03-04");
    await confirmBoth(p.id);
    expect(await runLeaveMaintenance(w.db, { now: nowAt("2026-03-04", "12:00") })).toMatchObject({ completed: 0 }); // last day not over
    expect(await runLeaveMaintenance(w.db, { now: nowAt("2026-03-05", "08:00") })).toMatchObject({ completed: 1 });
    expect(await getLeaveBalance(w.db, w.alice.id)).toEqual({ balance: 0, reserved: 0, available: 0 });
    expect((await w.db.select().from(leavePlans).where(eq(leavePlans.id, p.id)))[0]!.status).toBe("COMPLETED");
    await creditMonthlyAwards(w.db, w.admin, "2026-03", { now: nowAt("2026-04-02", "08:00") });
    expect((await getLeaveBalance(w.db, w.alice.id)).available).toBe(1);
    expect(await runLeaveMaintenance(w.db, { now: nowAt("2026-03-06", "08:00") })).toMatchObject({ completed: 0 }); // idempotent
  });
  it("an award credited during a planned block stays available for the next block", async () => {
    await give(2);
    await confirmBoth((await plan("2026-03-02", "2026-03-03")).id);
    await creditMonthlyAwards(w.db, w.admin, "2026-02", { now: nowAt("2026-03-01", "08:00") });
    expect(await getLeaveBalance(w.db, w.alice.id)).toEqual({ balance: 3, reserved: 2, available: 1 });
    await runLeaveMaintenance(w.db, { now: nowAt("2026-03-05", "08:00") });
    expect((await getLeaveBalance(w.db, w.alice.id)).balance).toBe(1);
  });
  it("an unconfirmed plan expires when its start date arrives and frees the balance", async () => {
    await give(1);
    const p = await plan("2026-03-02", "2026-03-02");
    await confirmLeavePlan(w.db, w.manager, p.id, PLANNING); // employee never confirms
    expect(await runLeaveMaintenance(w.db, { now: nowAt("2026-03-02", "07:00") })).toMatchObject({ expired: 1, recordsCreated: 0 });
    expect((await getLeaveBalance(w.db, w.alice.id)).available).toBe(1);
  });
});

describe("cancel (FR-2.6)", () => {
  it("before the first day: releases the balance and the locked days", async () => {
    await give(2);
    const p = await plan("2026-03-02", "2026-03-03");
    await confirmBoth(p.id);
    await cancelLeavePlan(w.db, w.manager, p.id, "Employee asked to move it", PLANNING);
    expect(await w.db.select().from(leavePlanDays)).toHaveLength(0);
    expect((await getLeaveBalance(w.db, w.alice.id)).available).toBe(2);
  });
  it("once the block has started its dates are locked", async () => {
    await give(2);
    const p = await plan("2026-03-02", "2026-03-03");
    await confirmBoth(p.id);
    expect((await code(cancelLeavePlan(w.db, w.manager, p.id, "changed my mind", { now: nowAt("2026-03-02", "09:00") })))?.code).toBe("BAD_STATE");
  });
  it("needs a reason and a Manager", async () => {
    await give(1);
    const p = await plan("2026-03-02", "2026-03-02");
    expect((await code(cancelLeavePlan(w.db, w.manager, p.id, "", PLANNING)))).not.toBeNull();
    expect((await code(cancelLeavePlan(w.db, w.employeeActor, p.id, "no longer needed", PLANNING)))?.code).toBe("FORBIDDEN");
  });
});

describe("visibility (NFR-5)", () => {
  it("an employee sees only their own balance and plans; staff see everyone", async () => {
    await give(1); await give(1, w.bob.id);
    await plan("2026-03-02", "2026-03-02");
    const mine = await getLeaveOverview(w.db, w.employeeActor);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.name).toBe("Alice Dlamini");
    expect(mine[0]!.plans).toHaveLength(1);
    expect((await getLeaveOverview(w.db, w.manager)).map((l) => l.name)).toEqual(["Alice Dlamini", "Bob Nkosi"]);
    expect((await getLeaveOverview(w.db, w.otherEmployeeActor))[0]!.plans).toHaveLength(0);
  });
});
