import { OfflineQueue, webCipher, type QueueStore, type StoredEntry } from "./offline-queue";

/** Browser-only: IndexedDB storage plus a non-extractable AES-GCM key kept in the same database. */
const DB = "attendance-offline", ENTRIES = "entries", KEYS = "keys";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore(ENTRIES, { keyPath: "id" }); r.result.createObjectStore(KEYS); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
const req = <T,>(r: IDBRequest<T>) => new Promise<T>((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

const idbStore = (db: IDBDatabase): QueueStore => ({
  all: () => req(db.transaction(ENTRIES).objectStore(ENTRIES).getAll() as IDBRequest<StoredEntry[]>),
  put: async (e) => { await req(db.transaction(ENTRIES, "readwrite").objectStore(ENTRIES).put(e)); },
  remove: async (id) => { await req(db.transaction(ENTRIES, "readwrite").objectStore(ENTRIES).delete(id)); },
});

let cached: Promise<OfflineQueue> | null = null;
export function getQueue(): Promise<OfflineQueue> {
  cached ??= (async () => {
    const db = await open();
    let key = await req(db.transaction(KEYS).objectStore(KEYS).get("k") as IDBRequest<CryptoKey | undefined>);
    if (!key) {
      key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      await req(db.transaction(KEYS, "readwrite").objectStore(KEYS).put(key, "k"));
    }
    return new OfflineQueue(idbStore(db), webCipher(key));
  })();
  return cached;
}
