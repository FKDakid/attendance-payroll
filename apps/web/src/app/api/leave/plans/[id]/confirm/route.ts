import { getDb } from "@/db/client";
import { handle } from "@/server/http";
import { confirmLeavePlan } from "@/server/leave-service";

export const POST = (_req: Request, ctx: { params: Promise<{ id: string }> }) =>
  handle(async (actor) => confirmLeavePlan(getDb(), actor, (await ctx.params).id));
