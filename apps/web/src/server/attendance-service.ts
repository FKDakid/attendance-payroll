import {
  calculateDay, classifyDay, proofDeadlineMs, ratesFor, resolveStatus, sastMinutesOnDate, toUtcMs,
  type AttendanceStatus, type DayResult,
} from "attendance-payroll-engine";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { alerts, attendanceRecords, attendanceVersions, employees, leavePlanDays } from "../db/schema";
import { listAttachmentsForRecords } from "./attachment-service";
import { clearRedFlagAlerts, ensureRedFlagAlert, writeAudit, writeVersion } from "./audit";
import {
  SYSTEM_ACTOR, assertManager, assertMonthEditable, assertStaff, clock, fullName, loadConfig, publicEmployee, sastToday,
  toEngineEmployee, toEngineRecord, type Actor, type AttendanceRow, type EmployeeRow, type Opts, type PublicEmployee,
} from "./common";
import { DomainError } from "./errors";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const isoInstant = z.string().datetime({ offset: true });

/** Statuses a manager may enter. LATE and RED_FLAG are set by the system from the clock times. */
export const SaveAttendanceInput = z.object({
  employeeId: z.string().uuid(),
  date: isoDate,
  status: z.enum(["PRESENT", "HALF_DAY", "LEAVE", "EXCUSED_ABSENCE", "UNEXCUSED_ABSENCE"]),
  timeInAt: isoInstant.nullish(),
  timeOutAt: isoInstant.nullish(),
  absenceReason: z.string().trim().max(500).nullish(),
  absenceProofNote: z.string().trim().max(500).nullish(),
  overtimeReason: z.string().trim().max(500).nullish(),
  overtimeProofNote: z.string().trim().max(500).nullish(),
  /** Device clock at the moment of entry (NFR-12). */
  deviceTimestamp: isoInstant.nullish(),
  /**
   * The record version the client last saw (0 = none). Sent by offline-queued saves so that a change made by someone else
   * in the meantime is reported as a conflict instead of being silently overwritten (NFR-11).
   */
  baseVersion: z.number().int().min(0).nullish(),
  /** Mandatory when editing a Submitted or Verified record (FR-1.2a, NFR-13). */
  reason: z.string().trim().max(500).nullish(),
});
export type SaveAttendanceInput = z.infer<typeof SaveAttendanceInput>;

const bad = (msg: string, details?: unknown) => new DomainError("VALIDATION", msg, details);
const blank = (s: string | null | undefined) => (s == null || s.trim() === "" ? null : s.trim());

async function getEmployee(db: Db, id: string): Promise<EmployeeRow> {
  const [e] = await db.select().from(employees).where(eq(employees.id, id));
  if (!e) throw new DomainError("NOT_FOUND", "Employee not found.");
  return e;
}

/** Reasons required before a day can be submitted (FR-1.2). Proof itself may still be pending. */
function submissionProblems(row: AttendanceRow, status: AttendanceStatus): string[] {
  const p: string[] = [];
  if (["LATE", "HALF_DAY", "EXCUSED_ABSENCE", "UNEXCUSED_ABSENCE"].includes(status) && !row.absenceReason?.trim())
    p.push("A reason is required.");
  return p;
}

