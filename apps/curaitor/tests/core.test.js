import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PRESETS,
  normalizeItem,
  stableItemId,
  fuzzyScore,
  fuzzyMatch,
  rankSearch,
  filterByPreset,
  filterItems,
  itemMatchesPreset,
  moveFocusIndex,
  createSavedStore,
  buildExportJSON,
  buildMarkdown,
  parseImportJSON,
  encodeShareState,
  decodeShareState,
  encodeShareHash,
  parseShareHash,
  stripAppPrefix,
  rewriteAssetPath,
} from "../plus/core.js";

// Fixtures mirror the real cards shipped in the prebuilt bundle.
const ITEMS = [
  { id: "game-hades", title: "Hades III Early Access Drops Next Week", domain: "Gaming", source: "IGN", text: "Supergiant's open-world roguelike with 87 weapons." },
  { id: "food-ramen", title: "Tsuta Ramen Just Opened a Location Near You", domain: "Food", source: "Eater", text: "Michelin-starred ramen with black truffle oil." },
  { id: "tweet-karpathy", title: "Andrej Karpathy on AI progress", domain: "AI", source: "X (Twitter)", text: "The next AI breakthrough: persistent memory and real-time tool use." },
  { id: "website-tool", title: "tldraw Just Shipped a Multiplayer AI Whiteboard", domain: "Tools", source: "Product Hunt", text: "Open-source diagramming with real-time multiplayer." },
  { id: "event-globes", title: "Golden Globes 2026 — Full Winners List", domain: "Entertainment", source: "Variety", text: "The Brutalist swept with 4 wins including Best Picture." },
  { id: "movie-releases", title: "April's Must-Watch: 5 Films You'll Actually Care About", domain: "Film", source: "Letterboxd", text: "Sinners and two under-the-radar A24 drops." },
  { id: "fashion-quiet", title: "'Quiet Luxury' Is Dead — Here's What Replaced It", domain: "Style", source: "Highsnobiety", text: "Sport lux: technical fabrics cut like tailoring." },
  { id: "ig-selena", title: "Selena Gomez — Rare Beauty BTS", domain: "Pop Culture", source: "Instagram", text: "Behind-the-scenes of the Rare Beauty summer shoot." },
];

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    _map: map,
  };
}

// ---------------------------------------------------------------------------
// Fuzzy matching
// ---------------------------------------------------------------------------

test("fuzzyScore: empty query matches everything with score 0", () => {
  assert.equal(fuzzyScore("", "anything"), 0);
  assert.equal(fuzzyScore("   ", "anything"), 0);
});

test("fuzzyScore: exact substring matches, earlier and word-boundary hits score higher", () => {
  assert.ok(fuzzyScore("hades", "Hades III Early Access") > 0);
  assert.ok(fuzzyScore("hades", "the incredible hades") < fuzzyScore("hades", "hades iii"));
  assert.ok(fuzzyScore("ramen", "ramen shop") > fuzzyScore("ramen", "tramens"));
});

test("fuzzyScore: subsequence-only hits still match (hdiii -> Hades III)", () => {
  assert.ok(fuzzyScore("hdiii", "Hades III Early Access Drops") > 0);
  assert.equal(fuzzyMatch("hdiii", "Hades III"), true);
});

test("fuzzyScore: distant subsequence letters across a long text do not match", () => {
  const sprawled = `h${"x".repeat(30)}a${"x".repeat(30)}d${"x".repeat(30)}e${"x".repeat(30)}s`;
  assert.equal(fuzzyScore("hades", sprawled), -1);
  assert.equal(fuzzyMatch("hades", sprawled), false);
  // ...but the same letters packed together still fuzzy-match.
  assert.ok(fuzzyScore("hades", "handmade shoes") > 0);
});

test("fuzzyScore: every token must match; non-matches return -1", () => {
  assert.ok(fuzzyScore("hades roguelike", "Hades III — open-world roguelike") > 0);
  assert.equal(fuzzyScore("hades zzz", "Hades III Early Access"), -1);
  assert.equal(fuzzyScore("quantum", "Hades III Early Access"), -1);
  assert.equal(fuzzyScore("hades", ""), -1);
});

