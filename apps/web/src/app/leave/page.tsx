import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { getLeaveOverview, runLeaveMaintenance } from "@/server/leave-service";
import { requireActor } from "@/server/session";
import { todaySast } from "@/lib/time";
import { AdminTools, PlanCard, PlanForm } from "./plan-parts";

export default async function LeavePage() {
  const actor = await requireActor();
  if (actor.role === "EMPLOYEE") redirect("/my/leave");
  const db = getDb();
  await runLeaveMaintenance(db);
  const lines = JSON.parse(JSON.stringify(await getLeaveOverview(db, actor)));
  const isManager = actor.role === "MANAGER";
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold">Leave</h1>
        <p className="max-w-3xl text-sm text-slate-600">
          One paid leave day is earned per full calendar month and rolls over. Leave must be planned in advance and confirmed by both the manager and the employee;
          anything else is an Unexcused Absence. The whole balance is taken as one block of consecutive working days. Leave is paid within the 25 days and never changes the monthly salary.
        </p>
      </div>
      {actor.role === "ADMINISTRATOR" && <AdminTools employees={lines.map((l: any) => ({ id: l.employee.id, name: l.name }))} />}
      <div className="space-y-4">
        {lines.map((l: any) => (
          <section key={l.employee.id} className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
            <div className="flex flex-wrap items-baseline gap-x-4">
              <h2 className="font-medium">{l.name}</h2>
              <span className="text-xs text-slate-500">{l.employee.staffNumber}</span>
              <span className="ml-auto text-sm">
                Balance <b>{l.balance.balance}</b> day{l.balance.balance === 1 ? "" : "s"}
                {l.balance.reserved > 0 && <span className="text-slate-600"> · {l.balance.reserved} planned · {l.balance.available} available</span>}
              </span>
            </div>
            {l.plans.map((p: any) => <PlanCard key={p.id} plan={p} role={isManager ? "MANAGER" : "OTHER"} today={todaySast()} />)}
            {isManager && <PlanForm employeeId={l.employee.id} available={l.balance.available} />}
          </section>
        ))}
      </div>
    </div>
  );
}
