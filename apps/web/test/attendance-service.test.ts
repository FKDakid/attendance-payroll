import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { alerts, attendanceRecords, auditLog, payrollMonths } from "../src/db/schema";
import {
  getMyAttendance, getRecordHistory, getRegister, listOpenAlerts, resolveRedFlag, saveAttendance,
  setProofVerification, submitDay, sweepRedFlags, verifyDay, verifyRecords,
} from "../src/server/attendance-service";
import { DomainError } from "../src/server/errors";
import { at, makeWorld, nowAt, type World } from "./fixtures";

const D = "2026-03-02"; // Monday
const evening = nowAt(D, "18:30");
let w: World;
beforeEach(async () => { w = await makeWorld(); });

const present = (over: Record<string, unknown> = {}) => ({
  employeeId: w.alice.id, date: D, status: "PRESENT" as const,
  timeInAt: at(D, "08:00"), timeOutAt: at(D, "17:00"), ...over,
});
const code = async (p: Promise<unknown>) => (await p.then(() => null, (e) => e)) as DomainError | null;
const row = async (id: string) => (await w.db.select().from(attendanceRecords).where(eq(attendanceRecords.id, id)))[0]!;

describe("RBAC (NFR-6)", () => {
  it("only Managers can mark attendance", async () => {
    for (const a of [w.admin, w.employeeActor]) {
      expect((await code(saveAttendance(w.db, a, present(), { now: evening })))?.code).toBe("FORBIDDEN");
    }
  });
  it("employees see only their own Submitted/Verified records, never drafts (NFR-5)", async () => {
    await saveAttendance(w.db, w.manager, present(), { now: evening });
    await saveAttendance(w.db, w.manager, present({ employeeId: w.bob.id }), { now: evening });
    expect(await getMyAttendance(w.db, w.employeeActor, D, D)).toHaveLength(0); // draft hidden
    await submitDay(w.db, w.manager, D, { now: evening });
    const mine = await getMyAttendance(w.db, w.employeeActor, D, D);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.employeeId).toBe(w.alice.id);
    expect((await code(getMyAttendance(w.db, w.manager, D, D)))?.code).toBe("FORBIDDEN");
  });
  it("employees cannot read the register or alerts", async () => {
    expect((await code(getRegister(w.db, w.employeeActor, D)))?.code).toBe("FORBIDDEN");
    expect((await code(listOpenAlerts(w.db, w.employeeActor)))?.code).toBe("FORBIDDEN");
  });
});

