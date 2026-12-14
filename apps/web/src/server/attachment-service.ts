import { proofDeadlineMs } from "attendance-payroll-engine";
import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, lte, ne } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { attachments, attendanceRecords } from "../db/schema";
import { writeAudit, writeVersion } from "./audit";
import {
  SYSTEM_ACTOR, assertManager, assertMonthEditable, clock, sastToday, type Actor, type AttendanceRow, type Opts,
} from "./common";
import { DomainError } from "./errors";
import { MAX_UPLOAD_BYTES, safeFilename, sniffFile } from "./file-validate";
import { signFileLink } from "./file-links";
import type { FileStore } from "./storage";

export type AttachmentRow = typeof attachments.$inferSelect;
export type AttachmentKind = AttachmentRow["kind"];
const bad = (m: string) => new DomainError("VALIDATION", m);

/** Retention period for proof files (NFR-9). The legal period still has to be confirmed (SRS section 11). */
export function retentionMonths(): number {
  const n = Number(process.env.PROOF_RETENTION_MONTHS ?? 36);
  return Number.isInteger(n) && n > 0 ? n : 36;
}
function addMonths(date: string, months: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

async function loadRecord(db: Db, id: string): Promise<AttendanceRow> {
  const [r] = await db.select().from(attendanceRecords).where(eq(attendanceRecords.id, id));
  if (!r) throw new DomainError("NOT_FOUND", "Record not found.");
  return r;
}

/** NFR-9: sick notes are visible only to Managers and the employee concerned (never Administrators or Owners). */
function assertCanView(actor: Actor, rec: AttendanceRow): void {
  if (actor.role === "MANAGER") return;
  if (actor.role === "EMPLOYEE" && actor.employeeId === rec.employeeId && rec.workflowState !== "DRAFT") return;
  throw new DomainError("FORBIDDEN", "You do not have access to this proof.");
}

/* ------------------------------------------------------------------ */
export async function uploadAttachment(
  db: Db, store: FileStore, actor: Actor,
  input: { recordId: string; kind: AttachmentKind; filename: string; data: Buffer }, opts?: Opts,
): Promise<AttachmentRow> {
  assertManager(actor);
  const kind = z.enum(["ABSENCE_PROOF", "OVERTIME_PROOF", "RED_FLAG_EVIDENCE"]).parse(input.kind);
  const now = clock(opts);
  const rec = await loadRecord(db, input.recordId);
  await assertMonthEditable(db, rec.date);

  if (input.data.length === 0) throw bad("The file is empty.");
  if (input.data.length > MAX_UPLOAD_BYTES) throw bad(`The file is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);
  const type = sniffFile(input.data);
  if (!type) throw bad("Only JPG, PNG and PDF files are accepted.");

  if (kind === "ABSENCE_PROOF" && ["PRESENT", "LEAVE"].includes(rec.status))
    throw bad("Absence proof applies to Late, Half-Day, Red Flag and absence records; Leave is covered by its confirmed plan.");
  if (kind === "OVERTIME_PROOF" && !rec.timeOutAt) throw bad("Overtime proof needs a recorded Time Out.");
  if (kind === "RED_FLAG_EVIDENCE" && rec.status !== "RED_FLAG") throw bad("This record is not a Red Flag.");

  const key = randomUUID();
  await store.put(key, input.data);
  try {
    return await db.transaction(async (tx0) => {
      const tx = tx0 as unknown as Db;
      const [row] = await tx.insert(attachments).values({
        recordId: rec.id, kind, storageKey: key, originalName: safeFilename(input.filename, type.ext),
        contentType: type.contentType, sizeBytes: input.data.length,
        sha256: createHash("sha256").update(input.data).digest("hex"),
        uploadedBy: actor.id, uploadedByName: actor.fullName, uploadedAt: now,
        onTime: now.getTime() < proofDeadlineMs(rec.date),
        retainUntil: addMonths(sastToday(now), retentionMonths()),
      }).returning();
      await writeAudit(tx, actor, "ATTACHMENT_UPLOADED", "attachment", row!.id,
        null, { recordId: rec.id, kind, name: row!.originalName, sha256: row!.sha256, onTime: row!.onTime });
      return row!;
    });
  } catch (e) {
    await store.delete(key); // never leave an orphaned encrypted file behind
    throw e;
  }
}

/** Metadata only (no bytes). Employees see only their own non-draft records' files (NFR-5/9). */
export async function listAttachments(db: Db, actor: Actor, recordId: string): Promise<AttachmentRow[]> {
  const rec = await loadRecord(db, recordId);
  assertCanView(actor, rec);
  return db.select().from(attachments)
    .where(and(eq(attachments.recordId, recordId), isNull(attachments.deletedAt)))
    .orderBy(asc(attachments.uploadedAt));
}

/**
 * Explicit manager verification (NFR-8). Verifying a file sets the record's proof flag, but only if the record has a
 * reason (FR-1.2). A file uploaded after the deadline can still be accepted, with a mandatory reason that is audited
 * (and shown in the owner reports).
 */
export async function verifyAttachment(
  db: Db, actor: Actor, input: { attachmentId: string; verified: boolean; lateAcceptReason?: string | null }, opts?: Opts,
): Promise<AttachmentRow> {
  assertManager(actor);
  const now = clock(opts);
  const [att] = await db.select().from(attachments).where(eq(attachments.id, input.attachmentId));
  if (!att || att.deletedAt) throw new DomainError("NOT_FOUND", "File not found.");
  const rec = await loadRecord(db, att.recordId);
  await assertMonthEditable(db, rec.date);
  const lateReason = input.lateAcceptReason?.trim() || null;

  if (input.verified) {
    if (att.kind === "ABSENCE_PROOF" && !rec.absenceReason?.trim()) throw bad("Record the absence reason before verifying its proof.");
    if (att.kind === "OVERTIME_PROOF" && !rec.overtimeReason?.trim()) throw bad("Record the overtime reason before verifying its proof (FR-3.2).");
    if (!att.onTime && !lateReason) throw bad("This file was uploaded after the proof deadline. Give a reason to accept it.");
  }

  return db.transaction(async (tx0) => {
    const tx = tx0 as unknown as Db;
    const [next] = await tx.update(attachments).set(input.verified
      ? { verified: true, verifiedBy: actor.id, verifiedByName: actor.fullName, verifiedAt: now, lateAcceptReason: att.onTime ? null : lateReason }
      : { verified: false, verifiedBy: null, verifiedByName: null, verifiedAt: null })
      .where(eq(attachments.id, att.id)).returning();
    await syncRecordProofFlag(tx, actor, rec, att.kind, input.verified ? "verified" : "un-verified", now);
    await writeAudit(tx, actor, input.verified ? "ATTACHMENT_VERIFIED" : "ATTACHMENT_UNVERIFIED", "attachment", att.id,
      { verified: att.verified }, { verified: next!.verified, onTime: att.onTime, lateAccepted: !att.onTime && input.verified }, lateReason);
    return next!;
  });
}

/** The record's proof flag mirrors "at least one verified, live file of that kind". */
async function syncRecordProofFlag(tx: Db, actor: Actor, rec: AttendanceRow, kind: AttachmentKind, why: string, now: Date) {
  if (kind === "RED_FLAG_EVIDENCE") return;
  const live = await tx.select().from(attachments).where(and(eq(attachments.recordId, rec.id), eq(attachments.kind, kind),
    isNull(attachments.deletedAt), eq(attachments.verified, true)));
  const want = live.length > 0;
  const [fresh] = await tx.select().from(attendanceRecords).where(eq(attendanceRecords.id, rec.id));
  const current = kind === "ABSENCE_PROOF" ? fresh!.proofVerified : fresh!.overtimeProofVerified;
  if (current === want) return;
  const [next] = await tx.update(attendanceRecords)
    .set({ ...(kind === "ABSENCE_PROOF" ? { proofVerified: want } : { overtimeProofVerified: want }), version: fresh!.version + 1, updatedAt: now })
    .where(eq(attendanceRecords.id, rec.id)).returning();
  await writeVersion(tx, actor, next!, `${kind === "ABSENCE_PROOF" ? "Absence" : "Overtime"} proof file ${why}`);
  await writeAudit(tx, actor, kind === "ABSENCE_PROOF" ? "ABSENCE_PROOF_VERIFICATION" : "OVERTIME_PROOF_VERIFICATION", "attendance_record", rec.id, fresh, next);
}

/** Removes the encrypted bytes straight away (e.g. a wrong person's sick note); metadata and hash stay for the audit trail. */
export async function deleteAttachment(
  db: Db, store: FileStore, actor: Actor, input: { attachmentId: string; reason: string }, opts?: Opts,
): Promise<void> {
  assertManager(actor);
  const reason = z.string().trim().min(3, "A reason is required").parse(input.reason);
  const now = clock(opts);
  const [att] = await db.select().from(attachments).where(eq(attachments.id, input.attachmentId));
  if (!att || att.deletedAt) throw new DomainError("NOT_FOUND", "File not found.");
  const rec = await loadRecord(db, att.recordId);
  await assertMonthEditable(db, rec.date);
  await db.transaction(async (tx0) => {
    const tx = tx0 as unknown as Db;
    await tx.update(attachments).set({ deletedAt: now, deleteReason: reason, purgedAt: now, verified: false }).where(eq(attachments.id, att.id));
    await syncRecordProofFlag(tx, actor, rec, att.kind, "removed", now);
    await writeAudit(tx, actor, "ATTACHMENT_DELETED", "attachment", att.id, { name: att.originalName, sha256: att.sha256 }, null, reason);
  });
  await store.delete(att.storageKey);
}

/** Decrypts and returns a file. Every view is audited because sick notes are health data (NFR-9). */
export async function readAttachment(
  db: Db, store: FileStore, actor: Actor, attachmentId: string,
): Promise<{ data: Buffer; contentType: string; filename: string }> {
  const [att] = await db.select().from(attachments).where(eq(attachments.id, attachmentId));
  if (!att || att.deletedAt || att.purgedAt) throw new DomainError("NOT_FOUND", "File not found.");
  assertCanView(actor, await loadRecord(db, att.recordId));
  const data = await store.get(att.storageKey);
  await writeAudit(db, actor, "ATTACHMENT_VIEWED", "attachment", att.id, null, { recordId: att.recordId, kind: att.kind });
  return { data, contentType: att.contentType, filename: att.originalName };
}

/** NFR-9 retention: removes the bytes of files past their retention date. Safe to run repeatedly. */
export async function purgeExpiredAttachments(db: Db, store: FileStore, opts?: Opts): Promise<{ purged: number }> {
  const today = sastToday(clock(opts));
  const due = await db.select().from(attachments).where(and(isNull(attachments.purgedAt), lte(attachments.retainUntil, today)));
  for (const a of due) {
    await store.delete(a.storageKey);
    await db.update(attachments).set({ purgedAt: clock(opts), verified: false }).where(eq(attachments.id, a.id));
    await writeAudit(db, SYSTEM_ACTOR, "ATTACHMENT_PURGED_RETENTION", "attachment", a.id, { name: a.originalName, sha256: a.sha256 }, null,
      `Retention period ended ${a.retainUntil}`);
  }
  return { purged: due.length };
}

/** For the employee's own proof-status column (NFR-5): counts only, never the files. */
export async function getMyAttachmentSummary(db: Db, actor: Actor, recordIds: string[]) {
  if (actor.role !== "EMPLOYEE" || !actor.employeeId) throw new DomainError("FORBIDDEN", "Employee access only.");
  if (!recordIds.length) return {} as Record<string, { files: number; verified: number }>;
  const rows = await db.select({ a: attachments, r: attendanceRecords }).from(attachments)
    .innerJoin(attendanceRecords, eq(attendanceRecords.id, attachments.recordId))
    .where(and(inArray(attachments.recordId, recordIds), isNull(attachments.deletedAt),
      eq(attendanceRecords.employeeId, actor.employeeId), ne(attendanceRecords.workflowState, "DRAFT")));
  const out: Record<string, { files: number; verified: number }> = {};
  for (const { a } of rows) {
    const s = (out[a.recordId] ??= { files: 0, verified: 0 });
    s.files++;
    if (a.verified) s.verified++;
  }
  return out;
}

/** What the browser may see: never the storage key or the hash. */
export function publicAttachment(a: AttachmentRow) {
  const { storageKey: _k, sha256: _h, uploadedBy: _u, verifiedBy: _v, ...rest } = a;
  return rest;
}

/** Metadata for several records at once, for the register. Managers only (NFR-9). */
export async function listAttachmentsForRecords(db: Db, actor: Actor, recordIds: string[]): Promise<Record<string, ReturnType<typeof publicAttachment>[]>> {
  if (actor.role !== "MANAGER" || recordIds.length === 0) return {};
  const rows = await db.select().from(attachments)
    .where(and(inArray(attachments.recordId, recordIds), isNull(attachments.deletedAt))).orderBy(asc(attachments.uploadedAt));
  const out: Record<string, ReturnType<typeof publicAttachment>[]> = {};
  for (const r of rows) (out[r.recordId] ??= []).push(publicAttachment(r));
  return out;
}

/** A 5-minute signed link, issued only to someone who may view the file. The download route checks again. */
export async function issueAttachmentLink(db: Db, actor: Actor, attachmentId: string, secret: string) {
  const [att] = await db.select().from(attachments).where(eq(attachments.id, attachmentId));
  if (!att || att.deletedAt || att.purgedAt) throw new DomainError("NOT_FOUND", "File not found.");
  assertCanView(actor, await loadRecord(db, att.recordId));
  return signFileLink(att.id, secret);
}
