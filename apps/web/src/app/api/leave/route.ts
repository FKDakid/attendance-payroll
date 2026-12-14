import { getDb } from "@/db/client";
import { handle } from "@/server/http";
import { getLeaveOverview, runLeaveMaintenance } from "@/server/leave-service";

export const dynamic = "force-dynamic";
export const GET = () => handle(async (actor) => {
  await runLeaveMaintenance(getDb());
  return getLeaveOverview(getDb(), actor);
});
