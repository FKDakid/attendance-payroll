import { getDb } from "@/db/client";
import { updateEmployee } from "@/server/employee-service";
import { handle } from "@/server/http";

export const PATCH = (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  handle(async (actor) => {
    const { patch, reason } = await req.json();
    return updateEmployee(getDb(), actor, (await ctx.params).id, patch ?? {}, reason);
  });
