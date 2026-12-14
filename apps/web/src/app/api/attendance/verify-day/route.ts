import { getDb } from "@/db/client";
import { verifyDay } from "@/server/attendance-service";
import { handle } from "@/server/http";

export const POST = (req: Request) => handle(async (actor) => verifyDay(getDb(), actor, (await req.json()).date));
