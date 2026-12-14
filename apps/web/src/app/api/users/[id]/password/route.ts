import { getDb } from "@/db/client";
import { handle } from "@/server/http";
import { resetPassword } from "@/server/user-service";

export const POST = (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  handle(async (actor) => { await resetPassword(getDb(), actor, (await ctx.params).id, (await req.json()).password ?? ""); return { ok: true }; });
