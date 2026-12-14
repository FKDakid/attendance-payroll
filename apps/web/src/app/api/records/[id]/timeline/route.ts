import { getDb } from "@/db/client";
import { getRecordTimeline } from "@/server/audit-service";
import { handle } from "@/server/http";

export const GET = (_req: Request, ctx: { params: Promise<{ id: string }> }) =>
  handle(async (actor) => getRecordTimeline(getDb(), actor, (await ctx.params).id));