/* ------------------------------------------------------------------ */
/* Mark attendance (create or edit)                                     */
/* ------------------------------------------------------------------ */
export async function saveAttendance(
  db: Db, actor: Actor, raw: SaveAttendanceInput, opts?: Opts,
): Promise<AttendanceRow> {
  assertManager(actor);
  const input = SaveAttendanceInput.parse(raw);
  const now = clock(opts);
  const emp = await getEmployee(db, input.employeeId);
  const config = await loadConfig(db);

  if (!emp.active) throw bad("Employee is not active.");
  if (input.date < emp.employmentStart || (emp.employmentEnd && input.date > emp.employmentEnd))
    throw bad("Date is outside the employee's employment period.");
  if (input.date > sastToday(now)) throw bad("Attendance cannot be recorded for a future date.");
  await assertMonthEditable(db, input.date);

  const dayType = classifyDay(input.date, config); // server decides; the client is never trusted (NFR-11)
  const timeIn = input.timeInAt ? new Date(input.timeInAt) : null;
  const timeOut = input.timeOutAt ? new Date(input.timeOutAt) : null;

  if (timeOut && !timeIn) throw bad("Time Out needs a Time In.");
  if (timeIn) {
    const m = sastMinutesOnDate(timeIn.getTime(), input.date);
    if (m < 0 || m >= 1440) throw bad("Time In must fall on the attendance date (a shift belongs to the day it started).");
    if (timeIn.getTime() > now.getTime() + 5 * 60_000) throw bad("Time In is in the future.");
  }
  if (timeIn && timeOut) {
    if (timeOut <= timeIn) throw bad("Time Out must be after Time In.");
    if (timeOut.getTime() - timeIn.getTime() > 24 * 3_600_000) throw bad("A shift cannot be longer than 24 hours.");
    if (timeOut.getTime() > now.getTime() + 5 * 60_000) throw bad("Time Out is in the future.");
  }

  const absence = ["LEAVE", "EXCUSED_ABSENCE", "UNEXCUSED_ABSENCE"].includes(input.status);
  if (absence && (timeIn || timeOut)) throw bad("An absence or leave day cannot have clock times.");
  if (!absence && !timeIn) throw bad("Time In is required for a day worked.");
  if (input.status === "HALF_DAY" && !timeOut) throw bad("A Half-Day needs both Time In and Time Out.");
  if (dayType !== "WORKING_DAY" && input.status !== "PRESENT")
    throw bad("Only worked time can be recorded on a rest day or public holiday; absences do not apply.");

  // FR-2.7: Leave exists only on a confirmed plan; a confirmed leave day cannot be recorded as anything else.
  const [planDay] = await db.select().from(leavePlanDays)
    .where(and(eq(leavePlanDays.employeeId, emp.id), eq(leavePlanDays.date, input.date)));
  if (input.status === "LEAVE" && !planDay)
    throw bad("Leave can only be recorded on a day covered by a leave plan confirmed by both manager and employee (FR-2.7).");
  if (planDay && input.status !== "LEAVE")
    throw bad("This day is part of a confirmed leave block, whose dates are locked (FR-2.6). Cancel the plan before the block starts to change it.");

  // System-derived status: Late (FR-1.5) and Red Flag (FR-1.3).
  const status = resolveStatus(
    {
      date: input.date, dayType, status: input.status, workflowState: "DRAFT",
      timeInMinutes: timeIn ? sastMinutesOnDate(timeIn.getTime(), input.date) : undefined,
      timeOutMinutes: timeOut ? sastMinutesOnDate(timeOut.getTime(), input.date) : undefined,
    },
    toEngineEmployee(emp), config, { monthLocked: false, asOfMs: now.getTime() },
  );

  return db.transaction(async (tx0) => {
    const tx = tx0 as unknown as Db;
    const [existing] = await tx
      .select().from(attendanceRecords)
      .where(and(eq(attendanceRecords.employeeId, emp.id), eq(attendanceRecords.date, input.date)));

    const fields = {
      dayType, status,
      timeInAt: timeIn, timeInSource: timeIn ? ("MANAGER" as const) : null, // section 3.3: managers only for now
      timeOutAt: timeOut, timeOutSource: timeOut ? ("MANAGER" as const) : null,
      absenceReason: blank(input.absenceReason),
      absenceProofNote: blank(input.absenceProofNote),
      overtimeReason: blank(input.overtimeReason),
      overtimeProofNote: blank(input.overtimeProofNote),
      leavePlanConfirmed: !!planDay, // FR-2.2a, set only by the leave module
      deviceTimestamp: input.deviceTimestamp ? new Date(input.deviceTimestamp) : null,
      serverReceivedAt: now,
      updatedAt: now,
      recordedBy: actor.id,
      recordedByName: actor.fullName,
    };

    if (!existing && input.baseVersion != null && input.baseVersion !== 0)
      throw new DomainError("CONFLICT", "This record no longer exists as you last saw it. Reload and try again.");
    if (!existing) {
      const [row] = await tx.insert(attendanceRecords)
        .values({ employeeId: emp.id, date: input.date, workflowState: "DRAFT", version: 1,
          proofVerified: false, overtimeProofVerified: false, redFlagEvidenceVerified: false, ...fields })
        .returning();
      await writeVersion(tx, actor, row!, input.reason);
      await writeAudit(tx, actor, "ATTENDANCE_CREATED", "attendance_record", row!.id, null, row);
      if (row!.status === "RED_FLAG") await ensureRedFlagAlert(tx, row!, fullName(emp));
      return row!;
    }

    // Replaying a save that is already stored (an offline retry) changes nothing and creates no new version.
    const same = existing.status === fields.status
      && existing.timeInAt?.getTime() === fields.timeInAt?.getTime() && existing.timeOutAt?.getTime() === fields.timeOutAt?.getTime()
      && existing.absenceReason === fields.absenceReason && existing.absenceProofNote === fields.absenceProofNote
      && existing.overtimeReason === fields.overtimeReason && existing.overtimeProofNote === fields.overtimeProofNote;
    if (same) return existing;
    if (input.baseVersion != null && input.baseVersion !== existing.version)
      throw new DomainError("CONFLICT", "This record was changed by someone else after you opened it. Reload it and re-apply your change.", { currentVersion: existing.version });

    const afterSubmission = existing.workflowState !== "DRAFT";
    if (afterSubmission && !blank(input.reason))
      throw new DomainError("REASON_REQUIRED", "Editing a submitted record needs a reason (FR-1.2a).");

    // Proof verification is tied to the text it was verified against; changing it needs re-verification.
    const absenceChanged = fields.absenceReason !== existing.absenceReason || fields.absenceProofNote !== existing.absenceProofNote
      || fields.status !== existing.status;
    const otChanged = fields.overtimeReason !== existing.overtimeReason || fields.overtimeProofNote !== existing.overtimeProofNote
      || fields.timeOutAt?.getTime() !== existing.timeOutAt?.getTime();
    const clockOutAdded = !!fields.timeOutAt && !existing.timeOutAt;

    const [row] = await tx.update(attendanceRecords)
      .set({
        ...fields,
        version: existing.version + 1,
        // Edits after submission go back to Submitted for re-verification.
        workflowState: afterSubmission ? "SUBMITTED" : "DRAFT",
        verifiedBy: afterSubmission ? null : existing.verifiedBy,
        verifiedByName: afterSubmission ? null : existing.verifiedByName,
        verifiedAt: afterSubmission ? null : existing.verifiedAt,
        proofVerified: absenceChanged ? false : existing.proofVerified,
        overtimeProofVerified: otChanged ? false : existing.overtimeProofVerified,
        redFlagEvidenceNote: existing.redFlagEvidenceNote,
        redFlagEvidenceVerified: existing.redFlagEvidenceVerified,
      })
      .where(eq(attendanceRecords.id, existing.id))
      .returning();
    await writeVersion(tx, actor, row!, input.reason);
    await writeAudit(tx, actor, afterSubmission ? "ATTENDANCE_EDITED_AFTER_SUBMISSION" : "ATTENDANCE_UPDATED",
      "attendance_record", row!.id, existing, row, input.reason);
    if (row!.status === "RED_FLAG") await ensureRedFlagAlert(tx, row!, fullName(emp));
    else if (existing.status === "RED_FLAG" || clockOutAdded) await clearRedFlagAlerts(tx, row!.id);
    return row!;
  });
}

