// assets/wonder-hub.js — loaded in a vm sandbox with a minimal fake DOM
// (see lib/harness.mjs). The hub exposes only window.WonderHub
// (openPalette, activatePod, registry, recents, favorites, toggleFavorite),
// so search/filter/ranking behavior is tested through the public palette the
// hub builds, and favorites/recents through WonderHub + localStorage.
// Timers are virtual in the harness: no real sleeping anywhere.

import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {
  FakeElement,
  checkSyntax,
  jsonResponse,
  loadWonderHub,
  makeFetch,
  readJson,
  readText,
  tick,
} from "./lib/harness.mjs";

const plain = (x) => JSON.parse(JSON.stringify(x));

function stubWonderID(overrides = {}) {
  return {
    user: null,
    isLoggedIn: () => false,
    onAuth: () => {},
    logout() {},
    openAuthModal() {},
    saveSettings: async () => {},
    settings: async () => ({}),
    activity: async () => [],
    search: async () => null,
    platformApps: async () => null,
    postActivity: async () => false,
    ...overrides,
  };
}

/** Depth-first collect of elements under `root` whose textContent contains `needle`. */
function findByText(root, needle, out = []) {
  for (const child of root.children || []) {
    if (typeof child.textContent === "string" && child.textContent.includes(needle)) out.push(child);
    findByText(child, needle, out);
  }
  return out;
}

const starIdx = (html, slug) => html.indexOf(`data-star="${slug}"`);

test("node --check passes for assets/wonder-hub.js", () => {
  const r = checkSyntax("assets/wonder-hub.js");
  assert.ok(r.ok, `node --check failed:\n${r.stderr}`);
});

test("without a document the hub is a no-op (window.WonderHub stays undefined)", () => {
  const sandbox = { console };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readText("assets/wonder-hub.js"), sandbox, { filename: "assets/wonder-hub.js" });
  assert.equal(sandbox.WonderHub, undefined);
});

test("boot fetches assets/apps-registry.json and exposes it via WonderHub.registry()", async () => {
  const registryJson = readJson("assets/apps-registry.json");
  const { WonderHub, calls } = loadWonderHub({ registry: registryJson });
  await tick();
  assert.ok(WonderHub, "WonderHub must be exposed when a document exists");
  assert.deepEqual(plain(WonderHub.registry()), registryJson.apps);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "assets/apps-registry.json");
});

test("registry fetch failure falls back to WonderID.platformApps() (mapping direct links)", async () => {
  const serverApps = [
    { slug: "drive", name: "Drive", cat: "3d", tagline: "Mountains" },
    { slug: "loop", name: "Looper", cat: "ai", tagline: "Music" },
  ];
  const fetchFn = makeFetch(() => {
    throw new Error("registry offline");
  });
  const wid = stubWonderID({ platformApps: async () => serverApps });
  const { WonderHub } = loadWonderHub({ fetchFn, wonderID: wid });
  await tick();
  const reg = plain(WonderHub.registry());
  assert.deepEqual(
    reg.map((a) => a.slug),
    ["drive", "loop"]
  );
  assert.equal(reg[0].direct, "/apps/drive/index.html", "fallback must synthesize direct links");
  assert.equal(reg[1].direct, "/apps/loop/index.html");
});

test("registry fetch failure with no WonderID yields an empty registry (hub still boots)", async () => {
  const fetchFn = makeFetch(() => jsonResponse(500, {}));
  const { WonderHub } = loadWonderHub({ fetchFn });
  await tick();
  assert.deepEqual(plain(WonderHub.registry()), []);
  assert.deepEqual(plain(WonderHub.favorites()), []);
});

test("favorites: seeded storage read, toggle add/remove, newest-first, persisted as JSON", async () => {
  const { WonderHub, store } = loadWonderHub({
    storageSeed: { "wonder:favs": JSON.stringify(["drive", "loop"]) },
  });
  await tick();
  assert.deepEqual(plain(WonderHub.favorites()), ["drive", "loop"]);
  assert.deepEqual(plain(WonderHub.toggleFavorite("winkit")), ["winkit", "drive", "loop"], "new favorite must be first");
  assert.deepEqual(JSON.parse(store.get("wonder:favs")), ["winkit", "drive", "loop"], "favorites must persist to wonder:favs");
  assert.deepEqual(plain(WonderHub.toggleFavorite("drive")), ["winkit", "loop"], "toggling an existing favorite removes it");
});

