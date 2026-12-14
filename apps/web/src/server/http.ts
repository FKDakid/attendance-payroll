import { ZodError } from "zod";
import { DomainError } from "./errors";
import { currentActor } from "./session";
import type { Actor } from "./common";

const STATUS: Record<string, number> = {
  FORBIDDEN: 403, NOT_FOUND: 404, VALIDATION: 422, MONTH_LOCKED: 423, REASON_REQUIRED: 422,
  INCOMPLETE_REGISTER: 422, BAD_STATE: 409, CONFLICT: 409, CONFIG: 500,
};

export async function handle(fn: (actor: Actor) => Promise<unknown>): Promise<Response> {
  return guard(async () => {
    const actor = await currentActor();
    if (!actor) return Response.json({ error: "UNAUTHENTICATED", message: "Sign in required." }, { status: 401 });
    return Response.json(await fn(actor));
  });
}

/** Maps domain/validation errors to HTTP responses. Use directly for routes that do their own auth. */
export async function guard(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof DomainError) return Response.json({ error: e.code, message: e.message, details: e.details }, { status: STATUS[e.code] ?? 400 });
    if (e instanceof ZodError) return Response.json({ error: "VALIDATION", message: e.issues.map((i) => i.message).join("; "), details: e.issues }, { status: 422 });
    console.error(e);
    return Response.json({ error: "INTERNAL", message: "Something went wrong." }, { status: 500 });
  }
}
