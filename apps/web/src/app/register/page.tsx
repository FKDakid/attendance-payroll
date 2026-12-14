import Link from "next/link";
import { getDb } from "@/db/client";
import { getRegister, sweepRedFlags } from "@/server/attendance-service";
import { requireActor } from "@/server/session";
import { addDaysStr, todaySast, FLOW_STYLE } from "@/lib/time";
import { redirect } from "next/navigation";
import { runLeaveMaintenance } from "@/server/leave-service";
import { DayActions, RegisterRow } from "./register-row";

export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const actor = await requireActor();
  if (actor.role === "EMPLOYEE") redirect("/my");
  const date = /^\d{4}-\d{2}-\d{2}$/.test((await searchParams).date ?? "") ? (await searchParams).date! : todaySast();
  const db = getDb();
  await sweepRedFlags(db);
  await runLeaveMaintenance(db);
  const reg = JSON.parse(JSON.stringify(await getRegister(db, actor, date)));
  const canEdit = actor.role === "MANAGER";
  const dayLabel = reg.dayType === "WORKING_DAY" ? "Working day" : reg.dayType === "REST_DAY" ? "Rest day" : "Public holiday";

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <h1 className="text-xl font-semibold">Daily register</h1>
          <p className="text-sm text-slate-600">{new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })} · {dayLabel}</p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Link className="btn" href={`/register?date=${addDaysStr(date, -1)}`}>← Previous</Link>
          <form action="/register" className="flex items-center gap-2"><input type="date" name="date" defaultValue={date} className="input w-auto" /><button className="btn">Go</button></form>
          <Link className="btn" href={`/register?date=${addDaysStr(date, 1)}`}>Next →</Link>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        {(["DRAFT", "SUBMITTED", "VERIFIED", "MISSING"] as const).map((k) => (
          <span key={k} className={`badge ${FLOW_STYLE[k]}`}>{k === "MISSING" ? "No record" : k[0] + k.slice(1).toLowerCase()}: {reg.counts[k]}</span>
        ))}
        {canEdit && <div className="ml-auto"><DayActions date={date} counts={reg.counts} /></div>}
      </div>

      {reg.dayType !== "WORKING_DAY" && (
        <p className="rounded-md border border-slate-200 bg-white p-3 text-sm text-slate-600">
          Only record staff who actually worked today. All hours worked on a rest day or public holiday are overtime at 2.0× and need a reason and verified proof.
        </p>
      )}

      <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
        {reg.lines.length === 0 && <p className="p-4 text-sm text-slate-600">No active employees for this date.</p>}
        {reg.lines.map((line: any) => (
          <RegisterRow key={line.employee.id} date={date} dayType={reg.dayType} line={line} canEdit={canEdit} />
        ))}
      </div>
    </div>
  );
}
