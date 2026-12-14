import { getDb } from "@/db/client";
import { handle } from "@/server/http";
import { advanceMonth, getMonthOverview } from "@/server/month-service";

export const dynamic = "force-dynamic";
export const GET = (_: Request, ctx: { params: Promise<{ month: string }> }) =>
  handle(async (actor) => getMonthOverview(getDb(), actor, (await ctx.params).month));
export const POST = (req: Request, ctx: { params: Promise<{ month: string }> }) =>
  handle(async (actor) => { const b = await req.json(); return advanceMonth(getDb(), actor, (await ctx.params).month, b.to, b.reason); });
