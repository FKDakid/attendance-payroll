"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { getQueue } from "@/lib/offline-store";
import { sendAttendance, type QueueItem, type SavePayload } from "@/lib/offline-queue";
import { useRouter } from "next/navigation";

export type SubmitOutcome = { kind: "saved" } | { kind: "queued" } | { kind: "rejected"; message: string };
type Ctx = {
  submitAttendance: (p: SavePayload) => Promise<SubmitOutcome>;
  items: QueueItem[]; online: boolean; syncing: boolean; needsSignIn: boolean;
  discard: (id: string) => Promise<void>; syncNow: () => Promise<void>;
};
const SyncCtx = createContext<Ctx | null>(null);
export const useSync = () => { const c = useContext(SyncCtx); if (!c) throw new Error("SyncProvider missing"); return c; };

export function SyncProvider({ userId, children }: { userId: string; children: React.ReactNode }) {
  const router = useRouter();
  const [items, setItems] = useState<QueueItem[]>([]);
  const [online, setOnline] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [needsSignIn, setNeedsSignIn] = useState(false);

  const refresh = useCallback(async () => { try { setItems(await (await getQueue()).list(userId)); } catch { /* storage unavailable */ } }, [userId]);

  const syncNow = useCallback(async () => {
    try {
      const q = await getQueue();
      if (!(await q.list(userId)).some((i) => i.status === "PENDING")) return;
      setSyncing(true);
      const r = await q.flush(userId, (p) => sendAttendance(p));
      setNeedsSignIn(r.stopped === "unauthenticated");
      if (r.sent > 0) router.refresh();
    } catch { /* try again later */ } finally { setSyncing(false); await refresh(); }
  }, [userId, refresh, router]);

  const submitAttendance = useCallback(async (p: SavePayload): Promise<SubmitOutcome> => {
    const q = await getQueue().catch(() => null);
    // Keep order: if an older save for this record is still waiting, queue behind it.
    if (q && (!navigator.onLine || (await q.hasPending(userId, p.employeeId, p.date)))) { await q.enqueue(userId, p); await refresh(); void syncNow(); return { kind: "queued" }; }
    const r = await sendAttendance(p);
    if (r.kind === "ok") return { kind: "saved" };
    if (r.kind === "rejected") return { kind: "rejected", message: r.message };
    if (r.kind === "unauthenticated") { if (q) { await q.enqueue(userId, p); await refresh(); } setNeedsSignIn(true); return q ? { kind: "queued" } : { kind: "rejected", message: "Please sign in again." }; }
    if (!q) return { kind: "rejected", message: "No connection, and this browser cannot store entries offline." };
    await q.enqueue(userId, p); await refresh(); return { kind: "queued" };
  }, [userId, refresh, syncNow]);

  const discard = useCallback(async (id: string) => { await (await getQueue()).discard(id); await refresh(); }, [refresh]);

  const syncRef = useRef(syncNow); syncRef.current = syncNow;
  useEffect(() => {
    setOnline(navigator.onLine);
    void refresh(); void syncRef.current();
    const on = () => { setOnline(true); void syncRef.current(); };
    const off = () => setOnline(false);
    window.addEventListener("online", on); window.addEventListener("offline", off);
    const t = setInterval(() => void syncRef.current(), 30_000);
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); clearInterval(t); };
  }, [refresh]);

  const value = useMemo(() => ({ submitAttendance, items, online, syncing, needsSignIn, discard, syncNow }), [submitAttendance, items, online, syncing, needsSignIn, discard, syncNow]);
  return <SyncCtx.Provider value={value}>{children}</SyncCtx.Provider>;
}

/** NFR-3: "3 entries waiting to upload" / "All synced". Entries the server refused stay listed until someone deals with them. */
export function SyncIndicator() {
  const { items, online, syncing, needsSignIn, discard, syncNow } = useSync();
  const [open, setOpen] = useState(false);
  const waiting = items.filter((i) => i.status === "PENDING").length;
  const attention = items.filter((i) => i.status === "NEEDS_ATTENTION");
  const text = !online ? `Offline${waiting ? ` · ${waiting} waiting to upload` : ""}`
    : syncing ? "Uploading…"
    : waiting ? `${waiting} ${waiting === 1 ? "entry" : "entries"} waiting to upload`
    : attention.length ? `${attention.length} need attention` : "All synced";
  const tone = !online || waiting ? "bg-amber-50 text-amber-800 ring-amber-200" : attention.length ? "bg-red-50 text-red-800 ring-red-200" : "bg-emerald-50 text-emerald-800 ring-emerald-200";
  return (
    <div className="relative">
      <button className={`badge ${tone}`} onClick={() => setOpen(!open)} aria-live="polite">{text}</button>
      {open && (
        <div className="absolute right-0 z-20 mt-2 w-96 space-y-2 rounded-lg border border-slate-200 bg-white p-3 text-sm shadow-lg">
          {needsSignIn && <p className="text-red-700">You were signed out. Sign in again and the waiting entries will upload.</p>}
          {items.length === 0 && <p className="text-slate-600">Nothing is waiting. Everything you saved is on the server.</p>}
          {items.map((i) => (
            <div key={i.id} className="rounded border border-slate-200 p-2">
              <div className="font-medium">{i.payload.date} · {i.payload.status.replaceAll("_", " ").toLowerCase()}</div>
              <div className="text-xs text-slate-500">Saved on this device {new Date(i.queuedAt).toLocaleString("en-GB")}</div>
              {i.status === "NEEDS_ATTENTION" && (
                <>
                  <p className="mt-1 text-red-700">The server did not accept this entry: {i.error}</p>
                  <button className="btn mt-1" onClick={() => discard(i.id)}>Discard</button>
                  <span className="ml-2 text-xs text-slate-500">Then re-enter it on the register if it is still needed.</span>
                </>
              )}
              {i.status === "PENDING" && <p className="mt-1 text-xs text-amber-800">Waiting to upload. It is not approved until it is submitted and verified.</p>}
            </div>
          ))}
          <button className="btn" onClick={() => void syncNow()} disabled={!online || syncing}>Upload now</button>
        </div>
      )}
    </div>
  );
}
