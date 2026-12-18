import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Runs with Node 22 native type stripping: import the TypeScript source directly.
const pwa = await import("../src/lib/pwa.ts");

// sw.js is a classic worker script, so it exports its pure helpers through
// module.exports when loaded outside a service worker.
const require = createRequire(import.meta.url);
const sw = require("../public/sw.js");

const PUBLIC_DIR = fileURLToPath(new URL("../public/", import.meta.url));
const ORIGIN = "https://winkit.example";

const classify = (overrides = {}) =>
  sw.classifyRequest({
    origin: ORIGIN,
    method: "GET",
    mode: "cors",
    destination: "",
    url: `${ORIGIN}/`,
    ...overrides,
  });

/* ───────────────────────── manifest ───────────────────────── */

test("manifest is a valid installable standalone PWA manifest", () => {
  const manifest = JSON.parse(readFileSync(join(PUBLIC_DIR, "manifest.webmanifest"), "utf8"));

  assert.equal(typeof manifest.name, "string");
  assert.ok(manifest.name.length > 0);
  assert.equal(typeof manifest.short_name, "string");
  assert.ok(manifest.short_name.length <= 12, "short_name stays launcher-sized");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.theme_color, "#08090b", "matches layout.tsx themeColor");
  assert.equal(manifest.background_color, "#08090b", "matches the app background");
  assert.equal(manifest.id, "/");
});

test("manifest icons are self-contained or point at real public files", () => {
  const manifest = JSON.parse(readFileSync(join(PUBLIC_DIR, "manifest.webmanifest"), "utf8"));
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length > 0);

  for (const icon of manifest.icons) {
    assert.equal(typeof icon.src, "string");
    assert.equal(typeof icon.sizes, "string");
    assert.equal(typeof icon.type, "string");
    assert.ok(icon.purpose.split(" ").every((p) => ["any", "maskable", "monochrome"].includes(p)));
    assert.ok(icon.sizes.split(" ").includes("192x192"), "icon covers the 192px install size");
    assert.ok(icon.sizes.split(" ").includes("512x512"), "icon covers the 512px install size");

    if (icon.src.startsWith("data:")) {
      const [meta, payload] = icon.src.slice("data:".length).split(",");
      assert.equal(meta, "image/svg+xml");
      const svg = decodeURIComponent(payload);
      assert.match(svg, /^<svg xmlns='http:\/\/www\.w3\.org\/2000\/svg'/);
      assert.match(svg, /viewBox='0 0 512 512'/);
      assert.match(svg, /fill='#08090b'/, "matches the app background");
      assert.match(svg, /#ffc43d/, "amber wink face from the app icon");
    } else {
      const relative = icon.src.replace(/^\//, "");
      assert.ok(existsSync(join(PUBLIC_DIR, relative)), `icon ${icon.src} must exist under public/`);
    }
  }
});

test("manifest shortcuts are named and resolve inside the app scope", () => {
  const manifest = JSON.parse(readFileSync(join(PUBLIC_DIR, "manifest.webmanifest"), "utf8"));
  assert.ok(Array.isArray(manifest.shortcuts) && manifest.shortcuts.length > 0);
  for (const shortcut of manifest.shortcuts) {
    assert.ok(shortcut.name && shortcut.short_name);
    assert.ok(shortcut.url.startsWith("/"), `shortcut ${shortcut.url} stays inside the scope`);
  }
});

/* ───────────────────────── service worker safety ───────────────────────── */

test("service worker never caches API or auth traffic", () => {
  const paths = [
    "/api/chat",
    "/api/auth/session",
    "/api/static/app.js",
    "/auth/login",
    "/login",
    "/logout",
    "/oauth/callback",
    "/pair",
    "/session",
    "/token",
  ];
  for (const path of paths) {
    assert.equal(classify({ url: ORIGIN + path }), "bypass", path);
  }
  // The /api root itself and auth pages stay uncached even as navigations.
  assert.equal(classify({ url: `${ORIGIN}/api` }), "bypass");
  assert.equal(classify({ url: `${ORIGIN}/login`, mode: "navigate", destination: "document" }), "bypass");
});

test("service worker never caches non-GET requests", () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD"]) {
    assert.equal(classify({ method, url: `${ORIGIN}/_next/static/chunks/app.js` }), "bypass", method);
    assert.equal(classify({ method, url: `${ORIGIN}/`, mode: "navigate", destination: "document" }), "bypass", method);
  }
});

