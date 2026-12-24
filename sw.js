/*
 * Winkit v2 service worker: offline shell for the single-bar app.
 *
 * Scope is the site root. Strategy:
 *   - Navigations to the root shell: network-first, cached shell as the
 *     offline fallback, so a fresh deploy is never masked for long.
 *   - Shell assets (manifest, icons): cache-first.
 *   - Everything else is left alone: cross-origin requests (providers,
 *     the local daemon, Ollama), non-GET requests, and /apps/* paths,
 *     which belong to other apps with their own workers and caches.
 * Bump VERSION when the shell changes; activate() drops older
 * winkit-v2 caches.
 */

const VERSION = "winkit-v2-2026-12-22-extensions-entity-graph-wink-formless-life-migration-eval-role-morphing-fullscreen-shader-catalog-canary-portable-memory-ui-hierarchy-growth-honest-surfaces-cpst-ui-deep-polish-picker-connect-ui-deep-polish-2-provider-rehydrate-probe-stream-cap-call-bounds-settings-persist-vault-export-import-custom-local-base-connect-normalize-task-draft-home-polish-provider-onboarding-tap-targets-env-claim-guard-mobile-onboarding-env-owner-order-waitlist-capture-provider-cards-share-scrub-probe-orphan-guard-pairing-verify-metrics-consent-gate-picker-known-base-probe-disclosure-visible-studio-refresh-custom-model-github-star-premium-ui-cost-hardstop-cost-hardstop-keep-alive-copy-task-delivery-receipt-firstpaint-density-approval-truncation-task-contract-trajectory-run-view-lazy-css-gap-dedup-premium-ui2-env-import-premium-ui3-premium-ui4-premium-ui5-admin-xss-premium-ui6-premium-ui7-premium-ui8-premium-ui9-premium-ui10-premium-ui11-premium-ui12-premium-ui13-premium-ui14-premium-ui15-premium-ui16-premium-ui17-premium-ui18-st7-qualified-premium-ui19-premium-ui20-premium-ui21-premium-ui22-premium-ui23-premium-ui24-premium-ui25-premium-ui26-premium-ui27-premium-ui28-premium-ui29-premium-ui30-premium-ui31-premium-ui32-premium-ui33-premium-ui34-premium-ui35-st7-anchor-login-route-fix-2026-12-23";
const SHELL_CACHE = VERSION + "-shell";
const BASE = new URL("./", self.location.href).pathname;

const SHELL = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./icon.svg",
  "./icon-192.png",
  "./icon-512.png",
  "./favicon.svg",
  "./apple-touch-icon.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      /* One missing shell entry must not abort the whole install. */
      .then((cache) => Promise.allSettled(SHELL.map((path) => cache.add(new Request(path, { cache: "reload" })))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (k) =>
                k !== SHELL_CACHE &&
                (k.startsWith("winkit-v2-") || k.startsWith("wonder-"))
            )
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

function isShellAsset(pathname) {
  const rel = pathname.startsWith(BASE) ? pathname.slice(BASE.length) : pathname;
  return [
    "",
    "index.html",
    "trajectory-run-view.js",
    "trajectory-run-view.css",
    "manifest.webmanifest",
    "icon.svg",
    "icon-192.png",
    "icon-512.png",
    "favicon.svg",
    "favicon.ico",
    "apple-touch-icon.png"
  ].includes(rel);
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith(BASE + "apps/")) return;
  if (!isShellAsset(url.pathname)) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request, { cache: "no-store" })
        .then((response) => {
          const copy = response.clone();
          event.waitUntil(
            caches.open(SHELL_CACHE).then((cache) => cache.put("./index.html", copy))
          );
          return response;
        })
        .catch(() =>
          caches.match("./index.html", { ignoreSearch: true }).then(
            (hit) => hit || caches.match("./", { ignoreSearch: true })
          )
        )
    );
    return;
  }

  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then((hit) => {
      if (hit) return hit;
      return fetch(request).then((response) => {
        if (response.ok && response.type === "basic") {
          const copy = response.clone();
          event.waitUntil(
            caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy))
          );
        }
        return response;
      });
    })
  );
});