test("favorites are capped at 20 entries", async () => {
  const { WonderHub } = loadWonderHub();
  await tick();
  for (let i = 0; i < 21; i++) WonderHub.toggleFavorite("fav" + i);
  const favs = plain(WonderHub.favorites());
  assert.equal(favs.length, 20);
  assert.equal(favs[0], "fav20");
  assert.ok(!favs.includes("fav0"), "oldest favorite must be dropped past the cap");
});

test("toggling a favorite syncs to the signed-in account (_global settings)", async () => {
  const saveCalls = [];
  const wid = stubWonderID({
    isLoggedIn: () => true,
    saveSettings: async (obj, appId) => {
      saveCalls.push([obj, appId]);
    },
  });
  const { WonderHub } = loadWonderHub({ wonderID: wid });
  await tick();
  WonderHub.toggleFavorite("drive");
  assert.deepEqual(plain(saveCalls), [[{ favorites: ["drive"] }, "_global"]]);
});

test("boot pulls account favorites only when local favorites are empty", async () => {
  const wid = stubWonderID({
    isLoggedIn: () => true,
    settings: async () => ({ favorites: ["winkit", "loop"] }),
  });
  const pulled = loadWonderHub({ wonderID: wid });
  await tick(10);
  assert.deepEqual(plain(pulled.WonderHub.favorites()), ["winkit", "loop"], "empty local favs must adopt the account copy");

  const local = loadWonderHub({
    wonderID: wid,
    storageSeed: { "wonder:favs": JSON.stringify(["drive"]) },
  });
  await tick(10);
  assert.deepEqual(plain(local.WonderHub.favorites()), ["drive"], "non-empty local favs must win over the account copy");
});

test("recents: pod iframe observed at boot is pushed to the front, deduped, capped at 8", async () => {
  const seeded = ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"];
  const { WonderHub } = loadWonderHub({
    frameSrc: "/apps/drive/index.html",
    storageSeed: { "wonder:recents": JSON.stringify(seeded) },
  });
  await tick();
  const recents = plain(WonderHub.recents());
  assert.equal(recents.length, 8, "recents must stay capped at 8");
  assert.equal(recents[0], "drive", "observed pod must become the most recent");
  assert.deepEqual(recents.slice(1), seeded.slice(0, 7), "oldest recent must be dropped past the cap");

  const dup = loadWonderHub({
    frameSrc: "/apps/puckoff/index.html",
    storageSeed: { "wonder:recents": JSON.stringify(["drive", "puckoff"]) },
  });
  await tick();
  assert.deepEqual(plain(dup.WonderHub.recents()), ["puckoff", "drive"], "re-opening a pod must dedupe it to the front");
});

test("deep link ?app=<unknown> toasts 'unavailable'; malformed param is ignored; known in-hub is silent", async () => {
  const ghost = loadWonderHub({ locationSearch: "?app=ghost", frameSrc: "/apps/drive/index.html" });
  await tick(10);
  assert.ok(
    findByText(ghost.body, "App unavailable").length >= 1,
    "unknown deep-link slug must toast 'App unavailable'"
  );

  const malformed = loadWonderHub({ locationSearch: "?app=Bad_Slug!" });
  await tick(10);
  assert.equal(findByText(malformed.body, "App unavailable").length, 0, "malformed ?app must be ignored entirely");

  const good = loadWonderHub({ locationSearch: "?app=stickshot-orig", frameSrc: "/apps/stickshot-orig/index.html" });
  await tick(10);
  assert.equal(findByText(good.body, "App unavailable").length, 0, "in-hub deep link must not toast");
  assert.deepEqual(good.assigned, [], "in-hub deep link must not navigate away");
});

test("activatePod: unknown slug resolves 'unavailable', an already-open pod resolves 'in-hub'", async () => {
  const { WonderHub } = loadWonderHub({ frameSrc: "/apps/stickshot-orig/index.html" });
  await tick();
  assert.equal(await WonderHub.activatePod("ghost"), "unavailable");
  assert.equal(await WonderHub.activatePod("Bad Slug"), "unavailable", "malformed slug must be unavailable");
  assert.equal(await WonderHub.activatePod("stickshot-orig"), "in-hub");
});

