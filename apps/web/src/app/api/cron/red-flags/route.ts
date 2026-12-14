import { timingSafeEqual } from "node:crypto";
import { getDb } from "@/db/client";
import { sweepRedFlags } from "@/server/attendance-service";
import { guard } from "@/server/http";
import { purgeExpiredAttachments } from "@/server/attachment-service";
import { getStore } from "@/server/storage";
import { runLeaveMaintenance } from "@/server/leave-service";

/** Call every few minutes from a scheduler: curl -X POST -H "x-cron-secret: $CRON_SECRET" <host>/api/cron/red-flags */
export const POST = (req: Request) =>
  guard(async () => {
    const given = Buffer.from(req.headers.get("x-cron-secret") ?? "");
    const want = Buffer.from(process.env.CRON_SECRET ?? "");
    if (!want.length || given.length !== want.length || !timingSafeEqual(given, want))
      return Response.json({ error: "FORBIDDEN" }, { status: 403 });
    const db = getDb();
    return Response.json({ ...(await sweepRedFlags(db)), leave: await runLeaveMaintenance(db), retention: await purgeExpiredAttachments(db, getStore()) });
  });
