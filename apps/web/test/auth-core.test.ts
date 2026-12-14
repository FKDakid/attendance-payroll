import { describe, expect, it } from "vitest";
import { hashPassword, signSession, verifyPassword, verifySession } from "../src/server/auth-core";

const secret = "s".repeat(40);
describe("auth core", () => {
  it("hashes and verifies passwords; salts differ", () => {
    const h = hashPassword("correct horse");
    expect(verifyPassword("correct horse", h)).toBe(true);
    expect(verifyPassword("wrong", h)).toBe(false);
    expect(hashPassword("correct horse")).not.toBe(h);
    expect(verifyPassword("x", "garbage")).toBe(false);
  });
  it("signs sessions, rejects tampering, wrong secret and expiry", () => {
    const t = signSession({ uid: "u1", tv: 0, exp: 2_000 }, secret);
    expect(verifySession(t, secret, 1_000)?.uid).toBe("u1");
    expect(verifySession(t, secret, 3_000)).toBeNull();
    expect(verifySession(t, "o".repeat(40), 1_000)).toBeNull();
    const [body, sig] = t.split(".");
    const forged = Buffer.from(JSON.stringify({ uid: "admin", tv: 0, exp: 9e12 })).toString("base64url");
    expect(verifySession(`${forged}.${sig}`, secret, 1_000)).toBeNull();
    expect(verifySession(undefined, secret)).toBeNull();
    expect(body).toBeTruthy();
  });
});
