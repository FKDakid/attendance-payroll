import { getDb } from "@/db/client";
import { handle } from "@/server/http";
import { addLeaveAdjustment } from "@/server/leave-service";

export const POST = (req: Request) => handle(async (actor) => addLeaveAdjustment(getDb(), actor, await req.json()));
