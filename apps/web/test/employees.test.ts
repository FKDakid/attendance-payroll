import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { auditLog, users } from "../src/db/schema";
import { getRegister, saveAttendance } from "../src/server/attendance-service";
import { verifyPassword } from "../src/server/auth-core";
import { createEmployee, listEmployees, previewRates, updateEmployee } from "../src/server/employee-service";
import { DomainError } from "../src/server/errors";
import { getLeaveOverview } from "../src/server/leave-service";
import { createUser, listUsers, resetPassword, setUserActive } from "../src/server/user-service";
import { at, makeWorld, nowAt, type World } from "./fixtures";

let w: World;
beforeEach(async () => { w = await makeWorld(); });
const code = async (p: Promise<unknown>) => (await p.then(() => null, (e) => e)) as DomainError | null;
const base = { staffNumber: "S100", firstName: "Lindiwe", surname: "Simelane", department: "Admin", jobTitle: "Clerk",
  monthlySalaryCents: 450_000, shiftMinutes: 480 as const, employmentStart: "2026-01-05" };

describe("rates preview (section 3.2)", () => {
  it("different salaries give different daily and hourly rates", () => {
    expect(previewRates(350_000, 480)).toMatchObject({ dailyCents: 14000, hourlyUnits: 175000, overtimeNormalHourCents: 2625, overtimeRestHolidayHourCents: 3500, shiftEnd: "17:00" });
    expect(previewRates(450_000, 480)).toMatchObject({ dailyCents: 18000, hourlyUnits: 225000, overtimeNormalHourCents: 3375 });
    expect(previewRates(520_000, 450)).toMatchObject({ dailyCents: 20800, hourlyUnits: 277333, shiftEnd: "16:30" }); // E27.7333
    expect(previewRates(300_000, 540)).toMatchObject({ dailyCents: 12000, shiftEnd: "18:00" });
  });
});

describe("registering employees", () => {
  it("Managers and Administrators can register employees; Owners can read; Employees cannot", async () => {
    expect((await code(createEmployee(w.db, w.employeeActor, base)))?.code).toBe("FORBIDDEN");
    expect((await code(createEmployee(w.db, { id: null, fullName: "Olga", role: "OWNER" }, base)))?.code).toBe("FORBIDDEN");
    const e = await createEmployee(w.db, w.manager, base);
    expect(e.monthlySalaryCents).toBe(450_000);
    const owner = { id: null, fullName: "Olga", role: "OWNER" as const };
    expect((await listEmployees(w.db, owner)).find((x) => x.id === e.id)!.rates.dailyCents).toBe(18000);
    expect((await listEmployees(w.db, w.manager)).find((x) => x.id === e.id)!.rates.hourlyUnits).toBe(225000);
    expect((await code(listEmployees(w.db, w.employeeActor)))?.code).toBe("FORBIDDEN");
    expect((await w.db.select().from(auditLog)).map((a) => a.action)).toContain("EMPLOYEE_CREATED");
  });
  it("validates input and rejects a duplicate staff number", async () => {
    await createEmployee(w.db, w.admin, base);
    expect((await code(createEmployee(w.db, w.admin, base)))?.message).toMatch(/already used/);
    for (const over of [{ monthlySalaryCents: 0 }, { monthlySalaryCents: 4500.5 }, { shiftMinutes: 600 }, { firstName: "" }, { employmentEnd: "2025-01-01" }, { staffNumber: "S101", employmentStart: "01/02/2026" }])
      expect(await code(createEmployee(w.db, w.admin, { ...base, staffNumber: "S1" + Math.random().toString().slice(2, 6), ...over } as never))).not.toBeNull();
  });
  it("a new employee appears in the register and is paid at their own rate", async () => {
    const e = await createEmployee(w.db, w.admin, { ...base, employmentStart: "2026-02-01" });
    const D = "2026-03-02";
    await saveAttendance(w.db, w.manager, { employeeId: e.id, date: D, status: "UNEXCUSED_ABSENCE", absenceReason: "No call" }, { now: nowAt(D, "18:00") });
    const line = (await getRegister(w.db, w.manager, D, { now: nowAt(D, "18:00") })).lines.find((l) => l.employee.id === e.id)!;
    expect(line.preview!.deductionCents).toBe(18000); // E4,500 / 25, not the E140 example rate
    const late = await saveAttendance(w.db, w.manager, { employeeId: e.id, date: "2026-03-03", status: "PRESENT", timeInAt: at("2026-03-03", "09:01"), timeOutAt: at("2026-03-03", "17:00") }, { now: nowAt("2026-03-03", "18:00") });
    const l2 = (await getRegister(w.db, w.manager, "2026-03-03", { now: nowAt("2026-03-03", "18:00") })).lines.find((l) => l.employee.id === e.id)!;
    expect(late.status).toBe("LATE");
    expect(l2.preview!.deductionCents).toBe(4500); // 2 hours x E22.50
  });
  it("salaries never reach the register or leave payloads", async () => {
    await createEmployee(w.db, w.admin, base);
    const reg = await getRegister(w.db, w.manager, "2026-03-02", { now: nowAt("2026-03-02", "18:00") });
    expect(JSON.stringify(reg)).not.toContain("monthlySalaryCents");
    expect(JSON.stringify(await getLeaveOverview(w.db, w.manager))).not.toContain("monthlySalaryCents");
    expect(JSON.stringify(await getLeaveOverview(w.db, w.employeeActor))).not.toContain("monthlySalaryCents");
  });
});

