import { eq } from "drizzle-orm";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { attendanceRecords, employees } from "@/db/schema";
import { getRecordTimeline } from "@/server/audit-service";
import { requireActor } from "@/server/session";

const show = (v: unknown) => (v === null || v === undefined || v === "" ? "—" : typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v)
  ? new Date(v).toLocaleString("en-GB", { timeZone: "Africa/Johannesburg", dateStyle: "medium", timeStyle: "short" }) : String(v));

export default async function RecordHistory({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requireActor();
  if (actor.role === "EMPLOYEE") redirect("/my");
  const { id } = await params;
  const db = getDb();
  const [rec] = await db.select().from(attendanceRecords).where(eq(attendanceRecords.id, id));
  if (!rec) notFound();
  const [emp] = await db.select().from(employees).where(eq(employees.id, rec.employeeId));
  const timeline = await getRecordTimeline(db, actor, id);
  return (
    <div className="space-y-4">
      <div>
        <Link href={`/register?date=${rec.date}`} className="text-sm underline">← Back to the register</Link>
        <h1 className="mt-1 text-xl font-semibold">History: {emp?.firstName} {emp?.surname} · {rec.date}</h1>
        <p className="text-sm text-slate-600">Every change is kept as a version. Earlier versions are never overwritten.</p>
      </div>
      <ol className="space-y-3">
        {[...timeline].reverse().map((v) => (
          <li key={v.version} className="rounded-lg border border-slate-200 bg-white p-4 text-sm">
            <div className="flex flex-wrap items-baseline gap-x-3">
              <span className="font-medium">Version {v.version}</span>
              <span className="text-slate-600">{v.changedByName}</span>
              <span className="text-xs text-slate-500">{show(new Date(v.changedAt).toISOString())}</span>
            </div>
            {v.reason && <p className="mt-1 text-slate-700">Reason: {v.reason}</p>}
            {v.changes.length > 0 && (
              <table className="mt-2 w-full text-xs">
                <thead className="text-left text-slate-500"><tr><th className="py-1 pr-3">Field</th><th className="pr-3">Before</th><th>After</th></tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {v.changes.map((c) => <tr key={c.field}><td className="py-1 pr-3 font-mono">{c.field}</td><td className="pr-3 text-slate-600">{show(c.from)}</td><td>{show(c.to)}</td></tr>)}
                </tbody>
              </table>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
