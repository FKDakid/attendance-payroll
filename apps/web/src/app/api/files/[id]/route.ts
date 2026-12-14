import { getDb } from "@/db/client";
import { readAttachment } from "@/server/attachment-service";
import { verifyFileLink } from "@/server/file-links";
import { guard } from "@/server/http";
import { currentActor } from "@/server/session";
import { getStore } from "@/server/storage";

export const dynamic = "force-dynamic";

/** Serves a decrypted file only with (1) an unexpired signed link, (2) a signed-in user, (3) the access rules in readAttachment. */
export const GET = (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  guard(async () => {
    const id = (await ctx.params).id;
    const q = new URL(req.url).searchParams;
    if (!verifyFileLink(id, q.get("exp"), q.get("sig"), process.env.SESSION_SECRET ?? ""))
      return Response.json({ error: "LINK_EXPIRED", message: "This link has expired. Open the file again." }, { status: 403 });
    const actor = await currentActor();
    if (!actor) return Response.json({ error: "UNAUTHENTICATED", message: "Sign in required." }, { status: 401 });
    const f = await readAttachment(getDb(), getStore(), actor, id);
    return new Response(new Uint8Array(f.data), {
      headers: {
        "Content-Type": f.contentType,
        "Content-Disposition": `inline; filename="${f.filename.replace(/[^A-Za-z0-9._ -]/g, "_")}"`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Referrer-Policy": "no-referrer",
      },
    });
  });