/* ------------------------------------------------------------------ */
/* Submit day / verify (FR-1.2a)                                        */
/* ------------------------------------------------------------------ */
export async function submitDay(db: Db, actor: Actor, date: string, opts?: Opts): Promise<{ submitted: number }> {
  assertManager(actor);
  isoDate.parse(date);
  const now = clock(opts);
  if (date > sastToday(now)) throw bad("A future day cannot be submitted.");
  await assertMonthEditable(db, date);
  const config = await loadConfig(db);

  const staff = (await db.select().from(employees).where(eq(employees.active, true)))
    .filter((e) => e.employmentStart <= date && (!e.employmentEnd || e.employmentEnd >= date));
  const rows = await db.select().from(attendanceRecords).where(eq(attendanceRecords.date, date));
  const byEmp = new Map(rows.map((r) => [r.employeeId, r]));

  const problems: { employeeId: string; name: string; problems: string[] }[] = [];
  if (classifyDay(date, config) === "WORKING_DAY") {
    const missing = staff.filter((e) => !byEmp.has(e.id));
    if (missing.length)
      throw new DomainError("INCOMPLETE_REGISTER", "Every employee needs a record before the day can be submitted.",
        missing.map((e) => ({ employeeId: e.id, name: fullName(e) })));
  }

  const drafts = rows.filter((r) => r.workflowState === "DRAFT");
  const resolved: { row: AttendanceRow; status: AttendanceStatus }[] = [];
  for (const row of drafts) {
    const emp = staff.find((e) => e.id === row.employeeId) ?? (await getEmployee(db, row.employeeId));
    const status = resolveStatus(toEngineRecord(row), toEngineEmployee(emp), config, { monthLocked: false, asOfMs: now.getTime() });
    const p = submissionProblems(row, status);
    if (row.timeInAt && !row.timeOutAt && status !== "RED_FLAG") p.push("Clock-off is not due yet.");
    if (p.length) problems.push({ employeeId: emp.id, name: fullName(emp), problems: p });
    resolved.push({ row, status });
  }
  if (problems.length) throw new DomainError("VALIDATION", "Some records are incomplete.", problems);

  await db.transaction(async (tx0) => {
    const tx = tx0 as unknown as Db;
    for (const { row, status } of resolved) {
      const [next] = await tx.update(attendanceRecords)
        .set({ status, workflowState: "SUBMITTED", version: row.version + 1, updatedAt: now })
        .where(eq(attendanceRecords.id, row.id)).returning();
      await writeVersion(tx, actor, next!, "Day submitted");
      await writeAudit(tx, actor, "DAY_SUBMITTED", "attendance_record", row.id, row, next);
      if (status === "RED_FLAG") {
        const emp = staff.find((e) => e.id === row.employeeId)!;
        await ensureRedFlagAlert(tx, next!, fullName(emp));
      }
    }
  });
  return { submitted: resolved.length };
}

