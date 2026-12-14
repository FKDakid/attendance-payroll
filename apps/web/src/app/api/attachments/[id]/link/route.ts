import { getDb } from "@/db/client";
import { issueAttachmentLink } from "@/server/attachment-service";
import { handle } from "@/server/http";

export const GET = (_req: Request, ctx: { params: Promise<{ id: string }> }) =>
  handle(async (actor) => {
    const secret = process.env.SESSION_SECRET ?? "";
    const { path, expiresAt } = await issueAttachmentLink(getDb(), actor, (await ctx.params).id, secret);
    return { url: path, expiresAt };
  });