test("service worker never caches cross-origin requests", () => {
  assert.equal(classify({ url: "https://other.example/_next/static/chunks/app.js" }), "bypass");
  assert.equal(classify({ url: "https://other.example/", mode: "navigate", destination: "document" }), "bypass");
  assert.equal(classify({ url: "https://other.example/fonts/x.woff2" }), "bypass");
});

test("service worker fails closed when the origin is unknown", () => {
  assert.equal(sw.classifyRequest({ url: `${ORIGIN}/_next/static/chunks/app.js`, method: "GET" }), "bypass");
});

test("HTML navigations are network-first", () => {
  assert.equal(classify({ url: `${ORIGIN}/`, mode: "navigate", destination: "document" }), "network-first");
  assert.equal(classify({ url: `${ORIGIN}/workspace`, mode: "navigate", destination: "document" }), "network-first");
  assert.equal(classify({ url: `${ORIGIN}/settings`, destination: "document" }), "network-first");
});

test("same-origin static assets are stale-while-revalidate", () => {
  const paths = [
    "/_next/static/chunks/main-123.js",
    "/_next/static/css/app.css",
    "/fonts/inter.woff2",
    "/images/screenshot.png",
    "/manifest.webmanifest",
  ];
  for (const path of paths) {
    assert.equal(classify({ url: ORIGIN + path }), "stale-while-revalidate", path);
  }
  // Auth heuristics are segment-anchored: hashed chunks are still cacheable.
  assert.equal(classify({ url: `${ORIGIN}/_next/static/chunks/auth-9f8.js` }), "stale-while-revalidate");
});

test("unknown same-origin GETs are network-only, never cached", () => {
  assert.equal(classify({ url: `${ORIGIN}/health` }), "network-only");
  assert.equal(classify({ url: `${ORIGIN}/some/route` }), "network-only");
});

test("only fresh, same-origin, non-redirected 200 responses are cacheable", () => {
  const fresh = { ok: true, status: 200, type: "basic", redirected: false };
  assert.equal(sw.isCacheableResponse(fresh), true);
  assert.equal(sw.isCacheableResponse({ ...fresh, ok: false, status: 500 }), false);
  assert.equal(sw.isCacheableResponse({ ...fresh, ok: false, status: 404 }), false);
  assert.equal(sw.isCacheableResponse({ ...fresh, type: "opaque", status: 0 }), false);
  assert.equal(sw.isCacheableResponse({ ...fresh, type: "cors" }), false);
  assert.equal(sw.isCacheableResponse({ ...fresh, redirected: true }), false);
  assert.equal(sw.isCacheableResponse(null), false);
});

test("activate cleanup removes stale winkit caches and keeps the current ones", () => {
  const existing = ["winkit-static-v0", "winkit-html-v0", sw.STATIC_CACHE, sw.HTML_CACHE, "another-app-cache"];
  assert.deepEqual(sw.cachesToDelete(existing), ["winkit-static-v0", "winkit-html-v0"]);
  assert.equal(sw.STATIC_CACHE, `${sw.CACHE_PREFIX}-static-${sw.CACHE_VERSION}`);
  assert.equal(sw.HTML_CACHE, `${sw.CACHE_PREFIX}-html-${sw.CACHE_VERSION}`);
});

/* ───────────────────────── platform detection ───────────────────────── */

const UA = {
  iphoneSafari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
  ipadDesktopSafari:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
  iosChrome:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.54 Mobile/15E148 Safari/604.1",
  androidChrome:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36",
  androidSamsung:
    "Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/23.0 Chrome/115.0.0.0 Mobile Safari/537.36",
  desktopChrome:
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  desktopFirefox: "Mozilla/5.0 (X11; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0",
  desktopEdge:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0",
};