describe("marking attendance (FR-1.2, section 4)", () => {
  it("creates a Draft with version 1, manager as source, and an audit row", async () => {
    const r = await saveAttendance(w.db, w.manager, present({ deviceTimestamp: at(D, "17:01") }), { now: evening });
    expect(r.workflowState).toBe("DRAFT");
    expect(r.status).toBe("PRESENT");
    expect(r.version).toBe(1);
    expect(r.timeInSource).toBe("MANAGER");
    expect(r.recordedByName).toBe("Mary Manager");
    expect(r.deviceTimestamp).not.toBeNull();
    expect((await w.db.select().from(auditLog)).map((a) => a.action)).toContain("ATTENDANCE_CREATED");
  });
  it("derives Late after 08:30 and keeps 08:30 on time", async () => {
    expect((await saveAttendance(w.db, w.manager, present({ timeInAt: at(D, "08:30") }), { now: evening })).status).toBe("PRESENT");
    expect((await saveAttendance(w.db, w.manager, present({ timeInAt: at(D, "08:31") }), { now: evening })).status).toBe("LATE");
  });
  it("the server decides the day type, not the client", async () => {
    const sunday = await saveAttendance(w.db, w.manager, present({ date: "2026-03-01", timeInAt: at("2026-03-01", "08:00"), timeOutAt: at("2026-03-01", "12:00") }), { now: evening });
    expect(sunday.dayType).toBe("REST_DAY");
    const hol = await saveAttendance(w.db, w.manager, present({ date: "2026-03-10", timeInAt: at("2026-03-10", "08:00"), timeOutAt: at("2026-03-10", "12:00") }), { now: nowAt("2026-03-10", "18:00") });
    expect(hol.dayType).toBe("PUBLIC_HOLIDAY");
  });
  it("rejects invalid input", async () => {
    const bad = async (over: Record<string, unknown>, now = evening) => (await code(saveAttendance(w.db, w.manager, present(over), { now })))?.code;
    expect(await bad({ timeOutAt: at(D, "07:00") })).toBe("VALIDATION"); // out before in
    expect(await bad({ timeInAt: undefined, timeOutAt: undefined })).toBe("VALIDATION"); // present, no clock
    expect(await bad({ status: "UNEXCUSED_ABSENCE" })).toBe("VALIDATION"); // absence with clock times
    expect(await bad({ status: "HALF_DAY", timeOutAt: undefined })).toBe("VALIDATION");
    expect(await bad({ date: "2026-03-03", timeInAt: at("2026-03-03", "08:00"), timeOutAt: at("2026-03-03", "17:00") })).toBe("VALIDATION"); // future
    expect(await bad({ timeInAt: at(D, "08:00").replace("Z", "+00:00") , date: "2025-12-31" })).toBe("VALIDATION"); // time in not on that date
    expect(await bad({ date: "2026-03-10", status: "UNEXCUSED_ABSENCE", timeInAt: undefined, timeOutAt: undefined }, nowAt("2026-03-10", "18:00"))).toBe("VALIDATION"); // holiday
  });
  it("rejects dates outside the employment period", async () => {
    expect((await code(saveAttendance(w.db, w.manager, present({ date: "2024-12-30", timeInAt: at("2024-12-30", "08:00"), timeOutAt: at("2024-12-30", "17:00") }), { now: evening })))?.code).toBe("VALIDATION");
  });
  it("saving the same day again updates the draft and bumps the version without needing a reason", async () => {
    await saveAttendance(w.db, w.manager, present(), { now: evening });
    const r = await saveAttendance(w.db, w.manager, present({ timeInAt: at(D, "08:10") }), { now: evening });
    expect(r.version).toBe(2);
    expect(await w.db.select().from(attendanceRecords)).toHaveLength(1);
  });
});

