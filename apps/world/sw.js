/* Infinite Worlds service worker — cache-first app shell, versioned.
   Scope is this directory only (relative paths). Bump VERSION to invalidate.
   API/bridge traffic (cross-origin) is never intercepted. */
const VERSION = "infinite-worlds-v1";
const SHELL = ["./", "./index.html", "./manifest.webmanifest", "./icon.svg", "./world-enhance.js"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(VERSION)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
      .catch(() => { /* shell cache is best-effort; pod must work without it */ })
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
      .catch(() => {})
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((hit) => {
      const network = fetch(event.request).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(VERSION).then((cache) => cache.put(event.request, copy)).catch(() => {});
        }
        return res;
      }).catch(() => hit);
      // Cache-first for the shell, network refresh in background.
      return hit || network;
    })
  );
});
