import { getDb } from "@/db/client";
import { handle } from "@/server/http";
import { creditMonthlyAwards } from "@/server/leave-service";

/** Temporary admin trigger. Step 6 calls this automatically when a payroll month is locked. */
export const POST = (req: Request) => handle(async (actor) => creditMonthlyAwards(getDb(), actor, (await req.json()).month));
