import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { getLeaveOverview, runLeaveMaintenance } from "@/server/leave-service";
import { requireActor } from "@/server/session";
import { todaySast } from "@/lib/time";
import { PlanCard } from "../../leave/plan-parts";

export default async function MyLeave() {
  const actor = await requireActor();
  if (actor.role !== "EMPLOYEE") redirect("/leave");
  const db = getDb();
  await runLeaveMaintenance(db);
  const [line] = JSON.parse(JSON.stringify(await getLeaveOverview(db, actor)));
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">My leave</h1>
        <p className="text-sm text-slate-600">Your manager plans your leave block; it only counts once you confirm it here as well.</p>
      </div>
      <div className="rounded-lg border border-slate-200 bg-white p-4 text-sm">
        Balance <b>{line?.balance.balance ?? 0}</b> day(s)
        {line && line.balance.reserved > 0 && <> · {line.balance.reserved} planned · {line.balance.available} available</>}
      </div>
      {line?.plans.length === 0 && <p className="text-sm text-slate-600">No leave planned.</p>}
      {line?.plans.map((p: any) => <PlanCard key={p.id} plan={p} role="EMPLOYEE" today={todaySast()} />)}
    </div>
  );
}
