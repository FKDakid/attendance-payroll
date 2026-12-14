import Link from "next/link";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { listMonths } from "@/server/month-service";
import { requireActor } from "@/server/session";
import { monthName } from "@/lib/time";

const STYLE: Record<string, string> = {
  OPEN: "bg-sky-50 text-sky-800 ring-sky-200", REVIEW: "bg-amber-50 text-amber-800 ring-amber-200",
  LOCKED: "bg-emerald-50 text-emerald-800 ring-emerald-200", EXPORTED: "bg-slate-100 text-slate-700 ring-slate-300",
};

export default async function MonthsPage() {
  const actor = await requireActor();
  if (actor.role === "EMPLOYEE") redirect("/my");
  const months = await listMonths(getDb(), actor);
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Payroll months</h1>
        <p className="max-w-3xl text-sm text-slate-600">Each month moves Open → Review → Locked → Exported. Locking freezes the figures; only an Administrator or Owner can reopen a locked month, with a reason.</p>
      </div>
      <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
        {months.map((m) => (
          <Link key={m.month} href={`/months/${m.month}`} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50">
            <span className="font-medium">{monthName(m.month)}</span>
            <span className={`badge ml-auto ${STYLE[m.state]}`}>{m.state[0] + m.state.slice(1).toLowerCase()}</span>
          </Link>
        ))}
      </div>
    </div>
  );
}
