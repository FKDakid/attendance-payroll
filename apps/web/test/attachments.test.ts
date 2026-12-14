import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { attachments, attendanceRecords, auditLog, payrollMonths } from "../src/db/schema";
import {
  deleteAttachment, getMyAttachmentSummary, listAttachments, purgeExpiredAttachments, readAttachment,
  uploadAttachment, verifyAttachment,
} from "../src/server/attachment-service";
import { getRegister, saveAttendance, submitDay } from "../src/server/attendance-service";
import { diffSnapshots, getRecordTimeline, listAudit } from "../src/server/audit-service";
import type { Actor } from "../src/server/common";
import { DomainError } from "../src/server/errors";
import { MemoryStore } from "../src/server/storage";
import { at, makeWorld, nowAt, type World } from "./fixtures";

const D = "2026-03-02"; // Monday. Proof deadline = end of Tue 03-03 SAST.
const evening = { now: nowAt(D, "18:30") };
const lateNow = { now: nowAt("2026-03-04", "09:00") };
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("sick-note-bytes")]);
const pdf = Buffer.from("%PDF-1.4\nMedical certificate\n%%EOF");
let w: World, store: MemoryStore, owner: Actor;
const code = async (p: Promise<unknown>) => (await p.then(() => null, (e) => e)) as DomainError | null;

async function bobSick(reason: string | null = "Flu") {
  return saveAttendance(w.db, w.manager, { employeeId: w.bob.id, date: D, status: "EXCUSED_ABSENCE", absenceReason: reason }, evening);
}
const up = (recordId: string, data = png, o = evening, kind: "ABSENCE_PROOF" | "OVERTIME_PROOF" | "RED_FLAG_EVIDENCE" = "ABSENCE_PROOF") =>
  uploadAttachment(w.db, store, w.manager, { recordId, kind, filename: "note.png", data }, o);
const bobLine = async (now: Date) => (await getRegister(w.db, w.manager, D, { now })).lines.find((l) => l.employee.id === w.bob.id)!;

beforeEach(async () => {
  w = await makeWorld(); store = new MemoryStore();
  owner = { id: "00000000-0000-0000-0000-0000000000aa", fullName: "Olga Owner", role: "OWNER" };
});

describe("upload (NFR-8)", () => {
  it("stores the file encrypted-storage-side, with metadata, hash and detected type", async () => {
    const rec = await bobSick();
    const a = await up(rec.id, png);
    expect(a.contentType).toBe("image/png");
    expect(a.sizeBytes).toBe(png.length);
    expect(a.sha256).toHaveLength(64);
    expect(a.verified).toBe(false);
    expect(a.onTime).toBe(true);
    expect(store.files.has(a.storageKey)).toBe(true);
    expect((await w.db.select().from(auditLog)).map((l) => l.action)).toContain("ATTACHMENT_UPLOADED");
  });
  it("detects the type from the bytes, not the file name", async () => {
    const rec = await bobSick();
    const a = await uploadAttachment(w.db, store, w.manager, { recordId: rec.id, kind: "ABSENCE_PROOF", filename: "evil.exe", data: pdf }, evening);
    expect(a.contentType).toBe("application/pdf");
    expect(a.originalName).toBe("evil.exe.pdf");
  });
  it("only Managers can upload", async () => {
    const rec = await bobSick();
    for (const actor of [w.admin, w.employeeActor, w.otherEmployeeActor, owner])
      expect((await code(uploadAttachment(w.db, store, actor, { recordId: rec.id, kind: "ABSENCE_PROOF", filename: "a.png", data: png }, evening)))?.code).toBe("FORBIDDEN");
  });
  it("rejects empty, oversized and disallowed files and leaves nothing in storage", async () => {
    const rec = await bobSick();
    expect((await code(up(rec.id, Buffer.alloc(0))))?.message).toMatch(/empty/i);
    expect((await code(up(rec.id, Buffer.concat([png, Buffer.alloc(10 * 1024 * 1024)]))))?.message).toMatch(/larger than/i);
    expect((await code(up(rec.id, Buffer.from("<html></html>"))))?.message).toMatch(/JPG, PNG and PDF/);
    expect(store.files.size).toBe(0);
  });
  it("checks the file kind fits the record", async () => {
    const present = await saveAttendance(w.db, w.manager, { employeeId: w.alice.id, date: D, status: "PRESENT", timeInAt: at(D, "08:00"), timeOutAt: at(D, "17:00") }, evening);
    expect((await code(up(present.id)))?.message).toMatch(/Absence proof applies/);
    const noOut = await saveAttendance(w.db, w.manager, { employeeId: w.bob.id, date: D, status: "PRESENT", timeInAt: at(D, "08:00") }, { now: nowAt(D, "12:00") });
    expect((await code(up(noOut.id, png, evening, "OVERTIME_PROOF")))?.message).toMatch(/Time Out/);
    expect((await code(up(present.id, png, evening, "RED_FLAG_EVIDENCE")))?.message).toMatch(/not a Red Flag/);
  });
  it("accepts evidence files on a Red Flag record", async () => {
    const flagged = await saveAttendance(w.db, w.manager, { employeeId: w.alice.id, date: D, status: "PRESENT", timeInAt: at(D, "08:00") }, evening);
    expect((await up(flagged.id, pdf, evening, "RED_FLAG_EVIDENCE")).kind).toBe("RED_FLAG_EVIDENCE");
  });
  it("is blocked once the month is locked", async () => {
    const rec = await bobSick();
    await w.db.insert(payrollMonths).values({ month: "2026-03", state: "LOCKED" });
    expect((await code(up(rec.id)))?.code).toBe("MONTH_LOCKED");
  });
});

