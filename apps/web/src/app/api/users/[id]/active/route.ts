import { getDb } from "@/db/client";
import { handle } from "@/server/http";
import { setUserActive } from "@/server/user-service";

export const POST = (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  handle(async (actor) => { await setUserActive(getDb(), actor, (await ctx.params).id, (await req.json()).active === true); return { ok: true }; });
