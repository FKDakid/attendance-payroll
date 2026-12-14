import { describe, expect, it } from "vitest";
import { calculateDay, proofDeadlineMs, sastMinutesOnDate } from "../src/index.js";
import { cfg, day, emp } from "./helpers.js";

const calc = (d: ReturnType<typeof day>, locked = false, e = emp(), c = cfg(), asOfMs?: number) =>
  calculateDay(d, e, c, { monthLocked: locked, asOfMs });

describe("late arrival (FR-1.5)", () => {
  it("08:30 is on time", () => {
    const r = calc(day({ in: "08:30", out: "17:00" }));
    expect(r.effectiveStatus).toBe("PRESENT");
    expect(r.deductionCents).toBe(0);
  });
  it("08:31 and 09:00 lose 1 hour (E17.50)", () => {
    for (const t of ["08:31", "09:00"]) {
      const r = calc(day({ in: t, out: "17:00" }));
      expect(r.effectiveStatus).toBe("LATE");
      expect(r.deductionCents).toBe(1750);
    }
  });
  it("09:01 loses 2 hours (E35.00)", () => {
    expect(calc(day({ in: "09:01", out: "17:00" })).deductionCents).toBe(3500);
  });
  it("valid proof removes the proration", () => {
    const r = calc(day({ in: "09:01", out: "17:00", proofVerified: true }));
    expect(r.deductionCents).toBe(0);
    expect(r.regularMinutes).toBe(480);
  });
  it("early departure uses the same round-up rule", () => {
    expect(calc(day({ in: "08:00", out: "16:10" })).deductionCents).toBe(1750);
  });
  it("early departure can be configured to prorate exact minutes", () => {
    expect(calc(day({ in: "08:00", out: "16:30" }), false, emp(), cfg({ earlyDepartureProration: "ACTUAL" })).deductionCents).toBe(875);
  });
  it("late + early together never exceed the shift length", () => {
    expect(calc(day({ in: "14:00", out: "15:00" })).deductionCents).toBe(14000);
  });
});

describe("red flag (FR-1.3)", () => {
  it("Time In with no Time Out is a Red Flag", () => {
    expect(calc(day({ in: "08:00" })).effectiveStatus).toBe("RED_FLAG");
  });
  it("is not flagged before 17:00 on the day", () => {
    const asOf = Date.parse("2026-03-02T10:00:00Z"); // 12:00 SAST
    expect(calc(day({ in: "08:00" }), false, emp(), cfg(), asOf).effectiveStatus).toBe("PRESENT");
  });
  it("unresolved before lock: no deduction yet, E140 provisional, no overtime", () => {
    const r = calc(day({ in: "08:00" }));
    expect(r.deductionCents).toBe(0);
    expect(r.provisionalDeductionCents).toBe(14000);
    expect(r.pending).toContain("RED_FLAG_EVIDENCE_REQUIRED");
  });
  it("unresolved at lock: E140 deducted", () => {
    expect(calc(day({ in: "08:00" }), true).deductionCents).toBe(14000);
  });
  it("evidence confirmed: full day, overtime 0", () => {
    const r = calc(day({ in: "08:00", redFlagEvidenceVerified: true, overtimeReasonProvided: true, overtimeProofVerified: true }), true);
    expect(r.deductionCents).toBe(0);
    expect(r.regularMinutes).toBe(480);
    expect(r.verifiedOvertimeMinutes).toBe(0);
    expect(r.overtimePayCents).toBe(0);
  });
});

describe("absences (FR-1.4)", () => {
  it("unexcused absence deducts E140", () => {
    expect(calc(day({ status: "UNEXCUSED_ABSENCE" })).deductionCents).toBe(14000);
  });
  it("excused absence with verified proof is paid", () => {
    expect(calc(day({ status: "EXCUSED_ABSENCE", proofVerified: true })).deductionCents).toBe(0);
  });
  it("excused absence without proof: pending before the deadline, E140 after", () => {
    const before = Date.parse("2026-03-03T20:00:00Z"); // 22:00 SAST on the following day
    const after = Date.parse("2026-03-03T22:00:00Z"); // 00:00 SAST on day+2
    const b = calc(day({ status: "EXCUSED_ABSENCE" }), false, emp(), cfg(), before);
    expect(b.deductionCents).toBe(0);
    expect(b.provisionalDeductionCents).toBe(14000);
    expect(calc(day({ status: "EXCUSED_ABSENCE" }), false, emp(), cfg(), after).deductionCents).toBe(14000);
  });
  it("excused absence without proof at lock deducts E140", () => {
    expect(calc(day({ status: "EXCUSED_ABSENCE" }), true).deductionCents).toBe(14000);
  });
  it("a public holiday is never an absence", () => {
    expect(calc(day({ dayType: "PUBLIC_HOLIDAY", status: "UNEXCUSED_ABSENCE" })).deductionCents).toBe(0);
  });
  it("half-day without proof is paid for hours worked", () => {
    const r = calc(day({ status: "HALF_DAY", in: "08:00", out: "13:00" })); // 4h worked
    expect(r.regularMinutes).toBe(240);
    expect(r.deductionCents).toBe(7000);
  });
});

