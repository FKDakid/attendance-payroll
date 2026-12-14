import { getDb } from "@/db/client";
import { handle } from "@/server/http";
import { createLeavePlan } from "@/server/leave-service";

export const POST = (req: Request) => handle(async (actor) => createLeavePlan(getDb(), actor, await req.json()));
