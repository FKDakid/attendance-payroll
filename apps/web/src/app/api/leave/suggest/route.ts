import { getDb } from "@/db/client";
import { handle } from "@/server/http";
import { suggestLeaveEnd } from "@/server/leave-service";

export const dynamic = "force-dynamic";
export const GET = (req: Request) => handle(async (actor) => {
  const q = new URL(req.url).searchParams;
  return suggestLeaveEnd(getDb(), actor, q.get("employeeId") ?? "", q.get("start") ?? "");
});
