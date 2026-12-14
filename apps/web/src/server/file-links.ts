import { createHmac, timingSafeEqual } from "node:crypto";

/** Short-lived signed link for one attachment (NFR-8). The download route also re-checks the session and access rules. */
export const LINK_TTL_MS = 5 * 60_000;

const mac = (id: string, exp: number, secret: string) =>
  createHmac("sha256", `file-link:${secret}`).update(`${id}.${exp}`).digest("base64url");

export function signFileLink(id: string, secret: string, nowMs = Date.now()): { path: string; expiresAt: number } {
  const exp = nowMs + LINK_TTL_MS;
  return { path: `/api/files/${id}?exp=${exp}&sig=${mac(id, exp, secret)}`, expiresAt: exp };
}

export function verifyFileLink(id: string, exp: string | null, sig: string | null, secret: string, nowMs = Date.now()): boolean {
  const e = Number(exp);
  if (!sig || !Number.isFinite(e) || e < nowMs) return false;
  const a = Buffer.from(sig), b = Buffer.from(mac(id, e, secret));
  return a.length === b.length && timingSafeEqual(a, b);
}
