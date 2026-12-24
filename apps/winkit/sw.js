/**
 * winkit service worker.
 *
 * Caching policy (deliberately conservative):
 *  - HTML navigations: network-first, cached copy as the offline fallback.
 *  - Same-origin static assets (/_next/static, fonts, images, manifest):
 *    stale-while-revalidate.
 *  - Everything else: not intercepted.
 *  - NEVER cached: /api/ and auth/stateful endpoints, non-GET requests,
 *    cross-origin requests, opaque or redirected responses.
 *
 * This file is served as a classic worker script, so it uses no import/export
 * syntax. The pure routing helpers are attached to `module.exports` when the
 * file is loaded outside a service worker (Node tests), which keeps the code
 * exercised by tests/pwa.test.mjs identical to what runs in production.
 */

"use strict";

/** Bump to invalidate every winkit cache on the next deploy. */
const CACHE_VERSION = "v2-login-route-fix-2026-12-23";
const CACHE_PREFIX = "winkit";
const STATIC_CACHE = `${CACHE_PREFIX}-static-${CACHE_VERSION}`;
const HTML_CACHE = `${CACHE_PREFIX}-html-${CACHE_VERSION}`;
const EXPECTED_CACHES = [STATIC_CACHE, HTML_CACHE];

/** Same-origin path prefixes that only ever hold immutable build output. */
const STATIC_PATH_PREFIXES = ["/_next/static/", "/_next/image", "/fonts/", "/images/", "/icons/", "/assets/"];

/** Extensions that are static by nature (hashed chunks, fonts, media). */
const STATIC_FILE = /\.(?:css|js|mjs|map|webmanifest|woff2?|ttf|otf|eot|png|jpe?g|gif|webp|avif|svg|ico|mp4|webm)$/i;

/**
 * Requests that must never touch a cache: the API surface, auth/session
 * routes, pairing and OAuth callbacks. Matched as whole path segments so a
 * hashed chunk such as /_next/static/chunks/auth-9f8.js is unaffected.
 */
const NEVER_CACHE_PREFIXES = [
  "/api/",
  "/winkit/",
  "/auth",
  "/login",
  "/logout",
  "/oauth",
  "/pair",
  "/session",
  "/token",
  "/connect",
  "/callback",
  "/signin",
  "/signout",
  "/account",
];

/* ───────────────────────── pure helpers (tested in Node) ───────────────────────── */

/**
 * Decide what the fetch handler should do with a request.
 *
 * @param {{ url: string, method?: string, mode?: string, destination?: string, origin?: string }} request
 *   `origin` is the worker's own origin; when it is missing the request is
 *   treated as untrusted and bypasses the cache (fail closed).
 * @returns {"bypass" | "network-first" | "stale-while-revalidate" | "network-only"}
 */
function classifyRequest(request) {
  const method = (request.method || "GET").toUpperCase();
  if (method !== "GET") return "bypass";

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return "bypass";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "bypass";
  if (!request.origin || url.origin !== request.origin) return "bypass";

  const path = url.pathname;
  for (const prefix of NEVER_CACHE_PREFIXES) {
    const exact = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
    if (path === exact || path.startsWith(exact + "/")) return "bypass";
  }

  if (request.mode === "navigate" || request.destination === "document") return "network-first";

  for (const prefix of STATIC_PATH_PREFIXES) {
    if (path.startsWith(prefix)) return "stale-while-revalidate";
  }
  if (STATIC_FILE.test(path)) return "stale-while-revalidate";

  return "network-only";
}

/**
 * Whether a response is safe to put in a cache: a real 200 from our own
 * origin, not opaque (cross-origin no-cors), not redirected (the body may
 * belong to a different URL, e.g. an auth redirect).
 */
function isCacheableResponse(response) {
  return Boolean(
    response &&
      response.ok === true &&
      response.status === 200 &&
      (response.type === "basic" || response.type === "default") &&
      response.redirected !== true,
  );
}

/** Winkit caches that no longer match the current version (for activate). */
function cachesToDelete(existing) {
  return existing.filter((name) => name.startsWith(`${CACHE_PREFIX}-`) && !EXPECTED_CACHES.includes(name));
}

/* ───────────────────────── worker runtime ───────────────────────── */

const inServiceWorker =
  typeof self !== "undefined" &&
  typeof ServiceWorkerGlobalScope !== "undefined" &&
  self instanceof ServiceWorkerGlobalScope;

if (inServiceWorker) {
  self.addEventListener("install", (event) => {
    event.waitUntil(
      (async () => {
        const [html, staticCache] = await Promise.all([caches.open(HTML_CACHE), caches.open(STATIC_CACHE)]);
        // Best effort: a missing shell must not block the worker update. Seed
        // through the same cacheability gate as fetch handling, so a redirect
        // (e.g. to a sign-in page) or an error response is never stored.
        const seed = async (cache, url) => {
          const response = await fetch(url);
          if (isCacheableResponse(response)) await cache.put(url, response.clone());
        };
        await Promise.allSettled([seed(html, "/"), seed(staticCache, "/manifest.webmanifest")]);
        await self.skipWaiting();
      })(),
    );
  });

  self.addEventListener("activate", (event) => {
    event.waitUntil(
      (async () => {
        const names = await caches.keys();
        await Promise.all(cachesToDelete(names).map((name) => caches.delete(name)));
        await self.clients.claim();
      })(),
    );
  });

  self.addEventListener("fetch", (event) => {
    const { request } = event;
    const plan = classifyRequest({
      url: request.url,
      method: request.method,
      mode: request.mode,
      destination: request.destination,
      origin: self.location.origin,
    });

    if (plan === "network-first") event.respondWith(networkFirst(event));
    else if (plan === "stale-while-revalidate") event.respondWith(staleWhileRevalidate(event));
    // "bypass" and "network-only": let the browser handle it untouched.
  });

  self.addEventListener("message", (event) => {
    if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
  });

  async function networkFirst(event) {
    const { request } = event;
    const cache = await caches.open(HTML_CACHE);
    try {
      const response = await fetch(request, { cache: "no-store" });
      if (isCacheableResponse(response)) await cache.put(request, response.clone());
      return response;
    } catch (error) {
      const cached = (await cache.match(request)) || (await cache.match("/"));
      if (cached) return cached;
      throw error;
    }
  }

  async function staleWhileRevalidate(event) {
    const { request } = event;
    const cache = await caches.open(STATIC_CACHE);
    const cached = await cache.match(request);
    const refresh = fetch(request).then(async (response) => {
      if (isCacheableResponse(response)) await cache.put(request, response.clone());
      return response;
    });
    if (cached) {
      event.waitUntil(refresh.catch(() => {}));
      return cached;
    }
    return refresh;
  }
}

/* ───────────────────────── Node test surface ───────────────────────── */

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    CACHE_VERSION,
    CACHE_PREFIX,
    STATIC_CACHE,
    HTML_CACHE,
    EXPECTED_CACHES,
    STATIC_PATH_PREFIXES,
    NEVER_CACHE_PREFIXES,
    classifyRequest,
    isCacheableResponse,
    cachesToDelete,
  };
}
