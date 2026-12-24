/* Premium custom UI slice 2 (James 2026-12-22): legacy violet/purple
   palette deleted from the studio surfaces (not just overridden),
   glyph icons replaced by a hand-built inline SVG icon set.
   Warm near-black, amber #ffc43d wink/CTA only, no third-party UI
   libs/CDN, no emoji icons.
   Run: node --test tests/premium-ui2.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const css = read("assets/studio.css");
const studio = read("assets/studio.js");
const picker = read("assets/provider-picker.js");
const index = read("landing/index.html");
const sw = read("sw.js");
const touched = { "assets/studio.css": css, "assets/studio.js": studio, "assets/provider-picker.js": picker, "index.html": index };

// Legacy violet/purple palette: saturated accents plus purple-tinted
// neutrals that shipped under the slice-1 cascade overrides.
const LEGACY_VIOLET = /#(?:7c3aed|8b5cf6|a855f7|6d28d9|9333ea|c084fc|a78bfa|c4b5fd|ddd6fe|ede9fe|e9d5ff|f3e8ff|5b21b6|4c1d95|7e22ce|581c87|6d3df0|aaa4c4|b9b4d0|d8d3f2|c9c3e4|cdc7e6|8b86a8|17102e|3b3557|07080d|10101a|12121e|080810|f4f2ff)/i;

test("no legacy violet/purple hex or keyword in touched UI files", () => {
  for (const [name, src] of Object.entries(touched)) {
    assert.ok(!LEGACY_VIOLET.test(src), `${name}: legacy violet hex remains: ${src.match(LEGACY_VIOLET)?.[0]}`);
    assert.ok(!/\b(?:violet|purple)\b/i.test(src), `${name}: violet/purple keyword remains`);
  }
});

test("amber token present, warm-black tokens carry the surfaces", () => {
  assert.ok(css.includes("--wk-amber:#ffc43d"), "amber token in studio.css");
  assert.ok(index.includes("--amber:#ffc43d"), "amber token in index.html");
  assert.ok(css.includes("--wk-bg:#0a0a09"), "warm-black bg token");
  assert.ok(!/--wk-accent(?:-strong)?:#(?:7c3aed|a78bfa)/i.test(css), "accent tokens not violet");
});

test("hand-built SVG icon set replaces glyph icons in studio + picker", () => {
  for (const name of ["check", "close", "download", "back", "external"])
    assert.ok(studio.includes(`"${name}"`) || studio.includes(`${name}:`), `icon ${name} defined`);
  assert.match(studio, /class=\\?"wk-icon/, "wk-icon svg helper used");
  assert.match(studio, /aria-hidden="true"/, "icons aria-hidden (labels carry meaning)");
  assert.match(css, /\.wk-icon\{[^}]*stroke:currentColor|\.wk-icon\{/, "wk-icon styled in css");
  for (const [name, src] of [["assets/studio.js", studio], ["assets/provider-picker.js", picker]]) {
    for (const glyph of ["✓", "↗", "←", "↓", "✕"])
      assert.ok(!src.includes(glyph), `${name}: glyph icon ${glyph} remains`);
    assert.ok(!/>×</.test(src) && !/ ×<\/button>/.test(src), `${name}: × glyph button remains`);
  }
});

test("no emoji icons and no third-party UI lib / CDN in touched files", () => {
  for (const [name, src] of Object.entries(touched)) {
    assert.ok(!/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(src), `${name}: emoji/pictograph remains`);
    assert.ok(!/(?:cdn\.|unpkg|jsdelivr|fonts\.googleapis|tailwind|bootstrap)/i.test(src), `${name}: CDN/UI-lib reference`);
  }
  // Canonical/og links are metadata, not loaded assets; ban loaded ones.
  assert.ok(!/<script[^>]+src="https?:\/\//i.test(index), "index: no external script");
  assert.ok(!/<link[^>]+rel="stylesheet"[^>]+href="https?:\/\//i.test(index), "index: no external stylesheet");
});

test("sw cache bumped for premium-ui2", () => {
  assert.ok(sw.includes("premium-ui2"), "sw VERSION carries premium-ui2");
});
