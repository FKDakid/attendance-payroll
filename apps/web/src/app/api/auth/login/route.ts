import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db/client";
import { users } from "@/db/schema";
import { verifyPassword } from "@/server/auth-core";
import { startSession } from "@/server/session";

const Body = z.object({ email: z.string().email(), password: z.string().min(1) });

export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "VALIDATION", message: "Email and password are required." }, { status: 422 });
  const [u] = await getDb().select().from(users).where(eq(users.email, parsed.data.email.toLowerCase()));
  // Same message for unknown user and wrong password.
  if (!u || !u.active || !verifyPassword(parsed.data.password, u.passwordHash))
    return Response.json({ error: "BAD_CREDENTIALS", message: "Incorrect email or password." }, { status: 401 });
  await startSession(u);
  return Response.json({ ok: true, role: u.role });
}
