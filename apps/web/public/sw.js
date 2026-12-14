/* Keeps the daily register usable with no signal (NFR-2). Network first, so online users always get fresh data;
   the last visited register pages and app files are the fallback. API calls are never cached. */
const CACHE = "attendance-shell-v1";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("message", (e) => { if (e.data === "CLEAR") e.waitUntil(caches.keys().then((ks) => Promise.all(ks.map((k) => caches.delete(k))))); });

const cacheable = (url, req) =>
  url.origin === self.location.origin && req.method === "GET" &&
  (url.pathname.startsWith("/_next/static/") || url.pathname === "/register" || url.pathname === "/my");

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || req.method !== "GET" || url.pathname.startsWith("/api/")) return;
  event.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res.ok && !res.redirected && cacheable(url, req)) (await caches.open(CACHE)).put(req, res.clone());
      return res;
    } catch {
      const hit = await caches.match(req, { ignoreVary: true }) || (req.mode === "navigate" && (await caches.match("/register")));
      if (hit) return hit;
      return new Response("<!doctype html><meta name=viewport content='width=device-width'><body style='font-family:sans-serif;padding:2rem'><h1>You are offline</h1><p>Open the daily register while online once, and it will be available here without a connection.</p>", { status: 503, headers: { "content-type": "text/html" } });
    }
  })());
});
