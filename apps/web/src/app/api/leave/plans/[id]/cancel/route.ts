import { getDb } from "@/db/client";
import { handle } from "@/server/http";
import { cancelLeavePlan } from "@/server/leave-service";

export const POST = (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  handle(async (actor) => cancelLeavePlan(getDb(), actor, (await ctx.params).id, (await req.json()).reason ?? ""));
