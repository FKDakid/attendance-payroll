import { describe, expect, it } from "vitest";
import {
  baseEarningsCents, blockEndForBalance, calculateMonth, closingLeaveBalance, eachDay, leaveAwardForMonth,
  splitBlockByMonth, transitionMonth, validateLeaveBlock, type DayRecord,
} from "../src/index.js";
import { cfg, day, emp } from "./helpers.js";

const both = { managerConfirmedAt: "2026-02-01T08:00Z", employeeConfirmedAt: "2026-02-01T09:00Z" };

describe("leave award (FR-2.1)", () => {
  it("full-month employee earns 1 day", () => {
    expect(leaveAwardForMonth("2026-04", "2025-01-01", undefined, cfg())).toBe(1);
  });
  it("hired 12 March: none for March, 1 for April", () => {
    expect(leaveAwardForMonth("2026-03", "2026-03-12", undefined, cfg())).toBe(0);
    expect(leaveAwardForMonth("2026-04", "2026-03-12", undefined, cfg())).toBe(1);
  });
  it("hired on the 1st earns the month; leaver mid-month does not", () => {
    expect(leaveAwardForMonth("2026-03", "2026-03-01", undefined, cfg())).toBe(1);
    expect(leaveAwardForMonth("2026-03", "2025-01-01", "2026-03-20", cfg())).toBe(0);
  });
  it("accumulates and resets", () => {
    expect(closingLeaveBalance(2, 1, 0)).toBe(3);
    expect(closingLeaveBalance(12, 1, 12)).toBe(1);
    expect(() => closingLeaveBalance(0, 0, 1)).toThrow();
  });
});

describe("leave block validation (FR-2.2a, 2.3, 2.7)", () => {
  it("single day with balance 1", () => {
    expect(validateLeaveBlock({ startDate: "2026-03-03", endDate: "2026-03-03", ...both }, 1, cfg()).ok).toBe(true);
  });
  it("rejects balance 0", () => {
    expect(validateLeaveBlock({ startDate: "2026-03-03", endDate: "2026-03-03", ...both }, 0, cfg()).errors).toContain("NO_LEAVE_BALANCE");
  });
  it("needs both confirmations", () => {
    const v = validateLeaveBlock({ startDate: "2026-03-03", endDate: "2026-03-03", managerConfirmedAt: "x" }, 1, cfg());
    expect(v.errors).toContain("EMPLOYEE_CONFIRMATION_MISSING");
  });
  it("must take the entire balance in one block; Sundays are skipped, not counted", () => {
    // Mon 2 Mar -> Mon 9 Mar spans a Sunday: 6 working days (Mon-Sat) + Mon = 7
    const plan = { startDate: "2026-03-02", endDate: "2026-03-09", ...both };
    expect(validateLeaveBlock(plan, 7, cfg()).ok).toBe(true);
    expect(validateLeaveBlock(plan, 6, cfg()).errors).toContain("BLOCK_MUST_EQUAL_FULL_BALANCE");
    expect(validateLeaveBlock(plan, 7, cfg()).workingDays).toHaveLength(7);
  });
  it("rejects a block containing a public holiday", () => {
    const c = cfg({ publicHolidays: ["2026-03-04"] });
    const v = validateLeaveBlock({ startDate: "2026-03-02", endDate: "2026-03-05", ...both }, 3, c);
    expect(v.errors).toContain("PUBLIC_HOLIDAY_IN_BLOCK");
  });
  it("blockEndForBalance skips Sundays", () => {
    expect(blockEndForBalance("2026-03-02", 7, cfg())).toBe("2026-03-09");
  });
  it("blocks can span two payroll months (FR-2.6)", () => {
    const s = splitBlockByMonth(["2026-03-30", "2026-03-31", "2026-04-01"]);
    expect(s["2026-03"]).toHaveLength(2);
    expect(s["2026-04"]).toHaveLength(1);
  });
});

describe("month workflow (section 7)", () => {
  const mgr = { id: "M1", fullName: "Manager", role: "MANAGER" as const };
  const admin = { id: "A1", fullName: "Admin", role: "ADMINISTRATOR" as const };
  it("moves forward Open -> Review -> Locked -> Exported with audit entries", () => {
    let s = transitionMonth("2026-03", "OPEN", "REVIEW", mgr, "t");
    s = transitionMonth("2026-03", s.state, "LOCKED", mgr, "t");
    expect(transitionMonth("2026-03", s.state, "EXPORTED", mgr, "t").state).toBe("EXPORTED");
  });
  it("rejects skipping states", () => {
    expect(() => transitionMonth("2026-03", "OPEN", "LOCKED", mgr, "t")).toThrow("ILLEGAL_TRANSITION");
  });
  it("reopen needs an authorized role and a reason", () => {
    expect(() => transitionMonth("2026-03", "LOCKED", "REVIEW", mgr, "t", "oops")).toThrow("NOT_AUTHORIZED_TO_REOPEN");
    expect(() => transitionMonth("2026-03", "LOCKED", "REVIEW", admin, "t")).toThrow("REOPEN_REASON_REQUIRED");
    const r = transitionMonth("2026-03", "EXPORTED", "REVIEW", admin, "t", "Wrong overtime");
    expect(r.audit.action).toBe("REOPEN");
    expect(r.audit.reason).toBe("Wrong overtime");
  });
});

