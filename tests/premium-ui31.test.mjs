/* Premium custom UI slice 31 (James 2026-12-22 priorities):
   press-state finish. CSS-only, zero inline bytes.
   Measured before (probe on faa5213c): press feedback was
   designed only inside #studio (#studio button:active
   scale(.975), .sugg/.pp-card translateY(1px)). The visible
   .wrap shell ships 67 static buttons and 9 summaries with
   hover designed (.primary/.ghost/.preset/.chip/.tpl-chip/
   .linkish/.choice-tab/#start inline) but :active appears
   0 times in index.html and no transition sits on .wrap
   buttons, so hover snapped and press felt dead; the
   #provider-picker buttons eased background/border yet had
   no :active either, and .wrap .dash-tab's transition list
   omitted transform. This layer gives .wrap + picker the
   studio press (buttons scale(.975), wide summaries
   translateY(1px)), a zero-specificity easing guard so
   designed transitions still win, completes dash-tab's
   list, and silences press under reduced motion. Disabled
   and aria-disabled buttons never press.
   Run: node --test tests/premium-ui31.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { css, html, layerAfter, sw } from "./premium-ui-helpers.mjs";

const layer = layerAfter("Premium custom UI slice 31");
const before = css.slice(0, css.indexOf("Premium custom UI slice 31"));

test("slice-31 CSS layer: cascade-last, warm-only, no assets", () => {
  assert.ok(layer.length > 300, "slice-31 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 31") > css.indexOf("Premium custom UI slice 30"),
    "slice 31 layers after slice 30");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-31 layer`);
  }
  assert.ok(sw.includes("premium-ui31"), "sw cache bumped for slice 31");
  // The probed gap really ships: studio press exists, wrap/picker
  // press does not, and the wrap shell is button-dense.
  assert.ok(before.includes("#studio button:active{transform:scale(.975)}"),
    "studio press was already designed");
  assert.ok(!/(\.wrap|#provider-picker)[^{}]*\b(button|summary)[^{}]*:active/.test(before.replace(/forced-colors:active/g, "")),
    "no wrap/picker button/summary press before slice 31 (range-thumb + prose-link press existed)");
  assert.ok(!html.includes(":active"), "no press rule in index.html inline CSS");
  assert.ok((html.match(/<button/g) || []).length >= 60,
    "wrap shell ships 60+ static buttons");
  assert.ok((html.match(/<summary/g) || []).length >= 9,
    "wrap shell ships 9 summaries");
});

test("wrap + picker press like studio, disabled never presses", () => {
  assert.match(layer,
    /:where\(\.wrap,#provider-picker\) :where\(button:not\(:disabled,\[aria-disabled="true"\]\)\):active\{transform:scale\(\.975\)\}/,
    "buttons take the studio scale(.975) press, disabled excluded");
  assert.match(layer,
    /:where\(\.wrap,#provider-picker\) :where\(summary\):active\{transform:translateY\(1px\)\}/,
    "wide summaries take the sugg/pp-card 1px press");
  assert.match(layer,
    /:where\(\.wrap,#provider-picker\) :where\(button,summary\)\{transition:transform var\(--wk-dur,180ms\) var\(--wk-ease,cubic-bezier\(\.2,0,0,1\)\),background-color var\(--wk-dur,180ms\) var\(--wk-ease,cubic-bezier\(\.2,0,0,1\)\),border-color var\(--wk-dur,180ms\) var\(--wk-ease,cubic-bezier\(\.2,0,0,1\)\),color var\(--wk-dur,180ms\) var\(--wk-ease,cubic-bezier\(\.2,0,0,1\)\)\}/,
    "zero-specificity easing guard: hover eases, designed transitions win");
  assert.match(layer,
    /\.wrap \.dash-tab\{transition:border-color var\(--wk-dur,180ms\) var\(--wk-ease,cubic-bezier\(\.2,0,0,1\)\),background-color var\(--wk-dur,180ms\) var\(--wk-ease,cubic-bezier\(\.2,0,0,1\)\),color var\(--wk-dur,180ms\) var\(--wk-ease,cubic-bezier\(\.2,0,0,1\)\),transform var\(--wk-dur,180ms\) var\(--wk-ease,cubic-bezier\(\.2,0,0,1\)\)\}/,
    "dash-tab transition list completed with transform");
});

test("reduced motion: press and easing silenced", () => {
  assert.match(layer, /@media\(prefers-reduced-motion:reduce\)\{/,
    "reduced-motion block present");
  assert.match(layer,
    /:where\(\.wrap,#provider-picker\) :where\(button,summary\)\{transition:none\}/,
    "no easing under reduced motion");
  assert.match(layer,
    /:where\(\.wrap,#provider-picker\) :where\(button,summary\):active\{transform:none\}/,
    "no press transform under reduced motion");
});
