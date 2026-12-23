/* Premium custom UI slice 30 (James 2026-12-22 priorities):
   touch-chrome finish. CSS-only, zero inline bytes.
   Measured before (probe on 0e6b921f): the viewport meta sets no
   maximum-scale (correctly — pinch zoom stays available), so iOS
   Safari auto-zooms on focus of any text-entry field under 16px.
   8 shipped fields sit under that line: the 5 contract textareas
   (inline font-size:14px) and 3 selects (.sched-row 14px,
   .waitlist-row 15px, .computer-controls 14px) — every other
   field is already 16px+. Tap-highlight was designed only for
   button/a/summary, leaving input x18, select x5, textarea x8,
   label x23 and [tabindex] x12 flashing the UA grey box, and
   -webkit-touch-callout had 0 rules, so long-press on 89 buttons,
   9 summaries and 23 labels raised the UA callout over the stage.
   This layer floors coarse-pointer field type at 16px (targeted
   rules for the 8 measured fields, a zero-specificity max() guard
   for unstyled ones; designed 17-19px composers untouched),
   completes tap-highlight, and silences the callout on app
   chrome — prose links keep their long-press preview.
   Run: node --test tests/premium-ui30.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { css, html, layerAfter, sw } from "./premium-ui-helpers.mjs";

const layer = layerAfter("Premium custom UI slice 30");

test("slice-30 CSS layer: cascade-last, warm-only, no assets", () => {
  assert.ok(layer.length > 300, "slice-30 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 30") > css.indexOf("Premium custom UI slice 29"),
    "slice 30 layers after slice 29");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-30 layer`);
  }
  assert.ok(sw.includes("premium-ui30"), "sw cache bumped for slice 30");
  // The probed gap really ships: no zoom lockout in the viewport,
  // 5 contract textareas at inline 14px, 3 sub-16px select rules.
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">/,
    "viewport keeps pinch zoom, so sub-16px fields auto-zoom on iOS focus");
  for (const id of ["contract-goal", "contract-deliverable", "contract-doneWhen",
    "contract-boundaries", "contract-approvals"]) {
    assert.match(html, new RegExp(`<textarea id="${id}"[^>]*font-size:14px`),
      `#${id} ships at 14px inline`);
  }
  assert.ok(css.includes(".sched-row select") || html.includes(".sched-row select{font:inherit;font-size:14px"),
    "schedule select ships at 14px");
  assert.ok(html.includes(".waitlist-row select{font:inherit;font-size:15px"),
    "waitlist select ships at 15px");
  assert.ok(html.includes(".computer-controls select{font:inherit;font-size:14px"),
    "computer-tier select ships at 14px");
  assert.ok(!css.slice(0, css.indexOf("Premium custom UI slice 30")).includes("touch-callout"),
    "no callout rule before slice 30 in studio.css");
});

test("coarse pointers: no field under the iOS focus-zoom line", () => {
  assert.match(layer, /@media\(pointer:coarse\)\{/,
    "zoom floor applies to coarse pointers only, desktop density untouched");
  assert.match(layer,
    /\.wrap :is\(\.sched-row select,\.waitlist-row select,\.computer-controls select\)\{font-size:16px\}/,
    "the 3 measured sub-16px selects floor at 16px");
  assert.match(layer, /#contract-panel textarea\{font-size:16px!important\}/,
    "contract textareas beat their inline 14px on coarse pointers");
  assert.match(layer,
    /:where\(#studio,\.wrap,#provider-picker\) :where\(input:not\(\[type="checkbox"\],\[type="radio"\],\[type="range"\],\[type="file"\],\[type="hidden"\]\),select,textarea\)\{font-size:max\(16px,1em\)\}/,
    "zero-specificity guard floors unstyled fields, designed sizes win");
});

test("tap chrome complete: no UA flash, no long-press callout", () => {
  assert.match(layer,
    /:where\(#studio,\.wrap,#provider-picker\) :where\(input,select,textarea,label,\[tabindex\]\)\{-webkit-tap-highlight-color:transparent\}/,
    "tap-highlight completed past button/a/summary");
  assert.match(layer,
    /:where\(#studio,\.wrap,#provider-picker\) :where\(button,summary,label\)\{-webkit-touch-callout:none\}/,
    "app chrome raises no UA callout on long-press");
  assert.ok(!/:where\(button,a,summary/.test(layer),
    "prose links keep their long-press preview");
});
