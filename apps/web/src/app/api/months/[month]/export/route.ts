import { getDb } from "@/db/client";
import { guard } from "@/server/http";
import { exportPayrollCsv } from "@/server/month-service";
import { currentActor } from "@/server/session";

/** POST (not GET) because the first download changes the month to Exported. */
export const POST = (_: Request, ctx: { params: Promise<{ month: string }> }) =>
  guard(async () => {
    const actor = await currentActor();
    if (!actor) return Response.json({ error: "UNAUTHENTICATED", message: "Sign in required." }, { status: 401 });
    const { filename, csv } = await exportPayrollCsv(getDb(), actor, (await ctx.params).month);
    return new Response("﻿" + csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${filename}"`, "cache-control": "no-store" } });
  });
