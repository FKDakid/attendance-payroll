import { beforeEach, describe, expect, it } from "vitest";
import { OfflineQueue, sendAttendance, webCipher, type QueueStore, type SavePayload, type SendResult, type StoredEntry } from "../src/lib/offline-queue";

class MemStore implements QueueStore {
  rows = new Map<string, StoredEntry>();
  async all() { return [...this.rows.values()]; }
  async put(e: StoredEntry) { this.rows.set(e.id, e); }
  async remove(id: string) { this.rows.delete(id); }
}
const payload = (over: Partial<SavePayload> = {}): SavePayload => ({
  employeeId: "e1", date: "2026-03-02", status: "PRESENT", baseVersion: 0, timeInAt: "2026-03-02T08:00:00+02:00", timeOutAt: null,
  absenceReason: "secret sick note reason", absenceProofNote: "", overtimeReason: "", overtimeProofNote: "", deviceTimestamp: "2026-03-02T08:01:00+02:00", reason: null, ...over,
});
let store: MemStore, q: OfflineQueue, n: number;
beforeEach(async () => {
  store = new MemStore(); n = 0;
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  q = new OfflineQueue(store, webCipher(key), () => `id${++n}`);
});
const ok: SendResult = { kind: "ok" };

describe("offline queue (NFR-2, NFR-3)", () => {
  it("stores entries encrypted, readable only through the queue", async () => {
    await q.enqueue("u1", payload());
    const raw = JSON.stringify([...store.rows.values()]);
    expect(raw).not.toContain("secret sick note");
    expect(raw).not.toContain("08:00");
    expect(raw).not.toContain("PRESENT");
  });
  it("lists only the signed-in user's entries, oldest first", async () => {
    await q.enqueue("u1", payload({ date: "2026-03-03" }), new Date("2026-03-03T10:00:00Z"));
    await q.enqueue("u1", payload({ date: "2026-03-02" }), new Date("2026-03-02T10:00:00Z"));
    await q.enqueue("u2", payload({ employeeId: "e9" }));
    const l = await q.list("u1");
    expect(l.map((i) => i.payload.date)).toEqual(["2026-03-02", "2026-03-03"]);
  });
  it("keeps one entry per record and the oldest base version", async () => {
    await q.enqueue("u1", payload({ baseVersion: 2, timeOutAt: null }));
    await q.enqueue("u1", payload({ baseVersion: 2, timeOutAt: "2026-03-02T17:00:00+02:00" }));
    const l = await q.list("u1");
    expect(l).toHaveLength(1);
    expect(l[0]!.payload.timeOutAt).toBe("2026-03-02T17:00:00+02:00");
    expect(l[0]!.payload.baseVersion).toBe(2);
    expect(await q.hasPending("u1", "e1", "2026-03-02")).toBe(true);
    expect(await q.hasPending("u1", "e1", "2026-03-09")).toBe(false);
  });
  it("uploads in order and clears what was accepted", async () => {
    await q.enqueue("u1", payload({ date: "2026-03-02" }), new Date("2026-03-02T10:00:00Z"));
    await q.enqueue("u1", payload({ date: "2026-03-03" }), new Date("2026-03-03T10:00:00Z"));
    const seen: string[] = [];
    const r = await q.flush("u1", async (p) => { seen.push(p.date); return ok; });
    expect(seen).toEqual(["2026-03-02", "2026-03-03"]);
    expect(r).toEqual({ sent: 2, rejected: 0, stopped: null });
    expect(await q.list("u1")).toHaveLength(0);
  });
  it("keeps entries and stops when offline or signed out", async () => {
    await q.enqueue("u1", payload({ date: "2026-03-02" }), new Date("2026-03-02T10:00:00Z"));
    await q.enqueue("u1", payload({ date: "2026-03-03" }), new Date("2026-03-03T10:00:00Z"));
    let calls = 0;
    expect(await q.flush("u1", async () => { calls++; return { kind: "retry" }; })).toMatchObject({ sent: 0, stopped: "retry" });
    expect(calls).toBe(1);
    expect(await q.flush("u1", async () => ({ kind: "unauthenticated" }))).toMatchObject({ stopped: "unauthenticated" });
    expect((await q.list("u1")).every((i) => i.status === "PENDING")).toBe(true);
  });
  it("a refused entry needs attention but does not block later ones, and is not retried", async () => {
    await q.enqueue("u1", payload({ date: "2026-03-02" }), new Date("2026-03-02T10:00:00Z"));
    await q.enqueue("u1", payload({ date: "2026-03-03" }), new Date("2026-03-03T10:00:00Z"));
    const r = await q.flush("u1", async (p) => (p.date === "2026-03-02" ? { kind: "rejected", message: "Payroll month 2026-03 is LOCKED" } : ok));
    expect(r).toEqual({ sent: 1, rejected: 1, stopped: null });
    const l = await q.list("u1");
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ status: "NEEDS_ATTENTION", error: "Payroll month 2026-03 is LOCKED" });
    let calls = 0;
    await q.flush("u1", async () => { calls++; return ok; });
    expect(calls).toBe(0);
    await q.discard(l[0]!.id);
    expect(await q.list("u1")).toHaveLength(0);
  });
  it("never uploads another user's entries", async () => {
    await q.enqueue("u2", payload());
    let calls = 0;
    await q.flush("u1", async () => { calls++; return ok; });
    expect(calls).toBe(0);
    expect(await q.list("u2")).toHaveLength(1);
  });
  it("does not run two uploads at once", async () => {
    await q.enqueue("u1", payload());
    let calls = 0;
    const slow = async () => { calls++; await new Promise((r) => setTimeout(r, 20)); return ok; };
    await Promise.all([q.flush("u1", slow), q.flush("u1", slow)]);
    expect(calls).toBe(1);
  });
  it("drops entries it can no longer decrypt instead of failing forever", async () => {
    await q.enqueue("u1", payload());
    const other = new OfflineQueue(store, webCipher(await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])));
    expect(await other.list("u1")).toHaveLength(0);
    expect(store.rows.size).toBe(0);
  });
});

describe("sendAttendance result mapping", () => {
  const res = (status: number, body: unknown = {}) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  it("maps network failure, 5xx and 401 to keep-and-retry", async () => {
    expect(await sendAttendance(payload(), (async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch)).toEqual({ kind: "retry" });
    expect(await sendAttendance(payload(), res(500))).toEqual({ kind: "retry" });
    expect(await sendAttendance(payload(), res(401))).toEqual({ kind: "unauthenticated" });
    expect(await sendAttendance(payload(), res(200))).toEqual({ kind: "ok" });
  });
  it("maps rule violations, locked months and conflicts to needs-attention with the server's message", async () => {
    expect(await sendAttendance(payload(), res(423, { message: "Month locked" }))).toEqual({ kind: "rejected", message: "Month locked" });
    expect(await sendAttendance(payload(), res(409, { message: "Changed by someone else" }))).toEqual({ kind: "rejected", message: "Changed by someone else" });
    expect(await sendAttendance(payload(), res(422, { message: "Time Out is in the future." }))).toMatchObject({ kind: "rejected" });
  });
});