test("fuzzyScore: case and whitespace are normalized", () => {
  assert.ok(fuzzyScore("  HADES   iii ", "hades III early access") > 0);
});

test("rankSearch returns matches best-first and excludes non-matches", () => {
  const ranked = rankSearch(ITEMS, "ai");
  assert.ok(ranked.length >= 2);
  assert.equal(ranked[0].score >= ranked[ranked.length - 1].score, true);
  for (let i = 1; i < ranked.length; i++) {
    assert.ok(ranked[i - 1].score >= ranked[i].score);
  }
  assert.equal(rankSearch(ITEMS, "zzzznope").length, 0);
  assert.equal(rankSearch(ITEMS, "").length, ITEMS.length);
});

// ---------------------------------------------------------------------------
// Presets
// ---------------------------------------------------------------------------

test("PRESETS includes the required quick-filter presets", () => {
  const ids = PRESETS.map((p) => p.id);
  for (const id of ["all", "tech-ai", "games", "film-tv", "food", "style"]) {
    assert.ok(ids.includes(id), `missing preset ${id}`);
  }
  const labels = PRESETS.map((p) => p.label);
  for (const label of ["Tech & AI", "Games", "Film & TV", "Food", "Style"]) {
    assert.ok(labels.includes(label), `missing label ${label}`);
  }
});

test("preset filtering matches by domain and keywords", () => {
  const ids = (preset) => filterByPreset(ITEMS, preset).map((i) => i.id);
  assert.deepEqual(ids("all"), ITEMS.map((i) => i.id));
  assert.ok(ids("tech-ai").includes("tweet-karpathy"));
  assert.ok(ids("tech-ai").includes("website-tool"));
  assert.ok(!ids("tech-ai").includes("food-ramen"));
  assert.ok(ids("games").includes("game-hades"));
  assert.ok(!ids("games").includes("food-ramen"));
  assert.ok(ids("film-tv").includes("event-globes"));
  assert.ok(ids("film-tv").includes("movie-releases"));
  assert.deepEqual(ids("food"), ["food-ramen"]);
  assert.ok(ids("style").includes("fashion-quiet"));
  assert.ok(ids("style").includes("ig-selena"));
});

test("itemMatchesPreset accepts a preset object and defaults unknown ids to all", () => {
  assert.equal(itemMatchesPreset(ITEMS[0], PRESETS.find((p) => p.id === "games")), true);
  assert.equal(itemMatchesPreset(ITEMS[0], "no-such-preset"), true);
});

test("filterItems combines preset and query", () => {
  const out = filterItems(ITEMS, { query: "ramen", preset: "food" });
  assert.deepEqual(out.map((r) => r.item.id), ["food-ramen"]);
  assert.equal(filterItems(ITEMS, { query: "ramen", preset: "games" }).length, 0);
  assert.equal(filterItems(ITEMS, {}).length, ITEMS.length);
});

test("moveFocusIndex wraps around and handles empty lists", () => {
  assert.equal(moveFocusIndex(-1, 1, 5), 0);
  assert.equal(moveFocusIndex(-1, -1, 5), 4);
  assert.equal(moveFocusIndex(0, -1, 5), 4);
  assert.equal(moveFocusIndex(4, 1, 5), 0);
  assert.equal(moveFocusIndex(2, 1, 5), 3);
  assert.equal(moveFocusIndex(0, 1, 0), -1);
});

// ---------------------------------------------------------------------------
// Item normalization / ids
// ---------------------------------------------------------------------------

test("normalizeItem derives a stable id and caps field lengths", () => {
  const a = normalizeItem({ title: "Hello World!", source: "IGN", text: "Body text" });
  const b = normalizeItem({ title: "Hello World!", source: "IGN", text: "Body text" });
  assert.equal(a.id, b.id);
  assert.match(a.id, /^hello-world-/);
  const long = normalizeItem({ title: "x".repeat(500), text: "y".repeat(9000) });
  assert.ok(long.title.length <= 240);
  assert.ok(long.text.length <= 4000);
  assert.equal(stableItemId("Same", "S", "T"), stableItemId("Same", "S", "T"));
  assert.notEqual(stableItemId("One", "S", "T"), stableItemId("Two", "S", "T"));
});