test("detects iOS Safari and iPadOS masquerading as desktop Safari", () => {
  const iphone = pwa.detectPlatform({ userAgent: UA.iphoneSafari, maxTouchPoints: 5 });
  assert.equal(iphone.platform, "ios");
  assert.equal(iphone.browser, "safari");
  assert.equal(iphone.iosSafari, true);
  assert.equal(iphone.touch, true);

  const ipad = pwa.detectPlatform({ userAgent: UA.ipadDesktopSafari, maxTouchPoints: 5 });
  assert.equal(ipad.platform, "ios");
  assert.equal(ipad.ipadOs, true);
  assert.equal(ipad.iosSafari, true);

  // Same UA on a real Mac: no touch points, so it is desktop Safari.
  const mac = pwa.detectPlatform({ userAgent: UA.ipadDesktopSafari, maxTouchPoints: 0 });
  assert.equal(mac.platform, "desktop");
  assert.equal(mac.ipadOs, false);
  assert.equal(mac.iosSafari, false);
});

test("detects Android Chromium (Chrome and Samsung Internet)", () => {
  const chrome = pwa.detectPlatform({ userAgent: UA.androidChrome, maxTouchPoints: 5 });
  assert.equal(chrome.platform, "android");
  assert.equal(chrome.browser, "chrome");
  assert.equal(chrome.androidChromium, true);
  assert.equal(chrome.desktopChromium, false);
  assert.equal(chrome.iosSafari, false);

  const samsung = pwa.detectPlatform({ userAgent: UA.androidSamsung, maxTouchPoints: 5 });
  assert.equal(samsung.platform, "android");
  assert.equal(samsung.browser, "samsung-internet");
  assert.equal(samsung.androidChromium, true);
});

test("detects desktop browsers", () => {
  const chrome = pwa.detectPlatform({ userAgent: UA.desktopChrome });
  assert.equal(chrome.platform, "desktop");
  assert.equal(chrome.browser, "chrome");
  assert.equal(chrome.desktopChromium, true);

  const firefox = pwa.detectPlatform({ userAgent: UA.desktopFirefox });
  assert.equal(firefox.browser, "firefox");
  assert.equal(firefox.desktopChromium, false);

  const edge = pwa.detectPlatform({ userAgent: UA.desktopEdge });
  assert.equal(edge.browser, "edge");
  assert.equal(edge.desktopChromium, true);
});

test("iOS browsers other than Safari do not get the Safari install flow", () => {
  const iosChrome = pwa.detectPlatform({ userAgent: UA.iosChrome, maxTouchPoints: 5 });
  assert.equal(iosChrome.platform, "ios");
  assert.equal(iosChrome.browser, "chrome");
  assert.equal(iosChrome.iosSafari, false);
});

test("missing user agent is unknown, not desktop", () => {
  const none = pwa.detectPlatform(null);
  assert.equal(none.platform, "unknown");
  assert.equal(none.iosSafari, false);
  assert.equal(none.androidChromium, false);
});

/* ───────────────────────── standalone detection ───────────────────────── */

test("standalone detection covers the iOS flag and display-mode", () => {
  assert.equal(pwa.isStandalone({ navigator: { userAgent: UA.iphoneSafari, standalone: true } }), true);
  assert.equal(pwa.isStandalone({ displayModeStandalone: true }), true);
  assert.equal(pwa.isStandalone({ navigator: { userAgent: UA.iphoneSafari }, displayModeStandalone: false }), false);
  assert.equal(pwa.isStandalone(), false);
  // No window in Node: live signals degrade to "not standalone".
  assert.equal(pwa.isStandalone(pwa.readStandaloneSignals()), false);
});

/* ───────────────────────── beforeinstallprompt tracker ───────────────────────── */

