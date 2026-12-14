import { getDb } from "@/db/client";
import { publicAttachment, verifyAttachment } from "@/server/attachment-service";
import { handle } from "@/server/http";

export const POST = (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  handle(async (actor) => {
    const body = await req.json();
    return publicAttachment(await verifyAttachment(getDb(), actor,
      { attachmentId: (await ctx.params).id, verified: body.verified === true, lateAcceptReason: body.lateAcceptReason }));
  });
