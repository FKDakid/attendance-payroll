import { getDb } from "@/db/client";
import { handle } from "@/server/http";
import { createUser, listUsers } from "@/server/user-service";

export const dynamic = "force-dynamic";
export const GET = () => handle(async (actor) => listUsers(getDb(), actor));
export const POST = (req: Request) => handle(async (actor) => createUser(getDb(), actor, await req.json()));
