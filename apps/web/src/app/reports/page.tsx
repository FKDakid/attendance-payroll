import { formatCents } from "attendance-payroll-engine";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { getOwnerReport, deviceGapMinutes } from "@/server/report-service";
import { requireActor } from "@/server/session";
import { addDaysStr, todaySast } from "@/lib/time";

const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Africa/Mbabane", dateStyle: "medium", timeStyle: "short" });

function Section({ title, hint, count, children }: { title: string; hint: string; count: number; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white">
      <div className="border-b border-slate-100 px-4 py-3"><h2 className="font-medium">{title} <span className="ml-1 text-sm font-normal text-slate-500">({count})</span></h2><p className="text-xs text-slate-500">{hint}</p></div>
      {count === 0 ? <p className="px-4 py-3 text-sm text-slate-500">Nothing in this period.</p> : <div className="divide-y divide-slate-100 text-sm">{children}</div>}
    </section>
  );
}

export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string }> }) {
  const actor = await requireActor();
  if (!["OWNER", "ADMINISTRATOR"].includes(actor.role)) redirect("/");
  const sp = await searchParams;
  const ok = (s?: string) => /^\d{4}-\d{2}-\d{2}$/.test(s ?? "");
  const to = ok(sp.to) ? sp.to! : todaySast();
  const from = ok(sp.from) ? sp.from! : addDaysStr(to, -30);
  const r = await getOwnerReport(getDb(), actor, { from, to });
  const row = "flex flex-wrap gap-x-4 gap-y-1 px-4 py-2";
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 print:hidden">
        <div><h1 className="text-xl font-semibold">Owner reports</h1><p className="text-sm text-slate-600">What was approved, changed, reopened and verified, so one person's decisions can be reviewed by another.</p></div>
        <form className="ml-auto flex items-end gap-2">
          <div><label className="label">From</label><input type="date" name="from" defaultValue={from} className="input" /></div>
          <div><label className="label">To</label><input type="date" name="to" defaultValue={to} className="input" /></div>
          <button className="btn btn-primary">Show</button>
        </form>
      </div>
      <Section title="Overtime decided" hint="Verified overtime is paid; rejected overtime is not." count={r.overtime.length}>
        {r.overtime.map((o, i) => (
          <div key={i} className={row}><span className="w-24 tabular-nums">{o.date}</span><span className="w-44 font-medium">{o.employee}</span>
            <span className="text-emerald-800">Approved {(o.approvedMinutes / 60).toFixed(1)} h · {formatCents(o.payCents)}</span>
            {o.rejectedMinutes > 0 && <span className="text-red-800">Rejected {(o.rejectedMinutes / 60).toFixed(1)} h</span>}
            <span className="text-slate-500">Verified by {o.verifiedBy ?? "—"}{o.reason ? ` · ${o.reason}` : ""}</span></div>
        ))}
      </Section>
      <Section title="Edits after submission" hint="Records changed after they were submitted, with the reason given." count={r.editsAfterSubmission.length}>
        {r.editsAfterSubmission.map((a, i) => <div key={i} className={row}><span className="w-40 tabular-nums">{when(a.at)}</span><span className="w-36 font-medium">{a.actor}</span><span>{a.reason ?? "—"}</span></div>)}
      </Section>
      <Section title="Reopened months" hint="Locked months reopened by an Administrator or Owner." count={r.reopenOverrides.length}>
        {r.reopenOverrides.map((a, i) => <div key={i} className={row}><span className="w-40 tabular-nums">{when(a.at)}</span><span className="w-36 font-medium">{a.actor}</span><span>{a.entityId}: {a.reason}</span></div>)}
      </Section>
      <Section title="Proof verifications" hint="Who verified or un-verified proof." count={r.proofVerifications.length}>
        {r.proofVerifications.map((a, i) => <div key={i} className={row}><span className="w-40 tabular-nums">{when(a.at)}</span><span className="w-36 font-medium">{a.actor}</span><span>{a.action.replaceAll("_", " ").toLowerCase()}</span></div>)}
      </Section>
      <Section title="Device and server time gaps" hint={`Entries where the device clock and server time differ by more than ${deviceGapMinutes()} minutes. Entries saved offline and uploaded later appear here too.`} count={r.deviceGaps.length}>
        {r.deviceGaps.map((g, i) => <div key={i} className={row}><span className="w-24 tabular-nums">{g.date}</span><span className="w-44 font-medium">{g.employee}</span><span>{Math.abs(g.gapMinutes)} min {g.gapMinutes > 0 ? "before the server received it" : "ahead of the server"}</span><span className="text-slate-500">by {g.recordedBy}</span></div>)}
      </Section>
    </div>
  );
}