export async function verifyRecords(db: Db, actor: Actor, recordIds: string[], opts?: Opts): Promise<{ verified: number }> {
  assertManager(actor);
  if (!recordIds.length) return { verified: 0 };
  const now = clock(opts);
  const rows = await db.select().from(attendanceRecords).where(inArray(attendanceRecords.id, recordIds));
  if (rows.length !== recordIds.length) throw new DomainError("NOT_FOUND", "Some records were not found.");
  for (const r of rows) {
    await assertMonthEditable(db, r.date);
    if (r.workflowState !== "SUBMITTED")
      throw new DomainError("BAD_STATE", `Only Submitted records can be verified (record for ${r.date} is ${r.workflowState}).`);
  }
  await db.transaction(async (tx0) => {
    const tx = tx0 as unknown as Db;
    for (const r of rows) {
      const [next] = await tx.update(attendanceRecords)
        .set({ workflowState: "VERIFIED", verifiedBy: actor.id, verifiedByName: actor.fullName, verifiedAt: now,
          version: r.version + 1, updatedAt: now })
        .where(eq(attendanceRecords.id, r.id)).returning();
      await writeVersion(tx, actor, next!, "Verified");
      await writeAudit(tx, actor, "RECORD_VERIFIED", "attendance_record", r.id, r, next);
    }
  });
  return { verified: rows.length };
}

export async function verifyDay(db: Db, actor: Actor, date: string, opts?: Opts) {
  assertManager(actor);
  const rows = await db.select({ id: attendanceRecords.id }).from(attendanceRecords)
    .where(and(eq(attendanceRecords.date, date), eq(attendanceRecords.workflowState, "SUBMITTED")));
  return verifyRecords(db, actor, rows.map((r) => r.id), opts);
}

/* ------------------------------------------------------------------ */
/* Red flags (FR-1.3)                                                   */
/* ------------------------------------------------------------------ */

/**
 * Finds records with a Time In and no Time Out once the shift window has ended, flips them to
 * Red Flag and raises an alert. Safe to run repeatedly (cron every few minutes, and on register load).
 */
export async function sweepRedFlags(db: Db, opts?: Opts, actor: Actor = SYSTEM_ACTOR): Promise<{ flagged: number }> {
  const now = clock(opts);
  const config = await loadConfig(db);
  const candidates = await db.select({ r: attendanceRecords, e: employees })
    .from(attendanceRecords).innerJoin(employees, eq(employees.id, attendanceRecords.employeeId))
    .where(and(isNotNull(attendanceRecords.timeInAt), isNull(attendanceRecords.timeOutAt),
      inArray(attendanceRecords.status, ["PRESENT", "LATE"]),
      lte(attendanceRecords.date, sastToday(now))));
  let flagged = 0;
  for (const { r, e } of candidates) {
    const { shiftEndMinutes } = ratesFor(toEngineEmployee(e), config);
    const dueAt = toUtcMs(r.date) - 120 * 60_000 + shiftEndMinutes * 60_000;
    if (now.getTime() < dueAt) continue;
    try { await assertMonthEditable(db, r.date); } catch { continue; }
    await db.transaction(async (tx0) => {
      const tx = tx0 as unknown as Db;
      const [next] = await tx.update(attendanceRecords)
        .set({ status: "RED_FLAG", version: r.version + 1, updatedAt: now })
        .where(and(eq(attendanceRecords.id, r.id), inArray(attendanceRecords.status, ["PRESENT", "LATE"]))).returning();
      if (!next) return;
      await writeVersion(tx, actor, next, "Missing clock-off at shift end");
      await writeAudit(tx, actor, "RED_FLAG_RAISED", "attendance_record", r.id, r, next);
      await ensureRedFlagAlert(tx, next, fullName(e));
      flagged++;
    });
  }
  return { flagged };
}

