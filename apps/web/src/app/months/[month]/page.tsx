import { formatCents } from "attendance-payroll-engine";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { canSeeMoney, getMonthOverview } from "@/server/month-service";
import { requireActor } from "@/server/session";
import { monthName } from "@/lib/time";
import { MonthActions } from "./month-actions";

const hrs = (m: number) => (m / 60).toFixed(1);

export default async function MonthPage({ params }: { params: Promise<{ month: string }> }) {
  const actor = await requireActor();
  if (actor.role === "EMPLOYEE") redirect("/my");
  const { month } = await params;
  const ov = JSON.parse(JSON.stringify(await getMonthOverview(getDb(), actor, month)));
  const money = canSeeMoney(actor);
  const th = "px-2 py-2 text-left text-xs font-medium text-slate-500";
  const td = "px-2 py-2 tabular-nums";
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 print:hidden">
        <div>
          <Link href="/months" className="text-sm text-slate-600 hover:underline">← All months</Link>
          <h1 className="text-xl font-semibold">{monthName(month)} <span className="badge ml-2 bg-slate-100 text-slate-700 ring-slate-300">{ov.state[0] + ov.state.slice(1).toLowerCase()}</span></h1>
        </div>
        <div className="ml-auto"><MonthActions month={month} state={ov.state} blockers={ov.blockers} role={actor.role} /></div>
      </div>
      <h1 className="hidden text-xl font-semibold print:block">Payroll summary — {monthName(month)} ({ov.state.toLowerCase()})</h1>

      {ov.frozen && <p className="text-sm text-emerald-800 print:hidden">These figures were frozen when the month was locked (lock #{ov.lockSeq}); later salary changes do not affect them.</p>}
      {ov.warnings.length > 0 && <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 print:hidden">{ov.warnings.join(" ")}</p>}
      {!ov.frozen && <p className="text-sm text-amber-800 print:hidden">Preview: figures can still change until the month is locked. Unresolved Red Flags and unexcused absences become E140-style deductions at lock.</p>}

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="min-w-full text-sm">
          <thead className="border-b border-slate-200 bg-slate-50">
            <tr>
              <th className={th}>Employee</th><th className={th}>Days worked</th><th className={th}>Red Flag (resolved / open)</th><th className={th}>Late</th>
              <th className={th}>Leave taken</th><th className={th}>Excused (unproven)</th><th className={th}>Unexcused</th><th className={th}>Regular h</th>
              <th className={th}>OT h (ok / rejected)</th><th className={th}>Leave balance</th>
              {money && <><th className={th}>Salary</th><th className={th}>Deductions</th><th className={th}>Overtime</th><th className={th}>Gross</th></>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {ov.rows.map((r: any) => {
              const s = r.summary;
              return (
                <tr key={r.employeeId}>
                  <td className="px-2 py-2"><div className="font-medium">{s.fullName}</div><div className="text-xs text-slate-500">{r.staffNumber}</div></td>
                  <td className={td}>{s.regularDaysWorked}</td><td className={td}>{s.redFlagDaysResolved} / {s.redFlagDaysUnresolved}</td><td className={td}>{s.lateDays}</td>
                  <td className={td}>{s.leaveDaysTaken}</td><td className={td}>{s.excusedAbsences} ({s.excusedAbsencesUnproven})</td><td className={td}>{s.unexcusedAbsences}</td>
                  <td className={td}>{hrs(s.totalRegularMinutes)}</td><td className={td}>{hrs(s.verifiedOvertimeMinutes)} / {hrs(s.rejectedOvertimeMinutes)}</td><td className={td}>{s.closingLeaveBalance}</td>
                  {money && <><td className={td}>{formatCents(s.baseEarningsCents)}</td><td className={td}>{formatCents(s.deductionsCents)}</td><td className={td}>{formatCents(s.verifiedOvertimePayCents)}</td><td className={`${td} font-semibold`}>{formatCents(s.grossPayoutCents)}</td></>}
                </tr>
              );
            })}
            {ov.rows.length === 0 && <tr><td className="p-4 text-slate-600" colSpan={14}>No employees were employed in this month.</td></tr>}
          </tbody>
          {money && ov.totals && (
            <tfoot className="border-t border-slate-200 bg-slate-50 font-medium">
              <tr><td className="px-2 py-2" colSpan={10}>Total (gross, before statutory deductions)</td><td className={td}>{formatCents(ov.totals.baseCents)}</td><td className={td}>{formatCents(ov.totals.deductionsCents)}</td><td className={td}>{formatCents(ov.totals.overtimeCents)}</td><td className={td}>{formatCents(ov.totals.grossCents)}</td></tr>
            </tfoot>
          )}
        </table>
      </div>
      {!money && <p className="text-xs text-slate-500 print:hidden">Pay figures are visible to Administrators and Owners only.</p>}
    </div>
  );
}
