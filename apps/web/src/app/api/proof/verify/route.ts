import { getDb } from "@/db/client";
import { setProofVerification } from "@/server/attendance-service";
import { handle } from "@/server/http";

export const POST = (req: Request) => handle(async (actor) => setProofVerification(getDb(), actor, await req.json()));