const ResolveInput = z.object({
  recordId: z.string().uuid(),
  /** true = evidence confirms the employee worked the shift. */
  confirmed: z.boolean(),
  evidenceNote: z.string().trim().min(5, "Describe the evidence (witness statement, task log, access record).").max(1000),
});

/**
 * Manager investigation outcome. Confirmed: the day is credited in full and overtime stays 0.
 * Not confirmed: the note is kept, the flag stays open, and E140 is deducted at lock unless cleared earlier.
 */
export async function resolveRedFlag(db: Db, actor: Actor, raw: z.input<typeof ResolveInput>, opts?: Opts): Promise<AttendanceRow> {
  assertManager(actor);
  const input = ResolveInput.parse(raw);
  const now = clock(opts);
  const [row] = await db.select().from(attendanceRecords).where(eq(attendanceRecords.id, input.recordId));
  if (!row) throw new DomainError("NOT_FOUND", "Record not found.");
  if (row.status !== "RED_FLAG") throw new DomainError("BAD_STATE", "This record is not a Red Flag.");
  await assertMonthEditable(db, row.date);
  const lateEvidence = now.getTime() >= proofDeadlineMs(row.date);

  return db.transaction(async (tx0) => {
    const tx = tx0 as unknown as Db;
    const [next] = await tx.update(attendanceRecords)
      .set({ redFlagEvidenceNote: input.evidenceNote, redFlagEvidenceVerified: input.confirmed,
        version: row.version + 1, updatedAt: now })
      .where(eq(attendanceRecords.id, row.id)).returning();
    await writeVersion(tx, actor, next!, input.evidenceNote);
    await writeAudit(tx, actor, input.confirmed ? "RED_FLAG_CONFIRMED_WORKED" : "RED_FLAG_EVIDENCE_REJECTED",
      "attendance_record", row.id, row, { ...next, lateEvidence }, input.evidenceNote);
    if (input.confirmed) await clearRedFlagAlerts(tx, row.id);
    return next!;
  });
}

/* ------------------------------------------------------------------ */
/* Proof verification (FR-1.4, FR-3.2). File uploads arrive in step 4.  */
/* ------------------------------------------------------------------ */
export async function setProofVerification(
  db: Db, actor: Actor,
  input: { recordId: string; kind: "ABSENCE" | "OVERTIME"; verified: boolean }, opts?: Opts,
): Promise<AttendanceRow> {
  assertManager(actor);
  const now = clock(opts);
  const [row] = await db.select().from(attendanceRecords).where(eq(attendanceRecords.id, input.recordId));
  if (!row) throw new DomainError("NOT_FOUND", "Record not found.");
  await assertMonthEditable(db, row.date);
  if (input.verified) {
    if (input.kind === "ABSENCE" && !(row.absenceReason?.trim() && row.absenceProofNote?.trim()))
      throw bad("Both an absence reason and proof must be recorded before proof can be verified.");
    if (input.kind === "OVERTIME" && !(row.overtimeReason?.trim() && row.overtimeProofNote?.trim()))
      throw bad("Both an overtime reason and proof must be recorded before proof can be verified (FR-3.2).");
  }
  const patch = input.kind === "ABSENCE" ? { proofVerified: input.verified } : { overtimeProofVerified: input.verified };
  return db.transaction(async (tx0) => {
    const tx = tx0 as unknown as Db;
    const [next] = await tx.update(attendanceRecords)
      .set({ ...patch, version: row.version + 1, updatedAt: now })
      .where(eq(attendanceRecords.id, row.id)).returning();
    await writeVersion(tx, actor, next!, `${input.kind} proof ${input.verified ? "verified" : "unverified"}`);
    await writeAudit(tx, actor, input.kind === "ABSENCE" ? "ABSENCE_PROOF_VERIFICATION" : "OVERTIME_PROOF_VERIFICATION",
      "attendance_record", row.id, row, next);
    return next!;
  });
}