describe("editing employees", () => {
  it("changing salary or shift needs a reason and is audited with old and new values", async () => {
    const e = await createEmployee(w.db, w.admin, base);
    expect((await code(updateEmployee(w.db, w.admin, e.id, { monthlySalaryCents: 500_000 })))?.code).toBe("REASON_REQUIRED");
    expect((await code(updateEmployee(w.db, w.admin, e.id, { shiftMinutes: 450 })))?.code).toBe("REASON_REQUIRED");
    const u = await updateEmployee(w.db, w.admin, e.id, { monthlySalaryCents: 500_000 }, "Annual increase");
    expect(u.monthlySalaryCents).toBe(500_000);
    const log = (await w.db.select().from(auditLog)).find((a) => a.action === "EMPLOYEE_PAY_CHANGED")!;
    expect(log.reason).toBe("Annual increase");
    expect((log.oldValue as { monthlySalaryCents: number }).monthlySalaryCents).toBe(450_000);
    expect((log.newValue as { monthlySalaryCents: number }).monthlySalaryCents).toBe(500_000);
  });
  it("non-pay edits need no reason; employees cannot edit", async () => {
    const e = await createEmployee(w.db, w.admin, base);
    expect((await updateEmployee(w.db, w.admin, e.id, { jobTitle: "Senior Clerk" })).jobTitle).toBe("Senior Clerk");
    expect((await code(updateEmployee(w.db, w.employeeActor, e.id, { jobTitle: "x" })))?.code).toBe("FORBIDDEN");
  });
  it("dates cannot contradict existing attendance", async () => {
    const D = "2026-03-02";
    await saveAttendance(w.db, w.manager, { employeeId: w.alice.id, date: D, status: "PRESENT", timeInAt: at(D, "08:00"), timeOutAt: at(D, "17:00") }, { now: nowAt(D, "18:00") });
    expect((await code(updateEmployee(w.db, w.admin, w.alice.id, { employmentStart: "2026-03-10" })))?.message).toMatch(/cannot be later/);
    expect((await code(updateEmployee(w.db, w.admin, w.alice.id, { employmentEnd: "2026-02-28" })))?.message).toMatch(/cannot be earlier/);
    expect((await updateEmployee(w.db, w.admin, w.alice.id, { employmentEnd: "2026-12-31" })).employmentEnd).toBe("2026-12-31");
  });
  it("deactivating removes them from the register and is audited", async () => {
    await updateEmployee(w.db, w.admin, w.bob.id, { active: false });
    const reg = await getRegister(w.db, w.manager, "2026-03-02", { now: nowAt("2026-03-02", "18:00") });
    expect(reg.lines.map((l) => l.name)).toEqual(["Alice Dlamini"]);
    expect((await w.db.select().from(auditLog)).map((a) => a.action)).toContain("EMPLOYEE_DEACTIVATED");
  });
});

