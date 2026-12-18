/*
 * Loop offline shell (service worker), modeled on apps/dweebs-orig/sw.js.
 *
 * Scope is /apps/loop/ only (registered with that scope from index.html), so this
 * worker never intercepts the hub or sibling pods sharing the origin.
 *
 * Shape, same reasoning as dweebs:
 *   - Navigations are NETWORK-FIRST with a cache fallback, so a fresh deploy is
 *     never masked by a stale shell while the network is up.
 *   - Only same-origin GETs are handled. API calls, thumbnails and embeds are
 *     cross-origin and ignored completely — no cached opaque responses, and
 *     adult thumbnails/titles are never persisted in Cache Storage.
 *   - Only complete 200 responses are stashed; a cached error page must not
 *     become the permanent offline shell.
 *   - Activate drops only this pod's old caches (loop-*), never other apps'.
 *
 * Bump CACHE_VERSION when the shell changes.
 */

const CACHE_VERSION = 'loop-v1';
const SHELL = [
  '/apps/loop/',
  '/apps/loop/index.html',
  '/apps/loop/watch/',
  '/apps/loop/manifest.webmanifest',
  '/apps/loop/favicon.ico',
  '/apps/loop/icon-256.png',
  '/apps/loop/party.js',
  '/apps/loop/app.css',
  '/apps/loop/app.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_VERSION)
      // One missing shell entry must not abort the whole install.
      .then((cache) => Promise.allSettled(SHELL.map((path) => cache.add(path))))
      .then(() => self.skipWaiting())
  );
});

function stash(key, res) {
  if (!res || !res.ok || res.status !== 200) return;
  const copy = res.clone();
  caches.open(CACHE_VERSION).then((c) => c.put(key, copy)).catch(() => {});
}

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith('loop-') && k !== CACHE_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;

  let url;
  try { url = new URL(req.url); } catch { return; }
  if (url.origin !== self.location.origin) return; // API / thumbs / embeds: hands off
  if (!url.pathname.startsWith('/apps/loop/')) return;
  if (url.pathname.endsWith('/sw.js')) return; // never cache the worker itself

  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((res) => { stash(url.pathname, res); return res; })
        .catch(() => caches.match(url.pathname)
          .then((r) => r || caches.match('/apps/loop/index.html')))
    );
    return;
  }

  // Same-origin static assets: cache-first, refresh in the background.
  e.respondWith(
    caches.match(req).then((hit) => {
      const refreshed = fetch(req)
        .then((res) => { stash(req, res); return res; })
        .catch(() => hit);
      return hit || refreshed;
    })
  );
});