// ---------------------------------------------------------------------------
// Saved-item store
// ---------------------------------------------------------------------------

test("saved store: add/has/toggle/remove with newest-first order", () => {
  const store = createSavedStore(memoryStorage());
  assert.equal(store.size(), 0);
  assert.equal(store.add(ITEMS[0]), true);
  assert.equal(store.add(ITEMS[0]), false, "duplicate add is a no-op");
  assert.equal(store.has("game-hades"), true);
  assert.equal(store.add(ITEMS[1]), true);
  assert.deepEqual(store.list().map((i) => i.id), ["food-ramen", "game-hades"]);
  assert.equal(store.toggle({ ...ITEMS[0] }), false, "toggle off");
  assert.equal(store.has("game-hades"), false);
  assert.equal(store.toggle(ITEMS[0]), true, "toggle back on");
  assert.equal(store.remove("game-hades"), true);
  assert.equal(store.remove("game-hades"), false);
  store.clear();
  assert.equal(store.size(), 0);
});

test("saved store persists to storage and reloads in a fresh instance", () => {
  const storage = memoryStorage();
  const first = createSavedStore(storage);
  first.add(ITEMS[2]);
  const second = createSavedStore(storage);
  assert.equal(second.has("tweet-karpathy"), true);
  assert.equal(second.list()[0].title, ITEMS[2].title);
  second.clear();
  assert.equal(storage.getItem("pulse-plus-saved-v1"), null);
  assert.equal(createSavedStore(storage).size(), 0);
});

test("saved store importItems dedupes and reports counts", () => {
  const store = createSavedStore(memoryStorage());
  store.add(ITEMS[0]);
  const res = store.importItems([ITEMS[0], ITEMS[1], ITEMS[1]]);
  assert.equal(res.added, 1);
  assert.equal(res.skipped, 2);
  assert.equal(store.size(), 2);
});

test("saved store keeps working in memory when storage throws", () => {
  const throwing = {
    getItem() { throw new Error("denied"); },
    setItem() { throw new Error("quota"); },
    removeItem() { throw new Error("denied"); },
  };
  const store = createSavedStore(throwing);
  assert.equal(store.add(ITEMS[0]), true);
  assert.equal(store.has("game-hades"), true);
  assert.equal(store.remove("game-hades"), true);
  assert.equal(store.size(), 0);
  store.clear();
});

test("saved store tolerates corrupt stored JSON", () => {
  const storage = memoryStorage({ "pulse-plus-saved-v1": "{not json" });
  const store = createSavedStore(storage);
  assert.equal(store.size(), 0);
  assert.equal(store.add(ITEMS[0]), true);
});

// ---------------------------------------------------------------------------
// Export / import
// ---------------------------------------------------------------------------

test("JSON export round-trips through parseImportJSON", () => {
  const json = buildExportJSON(ITEMS.slice(0, 2));
  const parsed = JSON.parse(json);
  assert.equal(parsed.app, "pulse");
  assert.equal(parsed.count, 2);
  const back = parseImportJSON(json);
  assert.deepEqual(back.map((i) => i.id), ["game-hades", "food-ramen"]);
});

