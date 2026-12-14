import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { attendanceRecords, attendanceVersions, payrollMonths } from "../src/db/schema";
import { saveAttendance } from "../src/server/attendance-service";
import { DomainError } from "../src/server/errors";
import { at, makeWorld, nowAt, type World } from "./fixtures";

let w: World;
beforeEach(async () => { w = await makeWorld(); });
const code = async (p: Promise<unknown>) => (await p.then(() => null, (e) => e)) as DomainError | null;
const date = "2026-03-02";
const base = (o: object = {}) => ({ employeeId: "", date, status: "PRESENT" as const, timeInAt: at(date, "08:00"), timeOutAt: at(date, "17:00"), ...o });

describe("server side of offline sync (NFR-11, NFR-12)", () => {
  it("replaying the same queued save changes nothing and adds no version", async () => {
    const first = await saveAttendance(w.db, w.manager, base({ employeeId: w.alice.id, baseVersion: 0, deviceTimestamp: at(date, "17:00") }), { now: nowAt(date, "17:05") });
    const again = await saveAttendance(w.db, w.manager, base({ employeeId: w.alice.id, baseVersion: 0, deviceTimestamp: at(date, "17:00") }), { now: nowAt(date, "17:06") });
    expect(again.id).toBe(first.id);
    expect(again.version).toBe(1);
    expect(await w.db.select().from(attendanceVersions).where(eq(attendanceVersions.recordId, first.id))).toHaveLength(1);
  });
  it("an offline entry uploaded later keeps its device time and records when the server received it", async () => {
    const row = await saveAttendance(w.db, w.manager, base({ employeeId: w.alice.id, baseVersion: 0, deviceTimestamp: at(date, "17:00") }), { now: nowAt("2026-03-03", "09:00") });
    expect(row.deviceTimestamp!.toISOString()).toBe(at(date, "17:00"));
    expect(row.serverReceivedAt.toISOString()).toBe(at("2026-03-03", "09:00"));
  });
  it("a save based on an out-of-date version is a conflict, not an overwrite", async () => {
    const v1 = await saveAttendance(w.db, w.manager, base({ employeeId: w.alice.id, baseVersion: 0 }), { now: nowAt(date, "17:05") });
    const other = { ...w.manager, id: w.manager.id };
    await saveAttendance(w.db, other, base({ employeeId: w.alice.id, baseVersion: 1, timeOutAt: at(date, "16:00") }), { now: nowAt(date, "17:10") });
    const e = await code(saveAttendance(w.db, w.manager, base({ employeeId: w.alice.id, baseVersion: v1.version, timeOutAt: at(date, "17:15") }), { now: nowAt(date, "17:20") }));
    expect(e?.code).toBe("CONFLICT");
    expect(e?.details).toMatchObject({ currentVersion: 2 });
    const [row] = await w.db.select().from(attendanceRecords).where(eq(attendanceRecords.employeeId, w.alice.id));
    expect(row!.timeOutAt!.toISOString()).toBe(at(date, "16:00"));
  });
  it("claiming a record that does not exist yet as version 3 is a conflict", async () => {
    expect((await code(saveAttendance(w.db, w.manager, base({ employeeId: w.bob.id, baseVersion: 3 }), { now: nowAt(date, "17:05") })))?.code).toBe("CONFLICT");
  });
  it("a queued save for a month locked in the meantime is refused by the server", async () => {
    await w.db.insert(payrollMonths).values({ month: "2026-03", state: "LOCKED", lockSeq: 1 });
    expect((await code(saveAttendance(w.db, w.manager, base({ employeeId: w.alice.id, baseVersion: 0 }), { now: nowAt("2026-04-02", "09:00") })))?.code).toBe("MONTH_LOCKED");
  });
  it("a queued save can never be approved by uploading: it stays Draft", async () => {
    const r = await saveAttendance(w.db, w.manager, base({ employeeId: w.alice.id, baseVersion: 0 }), { now: nowAt("2026-03-03", "09:00") });
    expect(r.workflowState).toBe("DRAFT");
  });
  it("a save without baseVersion still works (older clients)", async () => {
    expect((await saveAttendance(w.db, w.manager, base({ employeeId: w.alice.id }), { now: nowAt(date, "17:05") })).version).toBe(1);
  });
});
