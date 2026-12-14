import { calculateDay } from "attendance-payroll-engine";
import { and, asc, between, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { attendanceRecords, auditLog, employees } from "../db/schema";
import { loadConfig, toEngineEmployee, toEngineRecord, type Actor } from "./common";
import { DomainError } from "./errors";

const Range = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });
const sastStart = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - 120 * 60_000);
const sastEndExclusive = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 24 * 3_600_000 - 120 * 60_000);

/** Differences above this between device time and server-received time are flagged (NFR-12). */
export const deviceGapMinutes = (): number => Number(process.env.DEVICE_GAP_MINUTES) > 0 ? Number(process.env.DEVICE_GAP_MINUTES) : 10;

/**
 * FR-4.5 owner reports: overtime approved, edits after submission, reopen overrides, proof verifications and large
 * device-versus-server gaps. Absence reasons and proof files are deliberately not included.
 */
export async function getOwnerReport(db: Db, actor: Actor, raw: { from: string; to: string }) {
  if (!["OWNER", "ADMINISTRATOR"].includes(actor.role)) throw new DomainError("FORBIDDEN", "Only an Owner or Administrator can view owner reports.");
  const { from, to } = Range.parse(raw);
  if (to < from) throw new DomainError("VALIDATION", "The end date is before the start date.");
  const thresholdMs = deviceGapMinutes() * 60_000;
  const inRange = and(gte(auditLog.at, sastStart(from)), lte(auditLog.at, sastEndExclusive(to)));
  const audit = async (actions: string[]) => (await db.select().from(auditLog).where(and(inRange, inArray(auditLog.action, actions))).orderBy(desc(auditLog.at))
    .limit(1000)).map((a) => ({ at: a.at.toISOString(), actor: a.actorName, action: a.action, entity: a.entity, entityId: a.entityId, reason: a.reason }));

  const config = await loadConfig(db);
  const emps = new Map((await db.select().from(employees)).map((e) => [e.id, e]));
  const recs = await db.select().from(attendanceRecords).where(and(gte(attendanceRecords.date, from), lte(attendanceRecords.date, to))).orderBy(asc(attendanceRecords.date));

  const overtime = [];
  for (const r of recs) {
    if (r.workflowState !== "VERIFIED") continue;
    const e = emps.get(r.employeeId)!;
    const d = calculateDay(toEngineRecord(r), toEngineEmployee(e), config, { monthLocked: false });
    if (d.verifiedOvertimeMinutes > 0 || d.rejectedOvertimeMinutes > 0)
      overtime.push({ date: r.date, employee: toEngineEmployee(e).fullName, staffNumber: e.staffNumber, dayType: r.dayType,
        approvedMinutes: d.verifiedOvertimeMinutes, rejectedMinutes: d.rejectedOvertimeMinutes, payCents: d.overtimePayCents,
        verifiedBy: r.verifiedByName, reason: r.overtimeReason });
  }
  const deviceGaps = recs.filter((r) => r.deviceTimestamp && Math.abs(r.serverReceivedAt.getTime() - r.deviceTimestamp.getTime()) > thresholdMs)
    .map((r) => ({ date: r.date, employee: toEngineEmployee(emps.get(r.employeeId)!).fullName, deviceTime: r.deviceTimestamp!.toISOString(),
      serverTime: r.serverReceivedAt.toISOString(), gapMinutes: Math.round((r.serverReceivedAt.getTime() - r.deviceTimestamp!.getTime()) / 60_000),
      recordedBy: r.recordedByName }));

  return {
    from, to, thresholdMinutes: deviceGapMinutes(),
    overtime,
    editsAfterSubmission: await audit(["ATTENDANCE_EDITED_AFTER_SUBMISSION"]),
    reopenOverrides: await audit(["MONTH_REOPENED"]),
    proofVerifications: await audit(["ABSENCE_PROOF_VERIFICATION", "OVERTIME_PROOF_VERIFICATION", "ATTACHMENT_VERIFIED", "ATTACHMENT_UNVERIFIED"]),
    deviceGaps,
  };
}