test("activatePod: a superseded launch resolves 'cancelled'", async () => {
  const { WonderHub, flushTimers } = loadWonderHub({ frameSrc: null });
  await tick();
  const first = WonderHub.activatePod("stickshot-orig");
  await tick();
  const second = WonderHub.activatePod("world");
  await tick();
  flushTimers((t) => t.ms === 100);
  assert.equal(await first, "cancelled", "first launch must resolve cancelled once superseded");
  // `second` stays pending on virtual timers by design; do not await it.
  void second;
});

test("palette renders recents first, then favorites, then the rest of the registry (deduped)", async () => {
  const { WonderHub, paletteParts } = loadWonderHub({
    storageSeed: {
      "wonder:recents": JSON.stringify(["world", "stickshot-orig"]),
      "wonder:favs": JSON.stringify(["winkit"]),
    },
  });
  await tick();
  WonderHub.openPalette();
  const { palette, list } = paletteParts();
  assert.equal(palette.style.display, "flex", "openPalette must show the palette");
  const html = list.innerHTML;
  const order = ["world", "stickshot-orig", "winkit", "gamewithfam"];
  for (let i = 1; i < order.length; i++) {
    assert.ok(
      starIdx(html, order[i - 1]) !== -1 && starIdx(html, order[i - 1]) < starIdx(html, order[i]),
      `expected ${order[i - 1]} before ${order[i]} in palette order.\nhtml: ${html.slice(0, 400)}`
    );
  }
  for (const slug of ["stickshot-orig", "gamewithfam", "dweebs-orig", "world", "winkit", "undercrypt"]) {
    assert.equal(html.split(`data-star="${slug}"`).length - 1, 1, `${slug} must appear exactly once in the palette`);
  }
  assert.match(html, /recent/, "recent rows must be labeled");
  assert.match(html, /favorite/, "favorite rows must be labeled");
});

test("palette search: multi-word queries must match every word (name/slug/cat/tagline)", async () => {
  const { WonderHub, paletteParts } = loadWonderHub();
  await tick();
  WonderHub.openPalette();
  const { input, list } = paletteParts();

  input.value = "live pvp";
  input.dispatch("input", {});
  assert.ok(starIdx(list.innerHTML, "stickshot-orig") !== -1, "'live pvp' must match Stickshot's tagline");
  assert.equal(starIdx(list.innerHTML, "world"), -1, "'live pvp' must not match World");

  input.value = "dweeb survival";
  input.dispatch("input", {});
  assert.ok(starIdx(list.innerHTML, "world") !== -1, "'dweeb survival' must match World");
  assert.equal(starIdx(list.innerHTML, "stickshot-orig"), -1);

  input.value = "zzz-no-match";
  input.dispatch("input", {});
  assert.match(list.innerHTML, /No matches for .zzz-no-match./, "no-match query must show the empty state");
});

test("palette category + favorites filters restrict the rendered rows", async () => {
  const { WonderHub, paletteParts } = loadWonderHub({
    storageSeed: { "wonder:favs": JSON.stringify(["winkit"]) },
  });
  await tick();
  WonderHub.openPalette();
  const { filters, list } = paletteParts();
  const clickFilter = (key) => {
    const btn = filters.children.find((b) => b.dataset.filter === key);
    assert.ok(btn, `filter button ${key} must exist (buttons: ${filters.children.map((b) => b.dataset.filter).join(",")})`);
    filters.dispatch("click", { target: btn });
  };

  clickFilter("ai");
  assert.ok(starIdx(list.innerHTML, "winkit") !== -1, "ai filter must show Winkit");
  assert.equal(starIdx(list.innerHTML, "world"), -1, "ai filter must hide World");

  clickFilter("favorites");
  assert.ok(starIdx(list.innerHTML, "winkit") !== -1, "favorites filter must show the favorite");
  assert.equal(starIdx(list.innerHTML, "world"), -1, "favorites filter must hide non-favorites");

  clickFilter("all");
  assert.ok(starIdx(list.innerHTML, "stickshot-orig") !== -1, "all filter must restore the full registry");
});

test("Ctrl/Cmd+K opens the palette and Escape closes it", async () => {
  const { WonderHub, document, paletteParts } = loadWonderHub();
  await tick();
  document.dispatch("keydown", { ctrlKey: true, key: "k", preventDefault() {} });
  let parts = paletteParts();
  assert.ok(parts.palette, "Ctrl+K must build the palette");
  assert.equal(parts.palette.style.display, "flex", "Ctrl+K must open the palette");

  parts.palette.dispatch("keydown", { key: "Escape", target: parts.input });
  assert.equal(parts.palette.style.display, "none", "Escape must close the palette");
  void WonderHub;
});

