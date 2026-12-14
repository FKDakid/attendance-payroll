import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { listOpenAlerts, sweepRedFlags } from "@/server/attendance-service";
import { requireActor } from "@/server/session";
import { ResolveForm } from "./resolve-form";

export default async function RedFlagsPage() {
  const actor = await requireActor();
  if (actor.role !== "MANAGER") redirect("/");
  const db = getDb();
  await sweepRedFlags(db);
  const items = await listOpenAlerts(db, actor);
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold">Red flags</h1>
        <p className="text-sm text-slate-600">
          Clocked in, no clock-off at the end of the shift. Record the evidence by the end of the following day.
          Confirmed evidence credits the full day with no overtime; an unresolved flag costs E140.00 when the month is locked.
        </p>
      </div>
      {items.length === 0 && <p className="rounded-lg border border-slate-200 bg-white p-4 text-sm text-slate-600">No open red flags.</p>}
      {items.map((i) => (
        <section key={i.alert.id} className="space-y-3 rounded-lg border border-red-200 bg-white p-4">
          <div className="flex flex-wrap items-baseline gap-x-3">
            <h2 className="font-medium">{i.name}</h2>
            <span className="text-sm text-slate-600">{i.record.date}</span>
            <span className="ml-auto text-xs text-slate-500">
              Evidence due {new Date(i.deadline).toLocaleString("en-GB", { timeZone: "Africa/Johannesburg", dateStyle: "medium", timeStyle: "short" })}
              {new Date(i.deadline) < new Date() ? " (overdue)" : ""}
            </span>
          </div>
          <p className="text-sm text-slate-700">{i.alert.message}</p>
          {i.record.redFlagEvidenceNote && (
            <p className="text-sm text-slate-600">Previous note: “{i.record.redFlagEvidenceNote}” (not confirmed)</p>
          )}
          <ResolveForm recordId={i.record.id} />
        </section>
      ))}
    </div>
  );
}
