/**
 * Offline queue for attendance saves (NFR-2, NFR-3).
 * Entries are encrypted before they reach storage. Nothing here approves anything: a synced entry is just a normal
 * save, and the server re-checks every rule (NFR-11). Pure logic with an injected store, so it is unit-testable.
 */
export type SavePayload = {
  employeeId: string; date: string; status: string; baseVersion: number;
  timeInAt: string | null; timeOutAt: string | null;
  absenceReason: string; absenceProofNote: string; overtimeReason: string; overtimeProofNote: string;
  deviceTimestamp: string; reason: string | null;
};
export type StoredEntry = {
  id: string; userId: string; /** employeeId|date, used to keep one entry per record */ key: string;
  status: "PENDING" | "NEEDS_ATTENTION"; queuedAt: string; iv: string; data: string;
};
export interface QueueStore {
  all(): Promise<StoredEntry[]>;
  put(e: StoredEntry): Promise<void>;
  remove(id: string): Promise<void>;
}
export interface Cipher {
  encrypt(plain: string): Promise<{ iv: string; data: string }>;
  decrypt(iv: string, data: string): Promise<string>;
}
export type SendResult =
  | { kind: "ok" }
  | { kind: "retry" }                       // offline, timeout or server trouble: keep and try later
  | { kind: "unauthenticated" }             // signed out: keep and wait for sign-in
  | { kind: "rejected"; message: string };  // the server refused it (locked month, conflict, rule): needs a person

export type QueueItem = { id: string; status: StoredEntry["status"]; queuedAt: string; payload: SavePayload; error?: string };
type Inner = { payload: SavePayload; error?: string };

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export function webCipher(key: CryptoKey): Cipher {
  return {
    async encrypt(plain) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const buf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plain));
      return { iv: b64(iv), data: b64(new Uint8Array(buf)) };
    },
    async decrypt(iv, data) {
      const buf = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, key, unb64(data));
      return new TextDecoder().decode(buf);
    },
  };
}

export class OfflineQueue {
  private flushing = false;
  constructor(private store: QueueStore, private cipher: Cipher, private newId: () => string = () => crypto.randomUUID()) {}

  private async seal(inner: Inner) { return this.cipher.encrypt(JSON.stringify(inner)); }
  private async open(e: StoredEntry): Promise<Inner> { return JSON.parse(await this.cipher.decrypt(e.iv, e.data)); }

  async list(userId: string): Promise<QueueItem[]> {
    const out: QueueItem[] = [];
    for (const e of (await this.store.all()).filter((x) => x.userId === userId).sort((a, b) => a.queuedAt.localeCompare(b.queuedAt))) {
      try { const i = await this.open(e); out.push({ id: e.id, status: e.status, queuedAt: e.queuedAt, payload: i.payload, error: i.error }); }
      catch { await this.store.remove(e.id); } // unreadable (key lost): cannot be sent, drop it
    }
    return out;
  }

  async hasPending(userId: string, employeeId: string, date: string): Promise<boolean> {
    return (await this.store.all()).some((e) => e.userId === userId && e.key === `${employeeId}|${date}` && e.status === "PENDING");
  }

  /** One entry per record: a newer save replaces an older waiting one but keeps the oldest baseVersion the server has not seen past. */
  async enqueue(userId: string, payload: SavePayload, now = new Date()): Promise<string> {
    const key = `${payload.employeeId}|${payload.date}`;
    let base = payload.baseVersion;
    let id = this.newId();
    for (const e of (await this.store.all()).filter((x) => x.userId === userId && x.key === key && x.status === "PENDING")) {
      base = Math.min(base, (await this.open(e)).payload.baseVersion);
      await this.store.remove(e.id);
    }
    const sealed = await this.seal({ payload: { ...payload, baseVersion: base } });
    await this.store.put({ id, userId, key, status: "PENDING", queuedAt: now.toISOString(), ...sealed });
    return id;
  }

  async discard(id: string): Promise<void> { await this.store.remove(id); }

  /** Sends waiting entries in order. Stops at the first retry/unauthenticated so order is kept. */
  async flush(userId: string, send: (p: SavePayload) => Promise<SendResult>): Promise<{ sent: number; rejected: number; stopped: "retry" | "unauthenticated" | null }> {
    if (this.flushing) return { sent: 0, rejected: 0, stopped: null };
    this.flushing = true;
    let sent = 0, rejected = 0;
    try {
      for (const e of (await this.store.all()).filter((x) => x.userId === userId && x.status === "PENDING").sort((a, b) => a.queuedAt.localeCompare(b.queuedAt))) {
        const inner = await this.open(e);
        const r = await send(inner.payload);
        if (r.kind === "ok") { await this.store.remove(e.id); sent++; }
        else if (r.kind === "rejected") {
          const sealed = await this.seal({ ...inner, error: r.message });
          await this.store.put({ ...e, status: "NEEDS_ATTENTION", ...sealed });
          rejected++;
        } else return { sent, rejected, stopped: r.kind };
      }
      return { sent, rejected, stopped: null };
    } finally { this.flushing = false; }
  }
}

/** Maps one save request to a SendResult. `fetchFn` is injectable for tests. */
export async function sendAttendance(payload: SavePayload, fetchFn: typeof fetch = fetch): Promise<SendResult> {
  let res: Response;
  try {
    res = await fetchFn("/api/attendance", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  } catch { return { kind: "retry" }; }
  if (res.ok) return { kind: "ok" };
  if (res.status === 401) return { kind: "unauthenticated" };
  if (res.status >= 500 || res.status === 408 || res.status === 429) return { kind: "retry" };
  const j = await res.json().catch(() => ({}));
  return { kind: "rejected", message: (j as { message?: string }).message ?? `The server refused this entry (${res.status}).` };
}