describe("logins (user accounts)", () => {
  const mk = (over = {}) => ({ email: "New.Person@Example.sz", fullName: "New Person", role: "MANAGER" as const, password: "a-long-password-1", ...over });
  it("an Administrator creates a login; the password is hashed and the email lower-cased", async () => {
    const u = await createUser(w.db, w.admin, mk());
    expect(u.email).toBe("new.person@example.sz");
    const [row] = await w.db.select().from(users).where(eq(users.id, u.id));
    expect(row!.passwordHash).not.toContain("a-long-password-1");
    expect(verifyPassword("a-long-password-1", row!.passwordHash)).toBe(true);
    expect(JSON.stringify(await listUsers(w.db, w.admin))).not.toContain("scrypt");
  });
  it("is Administrator-only and validates", async () => {
    expect((await code(createUser(w.db, w.manager, mk())))?.code).toBe("FORBIDDEN");
    expect(await code(createUser(w.db, w.admin, mk({ password: "short" })))).not.toBeNull();
    expect(await code(createUser(w.db, w.admin, mk({ email: "nope" })))).not.toBeNull();
    await createUser(w.db, w.admin, mk());
    expect((await code(createUser(w.db, w.admin, mk())))?.message).toMatch(/already exists/);
  });
  it("an Employee login must be linked to one employee, once", async () => {
    expect((await code(createUser(w.db, w.admin, mk({ role: "EMPLOYEE" }))))?.message).toMatch(/Choose which employee/);
    const e = await createEmployee(w.db, w.admin, base);
    await createUser(w.db, w.admin, mk({ role: "EMPLOYEE", employeeId: e.id }));
    expect((await code(createUser(w.db, w.admin, mk({ email: "other@x.sz", role: "EMPLOYEE", employeeId: e.id }))))?.message).toMatch(/already has a login/);
    expect((await code(createUser(w.db, w.admin, mk({ email: "m2@x.sz", employeeId: e.id }))))?.message).toMatch(/Only Employee logins/);
  });
  it("resetting a password or deactivating signs the person out (token version bumps)", async () => {
    const u = await createUser(w.db, w.admin, mk());
    await resetPassword(w.db, w.admin, u.id, "another-long-pass");
    let [row] = await w.db.select().from(users).where(eq(users.id, u.id));
    expect(row!.tokenVersion).toBe(1);
    expect(verifyPassword("another-long-pass", row!.passwordHash)).toBe(true);
    await setUserActive(w.db, w.admin, u.id, false);
    [row] = await w.db.select().from(users).where(eq(users.id, u.id));
    expect(row!.active).toBe(false);
    expect(row!.tokenVersion).toBe(2);
  });
  it("protects the last Administrator and your own login", async () => {
    expect((await code(setUserActive(w.db, w.admin, w.admin.id!, false)))?.message).toMatch(/your own login/);
    const second = await createUser(w.db, w.admin, mk({ role: "ADMINISTRATOR" }));
    await setUserActive(w.db, w.admin, second.id, false); // fine: another admin remains
    await setUserActive(w.db, w.admin, second.id, true);
    expect((await code(setUserActive(w.db, { ...w.admin, id: second.id }, w.admin.id!, false)))).toBeNull(); // two active admins: allowed
    expect((await code(setUserActive(w.db, { ...w.admin, id: w.admin.id }, second.id, false)))?.message).toMatch(/last active Administrator/);
  });
});
