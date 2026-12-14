import { getDb } from "@/db/client";
import { createEmployee, listEmployees } from "@/server/employee-service";
import { handle } from "@/server/http";

export const dynamic = "force-dynamic";
export const GET = () => handle(async (actor) => listEmployees(getDb(), actor, { includeInactive: true }));
export const POST = (req: Request) => handle(async (actor) => createEmployee(getDb(), actor, await req.json()));
