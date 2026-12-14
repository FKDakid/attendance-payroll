import { and, desc, eq, gte, ilike, lt } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { attendanceVersions, auditLog } from "../db/schema";
import { type Actor } from "./common";
import { DomainError } from "./errors";

const Filters = z.object({
  action: z.string().trim().max(80).optional(),
  entity: z.string().trim().max(80).optional(),
  entityId: z.string().trim().max(80).optional(),
  actor: z.string().trim().max(120).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** Pagination: return rows with id below this. */
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type AuditFilters = z.input<typeof Filters>;

/** Administrators and Owners can read the audit log (NFR-10, FR-4.5). Nobody can change it. */
export async function listAudit(db: Db, actor: Actor, raw: AuditFilters = {}) {
  if (!["ADMINISTRATOR", "OWNER"].includes(actor.role)) throw new DomainError("FORBIDDEN", "Only an Administrator or Owner can view the audit log.");
  const f = Filters.parse(raw);
  // SAST day boundaries: 00:00 SAST = 22:00 UTC the day before.
  const startOf = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - 120 * 60_000);
  const conds = [
    f.action ? eq(auditLog.action, f.action) : undefined,
    f.entity ? eq(auditLog.entity, f.entity) : undefined,
    f.entityId ? eq(auditLog.entityId, f.entityId) : undefined,
    f.actor ? ilike(auditLog.actorName, `%${f.actor.replace(/[%_\\]/g, "\\$&")}%`) : undefined,
    f.from ? gte(auditLog.at, startOf(f.from)) : undefined,
    f.to ? lt(auditLog.at, new Date(startOf(f.to).getTime() + 86_400_000)) : undefined,
    f.before ? lt(auditLog.id, f.before) : undefined,
  ].filter(Boolean);
  const rows = await db.select().from(auditLog).where(and(...conds)).orderBy(desc(auditLog.id)).limit(f.limit + 1);
  const hasMore = rows.length > f.limit;
  const page = rows.slice(0, f.limit);
  return { rows: page, nextBefore: hasMore ? page[page.length - 1]!.id : null };
}

/** Which fields changed between two version snapshots. */
export function diffSnapshots(prev: Record<string, unknown> | null, next: Record<string, unknown>) {
  const IGNORE = new Set(["updatedAt", "serverReceivedAt", "version"]);
  const out: { field: string; from: unknown; to: unknown }[] = [];
  for (const k of Object.keys(next)) {
    if (IGNORE.has(k)) continue;
    const a = prev?.[k] ?? null, b = next[k] ?? null;
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ field: k, from: a, to: b });
  }
  return out;
}

export async function getRecordTimeline(db: Db, actor: Actor, recordId: string) {
  if (!["MANAGER", "ADMINISTRATOR", "OWNER"].includes(actor.role)) throw new DomainError("FORBIDDEN", "Not allowed to view record history.");
  const versions = await db.select().from(attendanceVersions).where(eq(attendanceVersions.recordId, recordId)).orderBy(attendanceVersions.version);
  return versions.map((v, i) => ({
    version: v.version, changedByName: v.changedByName, changedAt: v.changedAt, reason: v.reason,
    changes: diffSnapshots(i === 0 ? null : (versions[i - 1]!.snapshot as Record<string, unknown>), v.snapshot as Record<string, unknown>),
  }));
}
