/* Premium custom UI slice 21 (James 2026-12-22 priorities): editing-
   chrome finish. CSS-only, zero inline bytes. Measured before
   (probe on 88c61a4b): caret-color covers #studio/.wrap only, so
   #provider-picker API-key/search fields keep the UA caret beside
   designed placeholders; ::spelling-error/::grammar-error rules 0
   (UA red/green squiggles in the prompt/chat/contract textareas);
   ::-webkit-resizer 0 (the 2 resize:vertical fields show a UA
   grip); ::-webkit-scrollbar-corner 0 (both-axis scrollers show a
   square UA corner beside the slice-20 designed bars). This layer
   finishes those in studio.css.
   Run: node --test tests/premium-ui21.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { css, layerAfter, sw } from "./premium-ui-helpers.mjs";

const layer = layerAfter("Premium custom UI slice 21");

test("slice-21 CSS layer: cascade-last, warm-only, no assets", () => {
  assert.ok(layer.length > 500, "slice-21 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 21") > css.indexOf("Premium custom UI slice 20"),
    "slice 21 layers after slice 20");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-21 layer`);
  }
  assert.ok(sw.includes("premium-ui21"), "sw cache bumped for slice 21");
});

test("editing chrome: picker caret joins studio, squiggles go warm", () => {
  assert.match(layer, /:where\(#provider-picker\) :where\(input,textarea\)\{caret-color:var\(--wk-amber,#ffc43d\)\}/,
    "picker fields get the amber caret studio/wrap already have");
  assert.match(layer, /::spelling-error\{text-decoration:underline wavy color-mix\(in srgb,#e08a7a 72%,transparent\)/,
    "spelling squiggle warm clay, still a wavy underline");
  assert.match(layer, /::grammar-error\{text-decoration:underline wavy color-mix\(in srgb,currentColor 48%,transparent\)/,
    "grammar squiggle muted currentColor, never UA green");
  assert.ok(!/::spelling-error\{[^}]*text-decoration:none/.test(layer),
    "spelling feedback is tinted, never removed");
});

test("resize + corner: grip and corner join the designed bars", () => {
  assert.match(layer, /::-webkit-resizer\{background:linear-gradient\(135deg,transparent 58%,color-mix\(in srgb,currentColor 34%,transparent\) 58%,color-mix\(in srgb,currentColor 34%,transparent\) 68%,transparent 68%,transparent 78%,color-mix\(in srgb,currentColor 34%,transparent\) 78%\)\}/,
    "resizer grip is two warm diagonal strokes, no UA triangle");
  assert.match(layer, /::-webkit-scrollbar-corner\{background:transparent\}/,
    "both-axis corner stays invisible beside designed bars");
  assert.match(layer, /@media\(forced-colors:active\)\{[\s\S]*::spelling-error\{text-decoration-color:MarkText\}[\s\S]*::-webkit-resizer\{background:none\}/,
    "forced-colors: system squiggle, UA grip restored");
});