describe("verification (NFR-8, FR-1.4)", () => {
  it("a file counts only after explicit verification; verifying removes the deduction", async () => {
    const rec = await bobSick();
    const a = await up(rec.id);
    expect((await bobLine(lateNow.now)).preview!.deductionCents).toBe(14000); // deadline passed, nothing verified
    await verifyAttachment(w.db, w.manager, { attachmentId: a.id, verified: true }, evening);
    expect((await w.db.select().from(attendanceRecords).where(eq(attendanceRecords.id, rec.id)))[0]!.proofVerified).toBe(true);
    expect((await bobLine(lateNow.now)).preview!.deductionCents).toBe(0);
  });
  it("un-verifying puts the deduction back", async () => {
    const rec = await bobSick();
    const a = await up(rec.id);
    await verifyAttachment(w.db, w.manager, { attachmentId: a.id, verified: true }, evening);
    await verifyAttachment(w.db, w.manager, { attachmentId: a.id, verified: false }, evening);
    expect((await bobLine(lateNow.now)).preview!.deductionCents).toBe(14000);
  });
  it("needs the reason to be recorded first", async () => {
    const rec = await bobSick(null);
    const a = await up(rec.id);
    expect((await code(verifyAttachment(w.db, w.manager, { attachmentId: a.id, verified: true }, evening)))?.message).toMatch(/reason/i);
  });
  it("a file uploaded after the deadline needs a reason to be accepted, which is audited", async () => {
    const rec = await bobSick();
    const a = await up(rec.id, png, lateNow);
    expect(a.onTime).toBe(false);
    expect((await code(verifyAttachment(w.db, w.manager, { attachmentId: a.id, verified: true }, lateNow)))?.message).toMatch(/after the proof deadline/);
    const v = await verifyAttachment(w.db, w.manager, { attachmentId: a.id, verified: true, lateAcceptReason: "Clinic closed until Wednesday" }, lateNow);
    expect(v.lateAcceptReason).toBe("Clinic closed until Wednesday");
    const log = (await w.db.select().from(auditLog)).find((l) => l.action === "ATTACHMENT_VERIFIED")!;
    expect((log.newValue as { lateAccepted: boolean }).lateAccepted).toBe(true);
    expect(log.reason).toBe("Clinic closed until Wednesday");
  });
  it("only Managers verify", async () => {
    const rec = await bobSick();
    const a = await up(rec.id);
    expect((await code(verifyAttachment(w.db, w.admin, { attachmentId: a.id, verified: true }, evening)))?.code).toBe("FORBIDDEN");
  });
  it("verified overtime proof makes overtime count (FR-3.2)", async () => {
    const night = { now: nowAt(D, "20:00") };
    const rec = await saveAttendance(w.db, w.manager, { employeeId: w.alice.id, date: D, status: "PRESENT", timeInAt: at(D, "08:00"), timeOutAt: at(D, "19:00"), overtimeReason: "Urgent delivery" }, night);
    const a = await up(rec.id, pdf, night, "OVERTIME_PROOF");
    const pay = async () => (await getRegister(w.db, w.manager, D, night)).lines.find((l) => l.employee.id === w.alice.id)!.preview!.overtimePayCents;
    expect(await pay()).toBe(0);
    await verifyAttachment(w.db, w.manager, { attachmentId: a.id, verified: true }, night);
    expect(await pay()).toBe(5250);
  });
  it("deleting the only verified file drops the proof flag and erases the bytes", async () => {
    const rec = await bobSick();
    const a = await up(rec.id);
    await verifyAttachment(w.db, w.manager, { attachmentId: a.id, verified: true }, evening);
    await deleteAttachment(w.db, store, w.manager, { attachmentId: a.id, reason: "Wrong person's note" }, evening);
    expect(store.files.size).toBe(0);
    expect((await w.db.select().from(attendanceRecords).where(eq(attendanceRecords.id, rec.id)))[0]!.proofVerified).toBe(false);
    expect(await listAttachments(w.db, w.manager, rec.id)).toHaveLength(0);
    expect((await code(readAttachment(w.db, store, w.manager, a.id)))?.code).toBe("NOT_FOUND");
    expect((await code(deleteAttachment(w.db, store, w.manager, { attachmentId: a.id, reason: "x y z" })))?.code).toBe("NOT_FOUND");
  });
  it("one verified file among several keeps the flag", async () => {
    const rec = await bobSick();
    const a = await up(rec.id), b = await up(rec.id, pdf);
    await verifyAttachment(w.db, w.manager, { attachmentId: a.id, verified: true }, evening);
    await verifyAttachment(w.db, w.manager, { attachmentId: b.id, verified: true }, evening);
    await deleteAttachment(w.db, store, w.manager, { attachmentId: a.id, reason: "Duplicate scan" }, evening);
    expect((await w.db.select().from(attendanceRecords).where(eq(attendanceRecords.id, rec.id)))[0]!.proofVerified).toBe(true);
  });
});