describe("red flags (FR-1.3)", () => {
  it("is not flagged before the shift window ends", async () => {
    const r = await saveAttendance(w.db, w.manager, present({ timeOutAt: undefined }), { now: nowAt(D, "12:00") });
    expect(r.status).toBe("PRESENT");
    expect(await listOpenAlerts(w.db, w.manager)).toHaveLength(0);
  });
  it("saving after 17:00 with no clock-off flags it and alerts the manager", async () => {
    const r = await saveAttendance(w.db, w.manager, present({ timeOutAt: undefined }), { now: evening });
    expect(r.status).toBe("RED_FLAG");
    const open = await listOpenAlerts(w.db, w.manager);
    expect(open).toHaveLength(1);
    expect(open[0]!.name).toBe("Alice Dlamini");
    expect(open[0]!.deadline).toBe("2026-03-03T22:00:00.000Z"); // end of following day, SAST
  });
  it("the sweep flags a pending record once 17:00 passes, exactly once", async () => {
    await saveAttendance(w.db, w.manager, present({ timeOutAt: undefined }), { now: nowAt(D, "12:00") });
    expect((await sweepRedFlags(w.db, { now: nowAt(D, "16:59") })).flagged).toBe(0);
    expect((await sweepRedFlags(w.db, { now: nowAt(D, "17:00") })).flagged).toBe(1);
    expect((await sweepRedFlags(w.db, { now: nowAt(D, "17:05") })).flagged).toBe(0);
    expect(await listOpenAlerts(w.db, w.manager)).toHaveLength(1);
    const actions = (await w.db.select().from(auditLog)).filter((a) => a.action === "RED_FLAG_RAISED");
    expect(actions).toHaveLength(1);
    expect(actions[0]!.actorName).toBe("System");
  });
  it("the sweep respects a 7.5h shift (window ends 16:30)", async () => {
    const { employees } = await import("../src/db/schema");
    await w.db.update(employees).set({ shiftMinutes: 450 }).where(eq(employees.id, w.alice.id));
    await saveAttendance(w.db, w.manager, present({ timeOutAt: undefined }), { now: nowAt(D, "12:00") });
    expect((await sweepRedFlags(w.db, { now: nowAt(D, "16:31") })).flagged).toBe(1);
  });
  it("confirming evidence credits the full day with no overtime and clears the alert", async () => {
    const flagged = await saveAttendance(w.db, w.manager, present({ timeOutAt: undefined }), { now: evening });
    const r = await resolveRedFlag(w.db, w.manager, { recordId: flagged.id, confirmed: true, evidenceNote: "Supervisor Joe saw him leave at 17:10" }, { now: evening });
    expect(r.redFlagEvidenceVerified).toBe(true);
    expect(await listOpenAlerts(w.db, w.manager)).toHaveLength(0);
    const reg = await getRegister(w.db, w.manager, D, { now: evening });
    const line = reg.lines.find((l) => l.employee.id === w.alice.id)!;
    expect(line.preview!.regularMinutes).toBe(480);
    expect(line.preview!.overtimePayCents).toBe(0);
    expect(line.preview!.provisionalDeductionCents).toBe(0);
  });
  it("unconfirmed evidence keeps the flag open and E140 provisional", async () => {
    const flagged = await saveAttendance(w.db, w.manager, present({ timeOutAt: undefined }), { now: evening });
    await resolveRedFlag(w.db, w.manager, { recordId: flagged.id, confirmed: false, evidenceNote: "Nobody could confirm" }, { now: evening });
    expect(await listOpenAlerts(w.db, w.manager)).toHaveLength(1);
    const line = (await getRegister(w.db, w.manager, D, { now: evening })).lines.find((l) => l.employee.id === w.alice.id)!;
    expect(line.preview!.provisionalDeductionCents).toBe(14000);
  });
  it("requires an evidence description and a Red Flag record", async () => {
    const flagged = await saveAttendance(w.db, w.manager, present({ timeOutAt: undefined }), { now: evening });
    expect((await code(resolveRedFlag(w.db, w.manager, { recordId: flagged.id, confirmed: true, evidenceNote: "x" }, { now: evening })))).not.toBeNull();
    const ok = await saveAttendance(w.db, w.manager, present({ employeeId: w.bob.id }), { now: evening });
    expect((await code(resolveRedFlag(w.db, w.manager, { recordId: ok.id, confirmed: true, evidenceNote: "valid note here" }, { now: evening })))?.code).toBe("BAD_STATE");
  });
  it("late evidence after the deadline is allowed but audited as late", async () => {
    const flagged = await saveAttendance(w.db, w.manager, present({ timeOutAt: undefined }), { now: evening });
    await resolveRedFlag(w.db, w.manager, { recordId: flagged.id, confirmed: true, evidenceNote: "Found the gate log" }, { now: nowAt("2026-03-05", "09:00") });
    const a = (await w.db.select().from(auditLog)).find((x) => x.action === "RED_FLAG_CONFIRMED_WORKED")!;
    expect((a.newValue as { lateEvidence: boolean }).lateEvidence).toBe(true);
  });
  it("correcting the clock-off clears the flag and the alert", async () => {
    const flagged = await saveAttendance(w.db, w.manager, present({ timeOutAt: undefined }), { now: evening });
    const fixed = await saveAttendance(w.db, w.manager, present({ timeOutAt: at(D, "17:05") }), { now: evening });
    expect(fixed.status).toBe("PRESENT");
    expect(fixed.id).toBe(flagged.id);
    expect(await listOpenAlerts(w.db, w.manager)).toHaveLength(0);
  });
});

