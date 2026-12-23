/* Premium custom UI slice 28 (James 2026-12-22 priorities):
   empty-state + import-summary finish. CSS-only, zero inline bytes.
   Measured before (probe on 6c2a12be): 16 status/hint paragraphs
   render empty-but-visible with phantom spacing and 0 :empty rules
   for them (.notice/#note/#badge already collapse; these did not):
   8 .hint + 3 .quiet + .clock (margin-bottom:22px) + 3 aria-live
   status ids (#waitlist-status/#setup-status/#computer-status),
   all carrying UA 1em paragraph margins on top. Worst is
   .output-meta: empty still draws its border-top hairline with
   margin-top:26px + padding-top:14px — a stray rule floating in
   the output view before any meta exists. Separately the .env
   import-done summary (.pp-env-summary, role=status, the counts
   proof "2 connected, 1 unprobed…") is the last orphan class in
   the picker: 0 rules while its pp-env-* siblings carry ~50.
   This layer collapses empty status boxes (margin only for the
   aria-live ids, so the live region stays in the tree; display
   none for the non-live output-meta hairline) and designs the
   import summary in the warm language with an amber tick.
   Run: node --test tests/premium-ui28.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { css, html, layerAfter, read, sw } from "./premium-ui-helpers.mjs";

const layer = layerAfter("Premium custom UI slice 28");
const pickerJs = read("assets/provider-picker.js");

test("slice-28 CSS layer: cascade-last, warm-only, no assets", () => {
  assert.ok(layer.length > 400, "slice-28 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 28") > css.indexOf("Premium custom UI slice 27"),
    "slice 28 layers after slice 27");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-28 layer`);
  }
  assert.ok(sw.includes("premium-ui28"), "sw cache bumped for slice 28");
  // The probed empty-but-visible boxes really ship empty in markup.
  for (const id of ["install-hint", "key-hint", "model-hint", "chat-hint",
    "preset-hint", "budget-note", "run-clock", "output-meta",
    "waitlist-status", "setup-status", "computer-status"]) {
    assert.match(html, new RegExp(`id="${id}"[^>]*>\\s*</p>`), `#${id} ships empty`);
  }
  assert.match(pickerJs, /class="pp-env-summary" role="status"/,
    "import-done summary really renders with the orphan class");
});

test("empty status/hint boxes collapse; output-meta hairline vanishes", () => {
  assert.match(layer, /\.wrap :is\(\.hint,\.quiet,\.clock\):empty\{margin:0\}/,
    "empty hints/quiet/clock take no phantom paragraph margins");
  assert.match(layer, /\.wrap :is\(#waitlist-status,#setup-status,#computer-status\):empty\{margin:0\}/,
    "empty aria-live status ids collapse by margin, staying in the tree");
  assert.ok(!/#waitlist-status:empty\{display:none\}/.test(layer),
    "live regions are never display:none while empty");
  assert.match(layer, /\.wrap \.output-meta:empty\{display:none\}/,
    "empty output-meta draws no stray hairline or 40px gap");
});

test("import-done summary designed + forced-colors parity", () => {
  assert.match(layer, /#provider-picker \.pp-env-summary\{margin:0 0 6px;padding-left:10px;border-left:2px solid color-mix\(in srgb,#ffc43d 55%,transparent\);font-size:14px;line-height:1\.5;color:var\(--wk-ink,#f5f1e8\);font-variant-numeric:tabular-nums;overflow-wrap:anywhere\}/,
    "tabular counts proof with the amber tick, warm ink");
  assert.match(layer, /@media\(forced-colors:active\)\{[\s\S]*#provider-picker \.pp-env-summary\{color:CanvasText;border-left-color:Highlight\}/,
    "summary survives forced-colors");
});
