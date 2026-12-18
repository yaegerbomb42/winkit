/*
 * StickShot Arena offline shell (service worker), modeled on apps/loop/sw.js.
 * Scope /apps/stickshot-orig/ only. Navigations network-first with cache
 * fallback; only same-origin GETs handled (game socket/API are cross-origin
 * and ignored); only complete 200s stashed; activate drops only stickshot-*.
 * Bump CACHE_VERSION when the shell changes.
 */
const CACHE_VERSION = 'stickshot-v5';
const SHELL = [
  '/apps/stickshot-orig/',
  '/apps/stickshot-orig/index.html',
  '/apps/stickshot-orig/manifest.webmanifest',
  '/apps/stickshot-orig/icon-192.png',
  '/apps/stickshot-orig/icon-256.png',
  '/apps/stickshot-orig/icon-512.png',
  '/apps/stickshot-orig/icon-maskable-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE_VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('stickshot-') && k !== CACHE_VERSION)
        .map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith('/apps/stickshot-orig/')) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE_VERSION).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request).then((hit) => hit || caches.match('/apps/stickshot-orig/index.html')))
  );
});