describe("submit day and verify (FR-1.2a)", () => {
  it("blocks submission until every employee has a record on a working day", async () => {
    await saveAttendance(w.db, w.manager, present(), { now: evening });
    const e = await code(submitDay(w.db, w.manager, D, { now: evening }));
    expect(e?.code).toBe("INCOMPLETE_REGISTER");
    expect((e!.details as { name: string }[]).map((x) => x.name)).toEqual(["Bob Nkosi"]);
  });
  it("requires a reason for Late / absences, and all-or-nothing", async () => {
    await saveAttendance(w.db, w.manager, present(), { now: evening });
    await saveAttendance(w.db, w.manager, { employeeId: w.bob.id, date: D, status: "UNEXCUSED_ABSENCE" }, { now: evening });
    const e = await code(submitDay(w.db, w.manager, D, { now: evening }));
    expect(e?.code).toBe("VALIDATION");
    expect((await w.db.select().from(attendanceRecords)).every((r) => r.workflowState === "DRAFT")).toBe(true);
  });
  it("submits, then verifies; verify only works on Submitted", async () => {
    await saveAttendance(w.db, w.manager, present(), { now: evening });
    const bob = await saveAttendance(w.db, w.manager, { employeeId: w.bob.id, date: D, status: "UNEXCUSED_ABSENCE", absenceReason: "Did not call in" }, { now: evening });
    expect((await code(verifyRecords(w.db, w.manager, [bob.id], { now: evening })))?.code).toBe("BAD_STATE");
    expect((await submitDay(w.db, w.manager, D, { now: evening })).submitted).toBe(2);
    expect((await verifyDay(w.db, w.manager, D, { now: evening })).verified).toBe(2);
    const v = await row(bob.id);
    expect(v.workflowState).toBe("VERIFIED");
    expect(v.verifiedByName).toBe("Mary Manager");
    expect(v.verifiedAt).not.toBeNull();
  });
  it("won't submit a pending clock-off before the shift window ends", async () => {
    const t = { now: nowAt(D, "12:00") };
    await saveAttendance(w.db, w.manager, present({ timeOutAt: undefined }), t);
    await saveAttendance(w.db, w.manager, { employeeId: w.bob.id, date: D, status: "UNEXCUSED_ABSENCE", absenceReason: "No call" }, t);
    const e = await code(submitDay(w.db, w.manager, D, t));
    expect(e?.code).toBe("VALIDATION");
    expect(JSON.stringify(e!.details)).toContain("Clock-off is not due yet");
    // After 17:00 the same day can be submitted and the record becomes a Red Flag.
    expect((await submitDay(w.db, w.manager, D, { now: evening })).submitted).toBe(2);
    expect((await listOpenAlerts(w.db, w.manager))).toHaveLength(1);
  });
  it("a Red Flag can be submitted and stays flagged with an open alert", async () => {
    await saveAttendance(w.db, w.manager, present({ timeOutAt: undefined }), { now: evening });
    await saveAttendance(w.db, w.manager, present({ employeeId: w.bob.id }), { now: evening });
    await submitDay(w.db, w.manager, D, { now: evening });
    expect((await listOpenAlerts(w.db, w.manager))).toHaveLength(1);
  });
  it("rest days need no full register", async () => {
    const sun = "2026-03-01";
    await saveAttendance(w.db, w.manager, present({ date: sun, timeInAt: at(sun, "08:00"), timeOutAt: at(sun, "12:00") }), { now: evening });
    expect((await submitDay(w.db, w.manager, sun, { now: evening })).submitted).toBe(1);
  });
});

describe("versioning and audit (NFR-10, NFR-13)", () => {
  async function verified() {
    const a = await saveAttendance(w.db, w.manager, present(), { now: evening });
    await saveAttendance(w.db, w.manager, present({ employeeId: w.bob.id }), { now: evening });
    await submitDay(w.db, w.manager, D, { now: evening });
    await verifyDay(w.db, w.manager, D, { now: evening });
    return a;
  }
  it("editing a verified record needs a reason, creates a new version, and returns it to Submitted", async () => {
    const a = await verified();
    expect((await code(saveAttendance(w.db, w.manager, present({ timeOutAt: at(D, "17:30") }), { now: evening })))?.code).toBe("REASON_REQUIRED");
    const r = await saveAttendance(w.db, w.manager, present({ timeOutAt: at(D, "17:30"), reason: "Gate log shows 17:30" }), { now: evening });
    expect(r.workflowState).toBe("SUBMITTED");
    expect(r.verifiedAt).toBeNull();
    const history = await getRecordHistory(w.db, w.manager, a.id);
    expect(history.map((h) => h.version)).toEqual([1, 2, 3, 4]); // created, submitted, verified, edited
    expect(history.at(-1)!.reason).toBe("Gate log shows 17:30");
    expect((history[0]!.snapshot as { timeOutAt: string }).timeOutAt).toBe(at(D, "17:00")); // earlier version still viewable
  });
  it("audit entries carry manager, action, old and new value, reason", async () => {
    await verified();
    const log = await w.db.select().from(auditLog);
    const created = log.find((l) => l.action === "ATTENDANCE_CREATED")!;
    expect(created.actorName).toBe("Mary Manager");
    expect(created.newValue).not.toBeNull();
    expect(log.map((l) => l.action)).toEqual(expect.arrayContaining(["DAY_SUBMITTED", "RECORD_VERIFIED"]));
  });
  it("history rows and the audit log cannot be rewritten even by the app", async () => {
    await verified();
    await expect(w.db.update(auditLog).set({ action: "x" })).rejects.toThrow();
    const { attendanceVersions } = await import("../src/db/schema");
    await expect(w.db.delete(attendanceVersions)).rejects.toThrow();
  });
});

