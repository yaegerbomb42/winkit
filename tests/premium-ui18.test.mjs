/* Premium custom UI slice 18 (James 2026-12-22 priorities): disclosure
   motion + composer finish. CSS-only, zero inline bytes. Measured
   before (probe on 9813dae2): details/summary chevron animates 180ms
   (studio.css:565) but ::details-content / interpolate-size 0 — the
   panel itself snaps open/closed under a moving chevron, 13 details
   in index+studio.js. #task auto-grows via JS autoGrow() but
   #chat-input (rows=2, .composer resize:none) and the contract
   textareas have no grow path at all — long messages scroll inside a
   two-line box; field-sizing 0. Number input #cc-cap spin buttons
   are UA chrome (inner-spin 0). ::target-text 0 — scroll-to-text
   fragment highlight is UA blue/yellow, unlike the amber footnote
   :target wash. This layer finishes those in studio.css.
   Run: node --test tests/premium-ui18.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { css, layerAfter, sw } from "./premium-ui-helpers.mjs";

const layer = layerAfter("Premium custom UI slice 18");

test("slice-18 CSS layer: cascade-last, warm-only, no assets", () => {
  assert.ok(layer.length > 600, "slice-18 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 18") > css.indexOf("Premium custom UI slice 17"),
    "slice 18 layers after slice 17");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-18 layer`);
  }
  assert.ok(sw.includes("premium-ui18"), "sw cache bumped for slice 18");
});

test("disclosure: panel moves with its chevron, reduced-motion still", () => {
  assert.match(layer, /interpolate-size:allow-keywords/,
    "height 0<->auto can interpolate");
  assert.match(layer, /details\)::details-content\{[^}]*height:0[^}]*opacity:0/,
    "closed panel starts collapsed and faded");
  assert.match(layer, /details\[open\]\)::details-content\{[^}]*height:auto[^}]*opacity:1/,
    "open panel reaches natural height");
  assert.match(layer, /content-visibility[^;}]*allow-discrete/,
    "close animates instead of vanishing at click");
  assert.match(layer, /overflow:clip;overflow-clip-margin:/,
    "clipping never eats inner focus outlines");
  assert.match(layer, /@media\(prefers-reduced-motion:reduce\)\{[^}]*::details-content\{transition:none\}/,
    "reduced motion keeps the instant panel");
  assert.match(layer, /@media print\{[^}]*::details-content\{height:auto!important;opacity:1!important\}/,
    "print never clips an open panel mid-height");
});

test("composer + chrome: textareas grow, spinners and target-text designed", () => {
  assert.match(layer, /textarea:not\(#task\)\)\{[^}]*field-sizing:content/,
    "chat/contract textareas auto-grow (task keeps its JS autoGrow)");
  assert.match(layer, /textarea:not\(#task\)\)\{[^}]*max-height:38dvh/,
    "growth caps at the task composer's own ceiling");
  assert.match(layer, /input\[type="number"\]\)::-webkit-inner-spin-button/,
    "number spinners are designed, not UA chrome");
  assert.match(layer, /::target-text\{[^}]*#ffc43d/,
    "scroll-to-text highlight wears the amber wink");
  assert.match(layer, /@media\(forced-colors:active\)\{[^}]*::target-text\{background:Highlight/,
    "forced-colors parity for target-text");
});
