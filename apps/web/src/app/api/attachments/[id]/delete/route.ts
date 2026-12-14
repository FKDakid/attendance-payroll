import { getDb } from "@/db/client";
import { deleteAttachment } from "@/server/attachment-service";
import { handle } from "@/server/http";
import { getStore } from "@/server/storage";

export const POST = (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  handle(async (actor) => {
    await deleteAttachment(getDb(), getStore(), actor, { attachmentId: (await ctx.params).id, reason: (await req.json()).reason ?? "" });
    return { ok: true };
  });