test("Markdown export contains titles, meta, body and links", () => {
  const md = buildMarkdown([{ ...ITEMS[0], url: "https://example.com/hades" }]);
  assert.match(md, /^# Pulse — Saved items \(1\)/m);
  assert.match(md, new RegExp(`^## ${ITEMS[0].title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "m"));
  assert.match(md, /IGN · Gaming/);
  assert.match(md, /Supergiant/);
  assert.match(md, /\[Open link\]\(https:\/\/example\.com\/hades\)/);
  assert.match(buildMarkdown([]), /No saved items yet/);
});

test("parseImportJSON accepts arrays and {items} wrappers, rejects junk", () => {
  assert.equal(parseImportJSON(JSON.stringify([ITEMS[0]])).length, 1);
  assert.equal(parseImportJSON(JSON.stringify({ items: [ITEMS[0], ITEMS[1]] })).length, 2);
  assert.throws(() => parseImportJSON("{oops"), /not valid JSON/);
  assert.throws(() => parseImportJSON(JSON.stringify({ nope: 1 })), /items array/);
  assert.throws(() => parseImportJSON(""), /not valid JSON/);
});

// ---------------------------------------------------------------------------
// Share hash
// ---------------------------------------------------------------------------

test("share state round-trips through encode/decode (including unicode)", () => {
  const state = {
    preset: "games",
    items: [
      { ...ITEMS[0], text: "Café — “quoted” 🎮 and naïve résumé text" },
      ITEMS[1],
    ],
  };
  const payload = encodeShareState(state);
  assert.match(payload, /^[A-Za-z0-9_-]+$/);
  const decoded = decodeShareState(payload);
  assert.equal(decoded.preset, "games");
  assert.deepEqual(decoded.items.map((i) => i.id), ["game-hades", "food-ramen"]);
  assert.match(decoded.items[0].text, /Café/);
  assert.match(decoded.items[0].text, /🎮/);
});

test("parseShareHash accepts #pulse=…, bare payloads and full URLs; rejects junk", () => {
  const state = { preset: "food", items: [ITEMS[1]] };
  const hash = encodeShareHash(state);
  assert.ok(hash.startsWith("#pulse="));
  assert.equal(parseShareHash(hash).preset, "food");
  assert.equal(parseShareHash(hash.slice("#pulse=".length)).preset, "food");
  assert.equal(
    parseShareHash(`https://yaegerbomb42.github.io/apps/curaitor/${hash}`).items[0].id,
    "food-ramen"
  );
  assert.equal(parseShareHash(""), null);
  assert.equal(parseShareHash("#pulse=!!!not-base64!!!"), null);
  assert.equal(parseShareHash("#other=abc"), null);
  assert.equal(parseShareHash(null), null);
  assert.equal(decodeShareState("%%%"), null);
});

test("share decode sanitizes unknown presets and dedupes items", () => {
  const decoded = decodeShareState(encodeShareState({ preset: "bogus", items: [ITEMS[0], ITEMS[0]] }));
  assert.equal(decoded.preset, "all");
  assert.equal(decoded.items.length, 1);
});

// ---------------------------------------------------------------------------
// Routing / asset helpers
// ---------------------------------------------------------------------------

test("stripAppPrefix maps the mount prefix to the router path", () => {
  assert.deepEqual(stripAppPrefix("/apps/curaitor/"), {
    stripped: "/",
    mount: "/apps/curaitor/",
    hasPrefix: true,
    original: "/apps/curaitor/",
  });
  assert.equal(stripAppPrefix("/apps/curaitor").stripped, "/");
  assert.equal(stripAppPrefix("/apps/curaitor/some/deep").stripped, "/some/deep");
  assert.equal(stripAppPrefix("/").hasPrefix, false);
  assert.equal(stripAppPrefix("/").mount, "/");
  assert.equal(stripAppPrefix("/other/page.html").mount, "/other/");
});

test("rewriteAssetPath prefixes root-absolute bundle images with the mount", () => {
  assert.equal(
    rewriteAssetPath("/assets/movies-hero-DJcKT5-k.jpg", "/apps/curaitor/"),
    "/apps/curaitor/assets/movies-hero-DJcKT5-k.jpg"
  );
  assert.equal(rewriteAssetPath("/assets/x.jpg", "/"), "/assets/x.jpg");
  assert.equal(rewriteAssetPath("https://cdn.example.com/a.jpg", "/apps/curaitor/"), "https://cdn.example.com/a.jpg");
  assert.equal(rewriteAssetPath("./assets/x.jpg", "/apps/curaitor/"), "./assets/x.jpg");
});
