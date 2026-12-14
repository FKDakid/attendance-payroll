import Link from "next/link";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { listAudit } from "@/server/audit-service";
import { requireActor } from "@/server/session";

type SP = { action?: string; actor?: string; entity?: string; entityId?: string; from?: string; to?: string; before?: string };

export default async function AuditPage({ searchParams }: { searchParams: Promise<SP> }) {
  const actor = await requireActor();
  if (!["ADMINISTRATOR", "OWNER"].includes(actor.role)) redirect("/");
  const sp = await searchParams;
  const clean = Object.fromEntries(Object.entries(sp).filter(([, v]) => v)) as SP;
  const { rows, nextBefore } = await listAudit(getDb(), actor, { ...clean, before: clean.before ? Number(clean.before) : undefined });
  const qs = (extra: Record<string, string>) => new URLSearchParams({ ...clean, ...extra } as Record<string, string>).toString();
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Audit log</h1>
        <p className="text-sm text-slate-600">Append-only. Entries cannot be edited or deleted, even by the application. Times are SAST.</p>
      </div>
      <form className="grid gap-2 rounded-lg border border-slate-200 bg-white p-3 sm:grid-cols-6">
        <div><label className="label">Action</label><input name="action" defaultValue={sp.action} placeholder="e.g. RECORD_VERIFIED" className="input" /></div>
        <div><label className="label">Person</label><input name="actor" defaultValue={sp.actor} className="input" /></div>
        <div><label className="label">Entity</label><input name="entity" defaultValue={sp.entity} placeholder="attendance_record" className="input" /></div>
        <div><label className="label">Entity ID</label><input name="entityId" defaultValue={sp.entityId} className="input" /></div>
        <div><label className="label">From</label><input type="date" name="from" defaultValue={sp.from} className="input" /></div>
        <div><label className="label">To</label><input type="date" name="to" defaultValue={sp.to} className="input" /></div>
        <div className="flex gap-2 sm:col-span-6"><button className="btn btn-primary">Filter</button><Link className="btn" href="/audit">Clear</Link></div>
      </form>
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs text-slate-600"><tr><th className="p-3">When</th><th>Who</th><th>Action</th><th>Entity</th><th>Reason</th></tr></thead>
          <tbody className="divide-y divide-slate-100 align-top">
            {rows.length === 0 && <tr><td colSpan={5} className="p-4 text-slate-600">No matching entries.</td></tr>}
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="whitespace-nowrap p-3 tabular-nums">{r.at.toLocaleString("en-GB", { timeZone: "Africa/Johannesburg", dateStyle: "short", timeStyle: "medium" })}</td>
                <td>{r.actorName}</td>
                <td className="font-mono text-xs">{r.action}</td>
                <td className="text-xs"><Link className="underline" href={`/audit?${qs({ entity: r.entity, entityId: r.entityId })}`}>{r.entity} {r.entityId.slice(0, 8)}</Link>
                  {!!(r.oldValue || r.newValue) && (
                    <details className="mt-1"><summary className="cursor-pointer text-slate-500">Before / after</summary>
                      <pre className="mt-1 max-w-xl overflow-x-auto whitespace-pre-wrap rounded bg-slate-50 p-2 text-[11px]">{JSON.stringify({ before: r.oldValue, after: r.newValue }, null, 1)}</pre>
                    </details>)}
                </td>
                <td className="pr-3 text-xs text-slate-700">{r.reason ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {nextBefore && <Link className="btn" href={`/audit?${qs({ before: String(nextBefore) })}`}>Older entries →</Link>}
    </div>
  );
}
