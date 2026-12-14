import { getDb } from "@/db/client";
import { getRegister, sweepRedFlags } from "@/server/attendance-service";
import { handle } from "@/server/http";

export const dynamic = "force-dynamic";
export const GET = (req: Request) => handle(async (actor) => {
  const db = getDb();
  await sweepRedFlags(db);
  return getRegister(db, actor, new URL(req.url).searchParams.get("date") ?? "");
});