describe("leave (FR-2.7)", () => {
  it("confirmed leave is paid", () => {
    expect(calc(day({ status: "LEAVE", leavePlanConfirmed: true })).deductionCents).toBe(0);
  });
  it("leave with no confirmed plan is treated as an unexcused absence", () => {
    const r = calc(day({ status: "LEAVE" }));
    expect(r.deductionCents).toBe(14000);
    expect(r.issues).toContain("LEAVE_WITHOUT_CONFIRMED_PLAN");
  });
});

describe("overtime (FR-3.1 to 3.4, FR-1.7)", () => {
  const ot = { overtimeReasonProvided: true, overtimeProofVerified: true };
  it("verified overtime on a working day is paid at 1.5x on actual minutes", () => {
    const r = calc(day({ in: "08:00", out: "19:00", ...ot }));
    expect(r.verifiedOvertimeMinutes).toBe(120);
    expect(r.overtimePayCents).toBe(5250); // 2h x 17.50 x 1.5
  });
  it("overtime without verified proof is disqualified (FR-3.2)", () => {
    const r = calc(day({ in: "08:00", out: "19:00", overtimeReasonProvided: true }));
    expect(r.verifiedOvertimeMinutes).toBe(0);
    expect(r.rejectedOvertimeMinutes).toBe(120);
    expect(r.overtimePayCents).toBe(0);
  });
  it("overtime without a reason is disqualified", () => {
    expect(calc(day({ in: "08:00", out: "19:00", overtimeProofVerified: true })).overtimePayCents).toBe(0);
  });
  it("work on a rest day is all overtime at 2.0x", () => {
    const r = calc(day({ dayType: "REST_DAY", in: "08:00", out: "14:00", ...ot })); // 6h - 1h lunch = 5h
    expect(r.regularMinutes).toBe(0);
    expect(r.verifiedOvertimeMinutes).toBe(300);
    expect(r.overtimePayCents).toBe(17500); // 5 x 17.50 x 2
  });
  it("work on a public holiday is all overtime at 2.0x, base not reduced", () => {
    const r = calc(day({ dayType: "PUBLIC_HOLIDAY", in: "08:00", out: "17:00", ...ot }));
    expect(r.overtimePayCents).toBe(28000); // 8 x 17.50 x 2
    expect(r.deductionCents).toBe(0);
  });
  it("unproven rest-day work adds nothing", () => {
    expect(calc(day({ dayType: "REST_DAY", in: "08:00", out: "14:00" })).overtimePayCents).toBe(0);
  });
  it("7.5h shift: overtime starts at 16:30 and uses the E18.6667 rate", () => {
    const r = calc(day({ in: "08:00", out: "17:30", ...ot }), false, emp({ shiftMinutes: 450 }));
    expect(r.verifiedOvertimeMinutes).toBe(60);
    expect(r.overtimePayCents).toBe(2800); // 18.6667 x 1.5 = 28.00005
  });
  it("overtime increment is configurable", () => {
    const r = calc(day({ in: "08:00", out: "17:50", ...ot }), false, emp(), cfg({ overtimeIncrementMinutes: 30 }));
    expect(r.verifiedOvertimeMinutes).toBe(30);
  });
  it("overnight shift stays on its start date", () => {
    const r = calc(day({ in: "20:00", out: "26:00", dayType: "REST_DAY", ...ot })); // 20:00 to 02:00 next day
    expect(r.verifiedOvertimeMinutes).toBe(300);
  });
});

describe("time helpers (NFR-16)", () => {
  it("converts UTC to minutes since SAST midnight of the shift date", () => {
    expect(sastMinutesOnDate("2026-03-02T06:00:00Z", "2026-03-02")).toBe(8 * 60);
    expect(sastMinutesOnDate("2026-03-02T22:00:00Z", "2026-03-02")).toBe(24 * 60);
  });
  it("proof deadline is the end of the following day SAST", () => {
    expect(proofDeadlineMs("2026-03-02")).toBe(Date.parse("2026-03-03T22:00:00Z"));
  });
});