/* ------------------------------------------------------------------ */
/* Reads                                                                */
/* ------------------------------------------------------------------ */
export interface RegisterLine {
  employee: PublicEmployee;
  name: string;
  record: AttendanceRow | null;
  /** Proof file metadata (Managers only, NFR-9). */
  attachments: Awaited<ReturnType<typeof listAttachmentsForRecords>>[string];
  /** True when the day belongs to a confirmed leave block (dates locked, FR-2.6). */
  onLeavePlan: boolean;
  /** Engine preview of pay effects. Not final until the month is locked. */
  preview: DayResult | null;
  proofDeadline: string;
  /** What this person earns per hour and per day (4 d.p. units / cents), from their own salary and shift. */
  rates: { hourlyUnits: number; dailyCents: number };
}

export async function getRegister(db: Db, actor: Actor, date: string, opts?: Opts): Promise<{
  date: string; dayType: string; lines: RegisterLine[]; counts: Record<string, number>;
}> {
  assertStaff(actor);
  isoDate.parse(date);
  const now = clock(opts);
  const config = await loadConfig(db);
  const staff = (await db.select().from(employees).where(eq(employees.active, true)).orderBy(asc(employees.surname), asc(employees.firstName)))
    .filter((e) => e.employmentStart <= date && (!e.employmentEnd || e.employmentEnd >= date));
  const rows = await db.select().from(attendanceRecords).where(eq(attendanceRecords.date, date));
  const byEmp = new Map(rows.map((r) => [r.employeeId, r]));
  const onLeave = new Set((await db.select({ e: leavePlanDays.employeeId }).from(leavePlanDays).where(eq(leavePlanDays.date, date))).map((x) => x.e));

  const files = await listAttachmentsForRecords(db, actor, rows.map((r) => r.id));
  const lines: RegisterLine[] = staff.map((e) => {
    const rec = byEmp.get(e.id) ?? null;
    return {
      employee: publicEmployee(e), name: fullName(e), record: rec, attachments: rec ? (files[rec.id] ?? []) : [], onLeavePlan: onLeave.has(e.id),
      preview: rec ? calculateDay(toEngineRecord(rec), toEngineEmployee(e), config, { monthLocked: false, asOfMs: now.getTime() }) : null,
      proofDeadline: new Date(proofDeadlineMs(date)).toISOString(),
      rates: (({ hourlyUnits, dailyCents }) => ({ hourlyUnits, dailyCents }))(ratesFor(toEngineEmployee(e), config)),
    };
  });
  const counts: Record<string, number> = { DRAFT: 0, SUBMITTED: 0, VERIFIED: 0, MISSING: 0 };
  for (const l of lines) counts[l.record ? l.record.workflowState : "MISSING"]!++;
  return { date, dayType: classifyDay(date, config), lines, counts };
}

/** NFR-5: employees see only their own Submitted/Verified records. Drafts stay hidden. */
export async function getMyAttendance(db: Db, actor: Actor, from: string, to: string) {
  if (actor.role !== "EMPLOYEE" || !actor.employeeId) throw new DomainError("FORBIDDEN", "Employee access only.");
  return db.select().from(attendanceRecords)
    .where(and(eq(attendanceRecords.employeeId, actor.employeeId),
      inArray(attendanceRecords.workflowState, ["SUBMITTED", "VERIFIED"]),
      gte(attendanceRecords.date, from), lte(attendanceRecords.date, to)))
    .orderBy(desc(attendanceRecords.date));
}

export async function listOpenAlerts(db: Db, actor: Actor) {
  assertManager(actor);
  return db.select({ alert: alerts, record: attendanceRecords, employee: employees })
    .from(alerts)
    .innerJoin(attendanceRecords, eq(attendanceRecords.id, alerts.recordId))
    .innerJoin(employees, eq(employees.id, attendanceRecords.employeeId))
    .where(isNull(alerts.clearedAt))
    .orderBy(asc(attendanceRecords.date))
    .then((rows) => rows.map((r) => ({ ...r, name: fullName(r.employee), deadline: new Date(proofDeadlineMs(r.record.date)).toISOString() })));
}

export async function getRecordHistory(db: Db, actor: Actor, recordId: string) {
  assertStaff(actor);
  return db.select().from(attendanceVersions).where(eq(attendanceVersions.recordId, recordId)).orderBy(asc(attendanceVersions.version));
}
