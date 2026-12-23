/* Premium custom UI slice 25 (James 2026-12-22 priorities): embedded-
   output finish. CSS-only, zero inline bytes. Measured before (probe
   on 12dc32af): the sandboxed agent-output <iframe> studio.js renders
   into #result-view (HTML output path) has 0 rules in studio.css —
   it falls through to the UA default 300x150 box with a 2px inset
   border and white ground, a postage stamp inside the result card
   while the <pre> fallback beside it is fully designed. This layer
   gives the frame the card language: full width, viewport-aware
   height, warm hairline + radius, warm-paper ground (no white flash
   before srcdoc paints), amber focus ring for keyboard entry.
   Run: node --test tests/premium-ui25.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { css, layerAfter, read, sw } from "./premium-ui-helpers.mjs";

const layer = layerAfter("Premium custom UI slice 25");
const studioJs = read("assets/studio.js");

test("slice-25 CSS layer: cascade-last, warm-only, no assets", () => {
  assert.ok(layer.length > 500, "slice-25 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 25") > css.indexOf("Premium custom UI slice 24"),
    "slice 25 layers after slice 24");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-25 layer`);
  }
  assert.ok(sw.includes("premium-ui25"), "sw cache bumped for slice 25");
  assert.ok(studioJs.includes('<iframe title="Sandboxed output"'),
    "the sandboxed-output iframe is really rendered by studio.js");
  assert.ok(studioJs.includes('"result-view"'), "rendered into #result-view");
});

test("sandboxed output frame fills the result card, not UA 300x150", () => {
  assert.match(layer, /#studio #result-view iframe\{display:block;width:100%;height:min\(70vh,640px\);min-height:320px;box-sizing:border-box;border:1px solid var\(--wk-hairline-strong,#f5f1e82e\);border-radius:var\(--wk-r-sm,12px\);background:#f5f1e8;color-scheme:light;/,
    "full-width frame, viewport-aware height, warm hairline/radius/paper ground");
  assert.ok(!/border:(2px|inset)/.test(layer), "UA inset border retired");
});

test("keyboard entry + small-screen + forced-colors parity", () => {
  assert.match(layer, /#studio #result-view iframe:focus-visible\{outline:2px solid var\(--wk-amber,#ffc43d\);outline-offset:2px\}/,
    "amber focus ring when tabbing into the sandbox");
  assert.match(layer, /@media\(max-width:640px\)\{[^}]*#studio #result-view iframe\{height:60vh;min-height:260px\}/,
    "mobile keeps a usable frame height");
  assert.match(layer, /@media\(forced-colors:active\)\{[\s\S]*#studio #result-view iframe\{border-color:ButtonText\}/,
    "frame edge survives forced-colors");
});