describe("locked months (NFR-11 server authority)", () => {
  it("rejects every change once the month is Locked", async () => {
    await saveAttendance(w.db, w.manager, present(), { now: evening });
    await w.db.insert(payrollMonths).values({ month: "2026-03", state: "LOCKED" });
    expect((await code(saveAttendance(w.db, w.manager, present({ timeInAt: at(D, "08:05") }), { now: evening })))?.code).toBe("MONTH_LOCKED");
    expect((await code(submitDay(w.db, w.manager, D, { now: evening })))?.code).toBe("MONTH_LOCKED");
  });
});

describe("proof verification (FR-1.4, FR-3.2)", () => {
  it("cannot verify proof that was never recorded", async () => {
    const r = await saveAttendance(w.db, w.manager, { employeeId: w.bob.id, date: D, status: "EXCUSED_ABSENCE", absenceReason: "Sick" }, { now: evening });
    expect((await code(setProofVerification(w.db, w.manager, { recordId: r.id, kind: "ABSENCE", verified: true }, { now: evening })))?.code).toBe("VALIDATION");
  });
  it("verified absence proof removes the deduction; changing the proof text resets it", async () => {
    const r = await saveAttendance(w.db, w.manager, { employeeId: w.bob.id, date: D, status: "EXCUSED_ABSENCE", absenceReason: "Sick", absenceProofNote: "Dr Mamba sick note #123" }, { now: evening });
    await setProofVerification(w.db, w.manager, { recordId: r.id, kind: "ABSENCE", verified: true }, { now: evening });
    let line = (await getRegister(w.db, w.manager, D, { now: nowAt("2026-03-09", "09:00") })).lines.find((l) => l.employee.id === w.bob.id)!;
    expect(line.preview!.deductionCents).toBe(0);
    await saveAttendance(w.db, w.manager, { employeeId: w.bob.id, date: D, status: "EXCUSED_ABSENCE", absenceReason: "Sick", absenceProofNote: "different note" }, { now: evening });
    expect((await row(r.id)).proofVerified).toBe(false);
    line = (await getRegister(w.db, w.manager, D, { now: nowAt("2026-03-09", "09:00") })).lines.find((l) => l.employee.id === w.bob.id)!;
    expect(line.preview!.deductionCents).toBe(14000); // deadline long passed, proof unverified
  });
  it("overtime counts only with reason AND verified proof (FR-3.2)", async () => {
    const r = await saveAttendance(w.db, w.manager, present({ timeOutAt: at(D, "19:00"), overtimeReason: "Urgent delivery", overtimeProofNote: "Dispatch ticket 77" }), { now: nowAt(D, "20:00") });
    let line = (await getRegister(w.db, w.manager, D, { now: nowAt(D, "20:00") })).lines.find((l) => l.employee.id === w.alice.id)!;
    expect(line.preview!.overtimePayCents).toBe(0);
    expect(line.preview!.rejectedOvertimeMinutes).toBe(120);
    await setProofVerification(w.db, w.manager, { recordId: r.id, kind: "OVERTIME", verified: true }, { now: nowAt(D, "20:00") });
    line = (await getRegister(w.db, w.manager, D, { now: nowAt(D, "20:00") })).lines.find((l) => l.employee.id === w.alice.id)!;
    expect(line.preview!.overtimePayCents).toBe(5250); // 2h x E17.50 x 1.5
  });
});

describe("register (reads)", () => {
  it("lists active employees with missing records and counts", async () => {
    await saveAttendance(w.db, w.manager, present(), { now: evening });
    const reg = await getRegister(w.db, w.admin, D, { now: evening });
    expect(reg.dayType).toBe("WORKING_DAY");
    expect(reg.lines.map((l) => l.name)).toEqual(["Alice Dlamini", "Bob Nkosi"]);
    expect(reg.counts).toMatchObject({ DRAFT: 1, MISSING: 1 });
  });
  it("alerts table is untouched when nothing is flagged", async () => {
    await saveAttendance(w.db, w.manager, present(), { now: evening });
    expect(await w.db.select().from(alerts)).toHaveLength(0);
  });
});
