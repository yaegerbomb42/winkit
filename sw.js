/*
 * Wonderments hub service worker.
 *
 * Registered from index.html at the origin root, so its scope is the whole
 * hub. Apps that ship their own worker (apps/loop, apps/world, ...) keep
 * control of their own directory: a child-scope worker always wins for its
 * clients, and this one only fills in for app paths without a worker.
 *
 * Strategy:
 *   - Hub shell (/, /index.html, hashed bundles, icons): CACHE-FIRST. Fast
 *     repeat loads and a working offline hub. The cache is versioned; bump
 *     VERSION when the shell changes and activate() drops the old copies.
 *   - Apps (/apps/*) and the shared, unversioned /assets/wonder-*.js runtime
 *     (identity, hub, multiplayer libs used across apps): NETWORK-FIRST. A
 *     fresh deploy is never masked by a stale cached copy; the cache is only
 *     an offline fallback.
 *   - Never intercepted: the yaeger API and multiplayer hosts on sslip.io,
 *     any cross-origin request, non-GET requests, range requests and the
 *     worker script itself.
 */

const VERSION = 'hub-v2026-12-18-wheel-five-only';
const OWN_PREFIX = 'wonder-hub-';
const SHELL_CACHE = `${OWN_PREFIX}shell-${VERSION}`;
const RUNTIME_CACHE = `${OWN_PREFIX}runtime-${VERSION}`;
// Bound the app fallback cache so it cannot grow without limit.
const RUNTIME_LIMIT = 120;
// Unversioned shared runtime libs (wonder-id.js, wonder-hub.js, wonder-mp.js...)
// are pulled by many apps from the hub origin. Cache-first would freeze them at
// whatever version happened to be cached, so they always revalidate online.
const SHARED_RUNTIME = /\/assets\/wonder-[^/]+\.js$/;

// Directory this worker was served from ('/' on GitHub Pages).
const BASE = new URL('./', self.location.href).pathname;

const SHELL = [
  './',
  './index.html',
  './favicon.svg',
  './favicon.ico',
  './apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      // One missing shell entry must not abort the whole install.
      .then((cache) => Promise.allSettled(SHELL.map((path) => cache.add(path))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith(OWN_PREFIX) && k !== SHELL_CACHE && k !== RUNTIME_CACHE)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

// Backends live on the Oracle VPS under sslip.io; the hub must never touch them.
function isBackendHost(hostname) {
  return hostname === 'sslip.io' || hostname.endsWith('.sslip.io');
}

// Only complete, same-origin, basic responses are worth keeping.
function stash(cacheName, key, response) {
  if (!response || response.status !== 200 || response.type !== 'basic') return Promise.resolve();
  const copy = response.clone();
  return caches
    .open(cacheName)
    .then((cache) => cache.put(key, copy))
    .catch(() => {});
}

async function trimRuntime() {
  const cache = await caches.open(RUNTIME_CACHE);
  const keys = await cache.keys();
  const extra = keys.length - RUNTIME_LIMIT;
  if (extra > 0) await Promise.all(keys.slice(0, extra).map((key) => cache.delete(key)));
}

// Hub shell: serve the cached copy, fill the cache on a miss.
async function cacheFirst(event, request) {
  const navigates = request.mode === 'navigate';
  const hit = await caches.match(request, { ignoreSearch: navigates });
  if (hit) return hit;

  try {
    const response = await fetch(request);
    event.waitUntil(stash(SHELL_CACHE, request, response));
    return response;
  } catch (error) {
    // Offline deep link (?app=...): fall back to the cached hub shell.
    if (navigates) {
      const shell = await caches.match(new URL('./index.html', self.location.href).href, {
        ignoreSearch: true,
      });
      if (shell) return shell;
    }
    throw error;
  }
}

// Apps and shared runtime libs: always try the network first, use the cache
// only when it fails. Shared libs are stashed with the shell so the bounded
// app cache cannot evict them.
async function networkFirst(event, request, cacheName, trim) {
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      const stored = stash(cacheName, request, response);
      event.waitUntil((trim ? stored.then(trimRuntime) : stored).catch(() => {}));
    }
    return response;
  } catch (error) {
    const hit = await caches.match(request, { ignoreSearch: request.mode === 'navigate' });
    if (hit) return hit;
    if (request.mode === 'navigate') {
      return new Response(
        '<!doctype html><meta charset="utf-8"><title>Offline</title>' +
          '<body style="font-family:system-ui;background:#06080d;color:#e2e8f0;padding:2rem">' +
          '<h1>Offline</h1><p>This app is not cached yet. Reconnect and reload.</p>' +
          '<p><a style="color:#93c5fd" href="' + BASE + '">Back to the hub</a></p>',
        { status: 503, headers: { 'content-type': 'text/html; charset=utf-8' } }
      );
    }
    throw error;
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (isBackendHost(url.hostname)) return; // API / MP on sslip.io: hands off
  if (url.origin !== self.location.origin) return; // fonts, embeds, thumbnails
  if (request.headers.has('range')) return; // media/range: let the browser do it
  if (url.pathname === `${BASE}sw.js`) return; // never cache the worker itself

  if (url.pathname.startsWith(`${BASE}apps/`)) {
    event.respondWith(networkFirst(event, request, RUNTIME_CACHE, true));
    return;
  }
  if (SHARED_RUNTIME.test(url.pathname)) {
    event.respondWith(networkFirst(event, request, SHELL_CACHE, false));
    return;
  }
  event.respondWith(cacheFirst(event, request));
});