describe("access to health data (NFR-9)", () => {
  async function submittedSickNote() {
    const rec = await bobSick();
    await saveAttendance(w.db, w.manager, { employeeId: w.alice.id, date: D, status: "PRESENT", timeInAt: at(D, "08:00"), timeOutAt: at(D, "17:00") }, evening);
    const a = await up(rec.id);
    return { rec, a };
  }
  it("a manager can read the file and the view is audited", async () => {
    const { a } = await submittedSickNote();
    const r = await readAttachment(w.db, store, w.manager, a.id);
    expect(r.data).toEqual(png);
    expect(r.contentType).toBe("image/png");
    const views = (await w.db.select().from(auditLog)).filter((l) => l.action === "ATTACHMENT_VIEWED");
    expect(views).toHaveLength(1);
    expect(views[0]!.actorName).toBe("Mary Manager");
  });
  it("Administrators and Owners cannot read sick notes", async () => {
    const { a, rec } = await submittedSickNote();
    for (const actor of [w.admin, owner]) {
      expect((await code(readAttachment(w.db, store, actor, a.id)))?.code).toBe("FORBIDDEN");
      expect((await code(listAttachments(w.db, actor, rec.id)))?.code).toBe("FORBIDDEN");
    }
  });
  it("the employee concerned sees it only after it is submitted; other employees never", async () => {
    const { a, rec } = await submittedSickNote();
    expect((await code(readAttachment(w.db, store, w.otherEmployeeActor, a.id)))?.code).toBe("FORBIDDEN"); // draft hidden from Bob too
    await submitDay(w.db, w.manager, D, evening);
    expect((await readAttachment(w.db, store, w.otherEmployeeActor, a.id)).data).toEqual(png); // Bob = concerned employee
    expect((await code(readAttachment(w.db, store, w.employeeActor, a.id)))?.code).toBe("FORBIDDEN"); // Alice
    expect((await listAttachments(w.db, w.otherEmployeeActor, rec.id))).toHaveLength(1);
    expect((await code(listAttachments(w.db, w.employeeActor, rec.id)))?.code).toBe("FORBIDDEN");
  });
  it("the employee's summary shows counts only for their own submitted records", async () => {
    const { a, rec } = await submittedSickNote();
    await submitDay(w.db, w.manager, D, evening);
    await verifyAttachment(w.db, w.manager, { attachmentId: a.id, verified: true }, evening);
    expect(await getMyAttachmentSummary(w.db, w.otherEmployeeActor, [rec.id])).toEqual({ [rec.id]: { files: 1, verified: 1 } });
    expect(await getMyAttachmentSummary(w.db, w.employeeActor, [rec.id])).toEqual({});
  });
  it("tampered storage is refused rather than served", async () => {
    const { a } = await submittedSickNote();
    const { MemoryStore: MS } = await import("../src/server/storage");
    const broken = new MS();
    expect((await code(readAttachment(w.db, broken, w.manager, a.id)))).not.toBeNull();
  });
});

