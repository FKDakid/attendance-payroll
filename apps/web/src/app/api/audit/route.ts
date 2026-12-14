import { getDb } from "@/db/client";
import { listAudit } from "@/server/audit-service";
import { handle } from "@/server/http";

export const dynamic = "force-dynamic";
export const GET = (req: Request) => handle(async (actor) =>
  listAudit(getDb(), actor, Object.fromEntries(new URL(req.url).searchParams.entries())));