describe("monthly payroll (sections 6.2, 8)", () => {
  // March 2026: Sundays are 1, 8, 15, 22, 29. Working days = 26 Mon-Sat.
  const month = "2026-03";
  const allWorkingDays = eachDay("2026-03-01", "2026-03-31").filter((d) => new Date(d).getUTCDay() !== 0);
  const present = (date: string, extra: Partial<DayRecord> = {}): DayRecord =>
    day({ date, in: "08:00", out: "17:00", ...extra });
  const full = allWorkingDays.map((d) => present(d));
  const run = (records: DayRecord[], locked = true, e = emp()) =>
    calculateMonth({ employee: e, month, records, config: cfg(), monthLocked: locked, openingLeaveBalance: 0, asOfMs: undefined });

  it("a perfect month pays exactly E3,500.00 even with 26 calendar working days (FR-3.11)", () => {
    const s = run(full);
    expect(s.grossPayoutCents).toBe(350000);
    expect(s.calendarWorkingDays).toBe(26);
    expect(s.standardDays).toBe(25);
    expect(s.datesWithoutVerifiedRecord).toEqual([]);
  });
  it("unexcused absence + unresolved red flag each take E140 (FR-4.3)", () => {
    const recs = full.map((r) =>
      r.date === "2026-03-03" ? { ...r, status: "UNEXCUSED_ABSENCE" as const, timeInMinutes: undefined, timeOutMinutes: undefined }
      : r.date === "2026-03-04" ? { ...r, timeOutMinutes: undefined } : r);
    const s = run(recs);
    expect(s.unexcusedAbsences).toBe(1);
    expect(s.redFlagDaysUnresolved).toBe(1);
    expect(s.deductionsCents).toBe(28000);
    expect(s.grossPayoutCents).toBe(322000);
  });
  it("overtime is added on top: gross = (base - deductions) + overtime (FR-4.2)", () => {
    const recs = full.map((r) => r.date === "2026-03-02"
      ? { ...r, status: "LATE" as const, timeInMinutes: 9 * 60 + 1, timeOutMinutes: 19 * 60, overtimeReasonProvided: true, overtimeProofVerified: true }
      : r);
    const s = run(recs);
    expect(s.deductionsCents).toBe(3500); // 2 hours late
    expect(s.verifiedOvertimePayCents).toBe(5250);
    expect(s.grossPayoutCents).toBe(350000 - 3500 + 5250);
    expect(s.lateDays).toBe(1);
  });
  it("a 12-day leave block is still E3,500 (FR-2.5)", () => {
    const leaveDays = allWorkingDays.slice(0, 12);
    const recs = allWorkingDays.map((d) => leaveDays.includes(d)
      ? day({ date: d, status: "LEAVE", leavePlanConfirmed: true }) : present(d));
    const s = calculateMonth({ employee: emp(), month, records: recs, config: cfg(), monthLocked: true, openingLeaveBalance: 12 });
    expect(s.grossPayoutCents).toBe(350000);
    expect(s.leaveDaysTaken).toBe(12);
    expect(s.leaveAwarded).toBe(1);
    expect(s.closingLeaveBalance).toBe(1);
  });
  it("leave award is only credited on lock; preview projects it", () => {
    const preview = run(full, false);
    expect(preview.leaveAwarded).toBe(0);
    expect(preview.projectedLeaveAward).toBe(1);
    expect(run(full, true).closingLeaveBalance).toBe(1);
  });
  it("only Verified records feed payroll; others are reported", () => {
    const recs = full.map((r) => (r.date === "2026-03-05" ? { ...r, workflowState: "SUBMITTED" as const } : r));
    const s = run(recs);
    expect(s.datesWithoutVerifiedRecord).toEqual(["2026-03-05"]);
    expect(s.days).toHaveLength(allWorkingDays.length - 1);
  });
  it("mid-month hire: daily rate x scheduled days in the employment period (FR-3.10)", () => {
    const e = emp({ employmentStart: "2026-03-12" });
    const b = baseEarningsCents(e, month, cfg());
    // 12-31 March: 20 days minus Sundays 15, 22, 29 = 17
    expect(b.scheduledDays).toBe(17);
    expect(b.cents).toBe(17 * 14000);
    const s = run(allWorkingDays.filter((d) => d >= "2026-03-12").map((d) => present(d)), true, e);
    expect(s.grossPayoutCents).toBe(238000);
    expect(s.leaveAwarded).toBe(0);
  });
  it("partial-month pay never exceeds the monthly salary", () => {
    expect(baseEarningsCents(emp({ employmentStart: "2026-03-02" }), month, cfg()).cents).toBe(350000);
  });
  it("the register adds up: gross = base - deductions + overtime, line by line", () => {
    const recs = full.map((r, i) => (i % 5 === 0 ? { ...r, status: "LATE" as const, timeInMinutes: 9 * 60 + 15 } : r));
    const s = run(recs);
    const ded = s.lines.filter((l) => l.kind === "DEDUCTION").reduce((a, l) => a + l.cents, 0);
    expect(s.grossPayoutCents).toBe(s.baseEarningsCents - ded);
  });
  it("rejects duplicate or out-of-month records", () => {
    expect(() => run([present("2026-03-02"), present("2026-03-02")])).toThrow("Duplicate");
    expect(() => run([present("2026-04-02")])).toThrow("outside");
  });
});
