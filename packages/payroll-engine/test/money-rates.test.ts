import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, formatCents, hourlyRateUnits, payForMinutes, ratesFor, roundHalfUp } from "../src/index.js";
import { emp } from "./helpers.js";

describe("money and rates (FR-3.7 to 3.9, 3.2)", () => {
  it("daily rate is E140.00 and hourly rates match the SRS table", () => {
    const r8 = ratesFor(emp(), DEFAULT_CONFIG);
    expect(r8.dailyCents).toBe(14000);
    expect(r8.hourlyUnits).toBe(175000); // E17.5000
    expect(ratesFor(emp({ shiftMinutes: 450 }), DEFAULT_CONFIG).hourlyUnits).toBe(186667); // E18.6667
    expect(ratesFor(emp({ shiftMinutes: 540 }), DEFAULT_CONFIG).hourlyUnits).toBe(155556); // E15.5556
  });
  it("shift window end follows the shift length (FR-3.6)", () => {
    expect(ratesFor(emp(), DEFAULT_CONFIG).shiftEndMinutes).toBe(17 * 60);
    expect(ratesFor(emp({ shiftMinutes: 450 }), DEFAULT_CONFIG).shiftEndMinutes).toBe(16 * 60 + 30);
    expect(ratesFor(emp({ shiftMinutes: 540 }), DEFAULT_CONFIG).shiftEndMinutes).toBe(18 * 60);
  });
  it("rounds half-up", () => {
    expect(roundHalfUp(5, 10)).toBe(1);
    expect(roundHalfUp(4, 10)).toBe(0);
    expect(roundHalfUp(15, 10)).toBe(2);
  });
  it("one hour at 8h shift is E17.50; at 7.5h is E18.67", () => {
    expect(payForMinutes(175000, 60)).toBe(1750);
    expect(payForMinutes(186667, 60)).toBe(1867);
  });
  it("overtime 1.5x for 90 minutes = E39.38 (rounded half-up once)", () => {
    expect(payForMinutes(175000, 90, 1500)).toBe(3938); // 17.5*1.5*1.5 = 39.375
  });
  it("hourly derivation is pure integer math", () => {
    expect(hourlyRateUnits(14000, 480)).toBe(175000);
  });
  it("formats cents", () => {
    expect(formatCents(350000)).toBe("E3,500.00");
    expect(formatCents(5)).toBe("E0.05");
  });
});
