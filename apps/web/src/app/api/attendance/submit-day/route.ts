import { getDb } from "@/db/client";
import { submitDay } from "@/server/attendance-service";
import { handle } from "@/server/http";

export const POST = (req: Request) => handle(async (actor) => submitDay(getDb(), actor, (await req.json()).date));