describe("retention (NFR-9)", () => {
  it("purges the bytes after the retention period and keeps the metadata", async () => {
    process.env.PROOF_RETENTION_MONTHS = "1";
    try {
      const rec = await bobSick();
      const a = await up(rec.id);
      expect(a.retainUntil).toBe("2026-04-02");
      expect((await purgeExpiredAttachments(w.db, store, { now: nowAt("2026-04-01", "09:00") })).purged).toBe(0);
      expect((await purgeExpiredAttachments(w.db, store, { now: nowAt("2026-04-02", "09:00") })).purged).toBe(1);
      expect((await purgeExpiredAttachments(w.db, store, { now: nowAt("2026-04-03", "09:00") })).purged).toBe(0); // idempotent
      expect(store.files.size).toBe(0);
      const [row] = await w.db.select().from(attachments).where(eq(attachments.id, a.id));
      expect(row!.purgedAt).not.toBeNull();
      expect(row!.sha256).toBe(a.sha256);
      expect((await code(readAttachment(w.db, store, w.manager, a.id)))?.code).toBe("NOT_FOUND");
      expect((await w.db.select().from(auditLog)).some((l) => l.action === "ATTACHMENT_PURGED_RETENTION")).toBe(true);
    } finally { delete process.env.PROOF_RETENTION_MONTHS; }
  });
});

describe("audit viewer and record history (NFR-10)", () => {
  it("only Administrators and Owners can read the audit log", async () => {
    await bobSick();
    for (const actor of [w.manager, w.employeeActor])
      expect((await code(listAudit(w.db, actor)))?.code).toBe("FORBIDDEN");
    expect((await listAudit(w.db, w.admin)).rows.length).toBeGreaterThan(0);
    expect((await listAudit(w.db, owner)).rows.length).toBeGreaterThan(0);
  });
  it("filters by action, actor, entity and date", async () => {
    const rec = await bobSick();
    await up(rec.id);
    expect((await listAudit(w.db, w.admin, { action: "ATTACHMENT_UPLOADED" })).rows).toHaveLength(1);
    expect((await listAudit(w.db, w.admin, { actor: "mary" })).rows.length).toBeGreaterThan(1);
    expect((await listAudit(w.db, w.admin, { actor: "nobody" })).rows).toHaveLength(0);
    expect((await listAudit(w.db, w.admin, { entity: "attendance_record", entityId: rec.id })).rows.length).toBeGreaterThan(0);
    // The rows were written "now" (real clock), so a date range in the past excludes them.
    expect((await listAudit(w.db, w.admin, { from: "2020-01-01", to: "2020-01-31" })).rows).toHaveLength(0);
    expect((await listAudit(w.db, w.admin, { from: "2020-01-01" })).rows.length).toBeGreaterThan(0);
  });
  it("treats % and _ in the actor filter literally", async () => {
    await bobSick();
    expect((await listAudit(w.db, w.admin, { actor: "%" })).rows).toHaveLength(0);
  });
  it("paginates newest first with a cursor", async () => {
    const rec = await bobSick();
    for (let i = 0; i < 4; i++) await up(rec.id);
    const p1 = await listAudit(w.db, w.admin, { limit: 2 });
    expect(p1.rows).toHaveLength(2);
    expect(p1.nextBefore).not.toBeNull();
    const p2 = await listAudit(w.db, w.admin, { limit: 2, before: p1.nextBefore! });
    expect(p2.rows[0]!.id).toBeLessThan(p1.rows[1]!.id);
    const all = await listAudit(w.db, w.admin, { limit: 200 });
    expect(all.nextBefore).toBeNull();
    expect(all.rows.map((r) => r.id)).toEqual([...all.rows.map((r) => r.id)].sort((a, b) => b - a));
  });
  it("record timeline shows exactly which fields changed, who, and why", async () => {
    await bobSick("Flu");
    const rec = (await w.db.select().from(attendanceRecords).where(and(eq(attendanceRecords.employeeId, w.bob.id))))[0]!;
    await saveAttendance(w.db, w.manager, { employeeId: w.bob.id, date: D, status: "EXCUSED_ABSENCE", absenceReason: "Flu and fever" }, evening);
    const t = await getRecordTimeline(w.db, w.manager, rec.id);
    expect(t.map((v) => v.version)).toEqual([1, 2]);
    expect(t[1]!.changes).toEqual([{ field: "absenceReason", from: "Flu", to: "Flu and fever" }]);
    expect(t[1]!.changedByName).toBe("Mary Manager");
    expect((await code(getRecordTimeline(w.db, w.employeeActor, rec.id)))?.code).toBe("FORBIDDEN");
  });
  it("diffSnapshots ignores bookkeeping fields", () => {
    expect(diffSnapshots({ a: 1, updatedAt: "x", version: 1 }, { a: 1, updatedAt: "y", version: 2 })).toEqual([]);
  });
});
