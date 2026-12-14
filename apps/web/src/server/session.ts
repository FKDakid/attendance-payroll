import { eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "../db/client";
import { users } from "../db/schema";
import type { Actor } from "./common";
import { signSession, verifySession } from "./auth-core";

export const COOKIE = "session";
const TTL_MS = 12 * 3_600_000;
const secret = () => {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET must be set (32+ characters). See apps/web/.env.example");
  return s;
};

export async function startSession(user: { id: string; tokenVersion: number }) {
  const token = signSession({ uid: user.id, tv: user.tokenVersion, exp: Date.now() + TTL_MS }, secret());
  (await cookies()).set(COOKIE, token, {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: TTL_MS / 1000,
  });
}
export async function endSession() { (await cookies()).delete(COOKIE); }

/** Current user as an Actor, or null. A bumped token_version or deactivated user signs the device out (NFR-7). */
export async function currentActor(): Promise<Actor | null> {
  const p = verifySession((await cookies()).get(COOKIE)?.value, secret());
  if (!p) return null;
  const [u] = await getDb().select().from(users).where(eq(users.id, p.uid));
  if (!u || !u.active || u.tokenVersion !== p.tv) return null;
  return { id: u.id, fullName: u.fullName, role: u.role, employeeId: u.employeeId };
}
export async function requireActor(): Promise<Actor> {
  const a = await currentActor();
  if (!a) redirect("/login");
  return a;
}