test("palette with a signed-in user merges server search results (users, achievements, new apps) after 200ms", async () => {
  const searchCalls = [];
  const wid = stubWonderID({
    user: { id: "u-1", handle: "mia", name: "Mia", avatar: { emoji: "🌙", color: "#123456" } },
    isLoggedIn: () => true,
    search: async (q) => {
      searchCalls.push(q);
      return {
        users: [{ handle: "noah", name: "Noah", avatar: { emoji: "🙂" } }],
        achievements: [{ id: "summit", title: "Mountain Hero", appId: "drive" }],
        apps: [
          { slug: "stickshot-orig", name: "Stickshot", tagline: "server-duplicate-tagline" },
          { slug: "pulse-feed", name: "Pulse Feed", tagline: "not local" },
        ],
      };
    },
  });
  const { WonderHub, paletteParts, flushTimers } = loadWonderHub({ wonderID: wid });
  await tick(10);
  WonderHub.openPalette();
  const { input, list } = paletteParts();

  input.value = "pvp";
  input.dispatch("input", {});
  assert.deepEqual(searchCalls, [], "server search must be debounced (200ms), not immediate");

  flushTimers((t) => t.ms === 200);
  await tick(10);
  assert.deepEqual(searchCalls, ["pvp"]);
  assert.ok(list.insertedHtml.includes("Noah") && list.insertedHtml.includes("@noah"), "server user rows must be appended");
  assert.ok(list.insertedHtml.includes("Mountain Hero"), "server achievement rows must be appended");
  assert.ok(list.insertedHtml.includes("Pulse Feed"), "server-only app rows must be appended");
  assert.ok(
    !list.insertedHtml.includes("server-duplicate-tagline"),
    "an app already shown from the local registry must not be appended again"
  );
});

test("profile pill renders the signed-in user (escaped) and reacts to auth changes", async () => {
  let authCb = null;
  const user = { id: "u-1", handle: "mia", name: "Mia <X>", avatar: { emoji: "🌙", color: "#123456" } };
  const wid = stubWonderID({
    user,
    isLoggedIn: () => true,
    onAuth: (cb) => {
      authCb = cb;
    },
    settings: async () => ({}),
    activity: async () => [],
  });
  const { body } = loadWonderHub({ wonderID: wid });
  await tick(10);
  const pill = body.children.find((c) => c.id === "wonderhub-pill");
  assert.ok(pill, "boot must mount #wonderhub-pill");
  assert.ok(pill.innerHTML.includes("Mia &lt;X&gt;"), "pill must HTML-escape the user name");
  assert.ok(!pill.innerHTML.includes("Mia <X>"), "raw HTML from the user name must not reach the pill");
  assert.match(pill.innerHTML, /Sign out/);
  assert.ok(typeof authCb === "function", "hub must subscribe via WonderID.onAuth");

  authCb(null);
  assert.match(pill.innerHTML, /Sign in/, "sign-out auth event must re-render the signed-out pill");
});

test("with readyState 'loading', boot is deferred until DOMContentLoaded", async () => {
  const { WonderHub, document, body } = loadWonderHub({ readyState: "loading" });
  await tick();
  assert.ok(WonderHub, "WonderHub is exposed immediately even before boot");
  assert.equal(WonderHub.registry(), null, "registry must not load before boot");
  assert.equal(body.children.length, 0, "pill must not mount before DOMContentLoaded");

  document.dispatch("DOMContentLoaded", {});
  await tick(10);
  assert.ok(body.children.some((c) => c.id === "wonderhub-pill"), "DOMContentLoaded must run boot (pill mounted)");
  assert.ok(Array.isArray(WonderHub.registry()) && WonderHub.registry().length > 0, "boot must load the registry");
});

test("WonderHub exposes exactly the documented public API", async () => {
  const { WonderHub } = loadWonderHub();
  await tick();
  assert.deepEqual(Object.keys(WonderHub).sort(), [
    "activatePod",
    "favorites",
    "openPalette",
    "recents",
    "registry",
    "toggleFavorite",
  ]);
  for (const key of Object.keys(WonderHub)) {
    assert.equal(typeof WonderHub[key], "function", `WonderHub.${key} must be a function`);
  }
  // FakeElement sanity: elements created by the hub carry the expected shape.
  const el = new FakeElement("div");
  el.innerHTML = "<b>x</b>";
  assert.equal(el.innerHTML, "<b>x</b>");
});
