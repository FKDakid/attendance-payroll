import { getDb } from "@/db/client";
import { handle } from "@/server/http";
import { getOwnerReport } from "@/server/report-service";

export const dynamic = "force-dynamic";
export const GET = (req: Request) => handle(async (actor) => {
  const u = new URL(req.url);
  return getOwnerReport(getDb(), actor, { from: u.searchParams.get("from") ?? "", to: u.searchParams.get("to") ?? "" });
});
