/* Premium custom UI slice 32 (James 2026-12-22 priorities):
   modal-scroll finish. CSS-only, zero inline bytes.
   Measured before (probe on ee88f4dd): three showModal dialogs
   ship — provider picker + diagnostics appended to body, #popup
   inside #studio — and slice 19 gave them entry motion plus
   overscroll-behavior:contain on the dialog itself. But
   :has(dialog appears 0 times: neither background scroller
   (html for the .wrap shell, #studio fixed overflow:auto)
   locks while a modal is open, so wheel or touch-drag over
   the backdrop scrolls the page/studio behind the modal and
   the reading position drifts. scrollbar-gutter is 0 on
   html/#studio (only .pane, wrap inner scrollers and pp-grid
   reserve it), so locking naively would shift centred layout
   as the bar vanishes. And only the picker dialog caps its
   height (max-height dvh + safe-area, overflow auto);
   #popup and #diagnostics-dialog have 0 max-height rules, so
   tall content on a short viewport clips top/bottom inside
   the top layer with no way to reach it. This layer locks
   both background scrollers while any dialog is open,
   reserves a stable both-edges gutter so the lock shifts
   nothing, and caps every dialog to the safe viewport with
   its own thin warm scrollbar. Print unlocks and uncaps.
   Run: node --test tests/premium-ui32.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { css, html, layerAfter, read, sw } from "./premium-ui-helpers.mjs";

const layer = layerAfter("Premium custom UI slice 32");
const before = css.slice(0, css.indexOf("Premium custom UI slice 32"));

test("slice-32 CSS layer: cascade-last, warm-only, no assets", () => {
  assert.ok(layer.length > 300, "slice-32 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 32") > css.indexOf("Premium custom UI slice 31"),
    "slice 32 layers after slice 31");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-32 layer`);
  }
  assert.ok(sw.includes("premium-ui32"), "sw cache bumped for slice 32");
  // The probed gap really ships: three modal dialogs, no lock,
  // no gutter on the two background scrollers, height cap only
  // on the picker.
  const picker = read("assets/provider-picker.js");
  const diagnostics = read("assets/diagnostics.js");
  const studio = read("assets/studio.js");
  assert.ok(picker.includes("dlg.showModal()"), "picker is modal");
  assert.ok(diagnostics.includes("dlg.showModal()"), "diagnostics is modal");
  assert.ok(studio.includes('$("popup").showModal()'), "studio popup is modal");
  assert.ok(!before.includes(":has(dialog"), "no modal scroll-lock before slice 32");
  assert.ok(!/(^|[}\s])html\{[^}]*scrollbar-gutter/.test(before),
    "no html scrollbar-gutter before slice 32");
  assert.ok(!/#studio\{[^}]*scrollbar-gutter/.test(before),
    "no #studio scrollbar-gutter before slice 32");
  assert.ok(before.includes("#studio{position:fixed;inset:0;overflow:auto"),
    "studio is its own background scroller");
  assert.ok(!html.includes(":has(dialog"), "no lock hiding in inline CSS");
});

test("background scrollers lock while a dialog is open, gutter holds layout", () => {
  assert.match(layer,
    /html\{scrollbar-gutter:stable both-edges\}/,
    "html reserves a stable both-edges gutter: centred wrap never shifts");
  assert.match(layer,
    /#studio\{scrollbar-gutter:stable both-edges\}/,
    "studio reserves the same gutter");
  assert.match(layer,
    /html:has\(dialog\[open\]\)\{overflow:hidden\}/,
    "wrap page locks behind any open modal");
  assert.match(layer,
    /body:has\(dialog\[open\]\) #studio\{overflow:hidden\}/,
    "studio scroller locks too, wherever the dialog lives");
});

test("every dialog caps to the safe viewport and scrolls itself", () => {
  assert.match(layer,
    /:where\(dialog\)\{max-height:calc\(100dvh - 32px - env\(safe-area-inset-top,0px\) - env\(safe-area-inset-bottom,0px\)\);overflow-y:auto;scrollbar-width:thin\}/,
    "zero-specificity cap: picker keeps its own tighter dvh rule");
  assert.match(layer,
    /:where\(dialog\)::-webkit-scrollbar\{width:10px;height:10px\}/,
    "dialog scrollbar sized like studio's");
  assert.match(layer,
    /:where\(dialog\)::-webkit-scrollbar-thumb\{background:#3a352a;border-radius:999px\}/,
    "warm pill thumb, no UA bar inside the modal");
  assert.match(layer, /@media\(forced-colors:active\)\{/,
    "forced-colors block present");
  assert.match(layer,
    /:where\(dialog\)::-webkit-scrollbar-thumb\{background:ButtonText\}/,
    "forced-colors thumb follows the system");
});

test("print unlocks and uncaps: paper never clips behind a modal", () => {
  assert.match(layer, /@media print\{/, "print block present");
  assert.match(layer,
    /html:has\(dialog\[open\]\)\{overflow:visible\}/,
    "print releases the page lock");
  assert.match(layer,
    /body:has\(dialog\[open\]\) #studio\{overflow:visible\}/,
    "print releases the studio lock");
  assert.match(layer,
    /:where\(dialog\)\{max-height:none;overflow:visible\}/,
    "open dialog prints whole, never viewport-clipped");
});
