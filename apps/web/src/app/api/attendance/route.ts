import { getDb } from "@/db/client";
import { saveAttendance } from "@/server/attendance-service";
import { handle } from "@/server/http";

export const PUT = (req: Request) => handle(async (actor) => saveAttendance(getDb(), actor, await req.json()));
