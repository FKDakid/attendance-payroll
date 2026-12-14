import { DEFAULT_CONFIG, parseClock, type DayRecord, type Employee, type PayrollConfig } from "../src/index.js";

export const cfg = (over: Partial<PayrollConfig> = {}): PayrollConfig => ({ ...DEFAULT_CONFIG, ...over });
export const emp = (over: Partial<Employee> = {}): Employee => ({
  id: "E001",
  fullName: "Test Employee",
  employmentStart: "2025-01-01",
  ...over,
});
/** 2026-03-02 is a Monday. */
export const day = (over: Partial<DayRecord> & { in?: string; out?: string } = {}): DayRecord => {
  const { in: i, out: o, ...rest } = over;
  return {
    date: "2026-03-02",
    dayType: "WORKING_DAY",
    status: "PRESENT",
    workflowState: "VERIFIED",
    timeInMinutes: i ? parseClock(i) : undefined,
    timeOutMinutes: o ? parseClock(o) : undefined,
    ...rest,
  };
};
