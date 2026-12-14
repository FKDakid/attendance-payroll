import { getDb } from "@/db/client";
import { resolveRedFlag } from "@/server/attendance-service";
import { handle } from "@/server/http";

export const POST = (req: Request) => handle(async (actor) => resolveRedFlag(getDb(), actor, await req.json()));