function fakeInstallPrompt(outcome = "accepted") {
  const event = {
    prompted: 0,
    prevented: 0,
    prompt() {
      event.prompted += 1;
      return Promise.resolve();
    },
    preventDefault() {
      event.prevented += 1;
    },
    userChoice: Promise.resolve({ outcome, platform: "web" }),
  };
  return event;
}

test("install prompt tracker bridges beforeinstallprompt exactly once", async () => {
  const tracker = pwa.createInstallPromptTracker();
  const seen = [];
  const unsubscribe = tracker.subscribe((event) => seen.push(event));

  assert.equal(tracker.canPrompt(), false);
  assert.equal(await tracker.prompt(), "unavailable");
  assert.equal(tracker.capture({}), false);

  const event = fakeInstallPrompt("accepted");
  assert.equal(tracker.capture(event), true);
  assert.equal(event.prevented, 1, "the mini-infobar is suppressed");
  assert.equal(tracker.canPrompt(), true);
  assert.equal(seen.at(-1), event);

  // A second event is ignored while one is pending.
  assert.equal(tracker.capture(fakeInstallPrompt("dismissed")), false);

  assert.equal(await tracker.prompt(), "accepted");
  assert.equal(event.prompted, 1);
  assert.equal(tracker.canPrompt(), false);
  assert.equal(await tracker.prompt(), "unavailable");

  unsubscribe();
  const afterUnsubscribe = seen.length;
  tracker.capture(fakeInstallPrompt("dismissed"));
  assert.equal(seen.length, afterUnsubscribe, "unsubscribed listeners stay quiet");
});

test("install prompt tracker emits on clear", () => {
  const tracker = pwa.createInstallPromptTracker();
  const seen = [];
  tracker.subscribe((event) => seen.push(event?.userChoice ? "event" : null));
  tracker.capture(fakeInstallPrompt());
  tracker.clear();
  assert.deepEqual(seen, ["event", null]);
});

/* ───────────────────────── dismissal storage ───────────────────────── */

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

test("install banner dismissal round-trips through storage", () => {
  const storage = memoryStorage();
  assert.equal(pwa.isInstallBannerDismissed(storage), false);
  pwa.dismissInstallBanner(storage);
  assert.equal(storage.getItem(pwa.INSTALL_BANNER_KEY), "1");
  assert.equal(pwa.isInstallBannerDismissed(storage), true);
  pwa.resetInstallBannerDismissal(storage);
  assert.equal(pwa.isInstallBannerDismissed(storage), false);
});

test("broken or absent storage never throws", () => {
  const broken = {
    getItem() {
      throw new Error("denied");
    },
    setItem() {
      throw new Error("denied");
    },
    removeItem() {
      throw new Error("denied");
    },
  };
  assert.equal(pwa.isInstallBannerDismissed(broken), false);
  assert.doesNotThrow(() => pwa.dismissInstallBanner(broken));
  assert.doesNotThrow(() => pwa.resetInstallBannerDismissal(broken));
  assert.equal(pwa.isInstallBannerDismissed(null), false);
  assert.doesNotThrow(() => pwa.dismissInstallBanner(null));
});

/* ───────────────────────── service worker registration ───────────────────────── */

test("service worker registration is a safe no-op outside a browser", async () => {
  assert.equal(await pwa.registerServiceWorker(), null);
});

/* ───────────────────────── repo hygiene ───────────────────────── */

test("PWA sources contain none of the forbidden product terms", () => {
  // Built at runtime so this file never contains a literal match either.
  const forbidden = ["swarm" + "connect", "swarm" + "agents"];
  const sources = [
    join(PUBLIC_DIR, "manifest.webmanifest"),
    join(PUBLIC_DIR, "sw.js"),
    fileURLToPath(new URL("../src/lib/pwa.ts", import.meta.url)),
    fileURLToPath(new URL("../src/components/MobileInstallBanner.tsx", import.meta.url)),
  ];
  for (const source of sources) {
    const text = readFileSync(source, "utf8").toLowerCase();
    for (const term of forbidden) {
      assert.ok(!text.includes(term), `${source} must not contain a forbidden term`);
    }
  }
});
