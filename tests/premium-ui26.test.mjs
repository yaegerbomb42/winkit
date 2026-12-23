/* Premium custom UI slice 26 (James 2026-12-22 priorities): example-
   gallery finish. CSS-only, zero inline bytes. Measured before (probe
   on 95f84e41): the landing "Example tasks" <ol class="example-
   gallery"> (20 copy-task cards) has 0 rules in studio.css and 0 in
   index.html inline styles — it renders as a UA numbered list with
   default markers/padding while every surface around it is designed.
   This layer gives it the card language: counter-numbered grid,
   warm hairlines, code inset, amber hover wink only.
   Run: node --test tests/premium-ui26.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { css, html, layerAfter, sw } from "./premium-ui-helpers.mjs";

const layer = layerAfter("Premium custom UI slice 26");

test("slice-26 CSS layer: cascade-last, warm-only, no assets", () => {
  assert.ok(layer.length > 500, "slice-26 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 26") > css.indexOf("Premium custom UI slice 25"),
    "slice 26 layers after slice 25");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-26 layer`);
  }
  assert.ok(sw.includes("premium-ui26"), "sw cache bumped for slice 26");
  assert.ok(html.includes('<ol class="example-gallery">'),
    "the example gallery is really rendered by index.html");
  assert.equal((html.match(/class="ghost copy-task"/g) || []).length, 20,
    "20 copy-task cards in the gallery");
});

test("gallery is a counter-numbered card grid, not a UA numbered list", () => {
  assert.match(layer, /#examples \.example-gallery\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\);gap:14px;list-style:none;margin:18px 0 0;padding:0;counter-reset:wk-example\}/,
    "two-column grid, UA markers retired, hand-built counter");
  assert.match(layer, /#examples \.example-gallery>li\{[^}]*counter-increment:wk-example;[^}]*border:1px solid var\(--line,#2a2825\);border-radius:var\(--wk-r-sm,12px\)/,
    "cards carry warm hairline + radius and increment the counter");
  assert.match(layer, /#examples \.example-gallery>li::before\{content:counter\(wk-example,decimal-leading-zero\);[^}]*font-variant-numeric:tabular-nums;[^}]*color:var\(--muted,#a8a29a\)/,
    "quiet tabular counter numeral, not a UA marker");
  assert.match(layer, /#examples \.example-gallery code\{[^}]*background:#f5f1e80a;[^}]*border-radius:8px/,
    "task prompt sits in a warm code inset");
});

test("hover wink + mobile + reduced-motion + forced-colors parity", () => {
  assert.match(layer, /#examples \.example-gallery>li:hover\{border-color:color-mix\(in srgb,#ffc43d 45%,transparent\)\}/,
    "amber hairline wink on hover only");
  assert.match(layer, /@media\(max-width:640px\)\{[^}]*#examples \.example-gallery\{grid-template-columns:minmax\(0,1fr\)\}/,
    "single column on mobile");
  assert.match(layer, /@media\(prefers-reduced-motion:reduce\)\{[\s\S]*#examples \.example-gallery>li\{transition:none\}/,
    "reduced-motion instant");
  assert.match(layer, /@media\(forced-colors:active\)\{[\s\S]*#examples \.example-gallery>li\{border-color:ButtonText\}/,
    "card edge survives forced-colors");
});
