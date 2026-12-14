import type { Db } from "../db/client";
import { alerts, attendanceVersions, auditLog } from "../db/schema";
import { and, eq, isNull } from "drizzle-orm";
import type { Actor, AttendanceRow } from "./common";

export async function writeAudit(
  db: Db,
  actor: Actor,
  action: string,
  entity: string,
  entityId: string,
  oldValue: unknown,
  newValue: unknown,
  reason?: string | null,
): Promise<void> {
  await db.insert(auditLog).values({
    actorId: actor.id,
    actorName: actor.fullName,
    action,
    entity,
    entityId,
    oldValue: oldValue ?? null,
    newValue: newValue ?? null,
    reason: reason ?? null,
  });
}

/** NFR-13: snapshot of the whole row after every change. */
export async function writeVersion(db: Db, actor: Actor, row: AttendanceRow, reason?: string | null): Promise<void> {
  await db.insert(attendanceVersions).values({
    recordId: row.id,
    version: row.version,
    snapshot: row,
    changedBy: actor.id,
    changedByName: actor.fullName,
    reason: reason ?? null,
  });
}

export async function ensureRedFlagAlert(db: Db, row: AttendanceRow, name: string): Promise<void> {
  const open = await db
    .select({ id: alerts.id })
    .from(alerts)
    .where(and(eq(alerts.recordId, row.id), eq(alerts.type, "RED_FLAG"), isNull(alerts.clearedAt)));
  if (open.length) return;
  await db.insert(alerts).values({
    type: "RED_FLAG",
    recordId: row.id,
    message: `Red Flag: ${name} clocked in on ${row.date} but has no clock-off. Evidence is due by the end of the following day.`,
  });
}

export async function clearRedFlagAlerts(db: Db, recordId: string): Promise<void> {
  await db
    .update(alerts)
    .set({ clearedAt: new Date() })
    .where(and(eq(alerts.recordId, recordId), eq(alerts.type, "RED_FLAG"), isNull(alerts.clearedAt)));
}
