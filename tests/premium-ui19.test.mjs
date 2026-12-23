/* Premium custom UI slice 19 (James 2026-12-22 priorities): dialog
   motion finish. CSS-only, zero inline bytes. Measured before (probe
   on 49fd5690): three showModal() dialogs (provider-picker,
   #popup, diagnostics) snap open/closed — @starting-style 0, no
   transition on dialog or ::backdrop anywhere in studio.css, while
   every button/chip/chevron around them animates 180ms. Scroll
   chaining: only the mobile provider-picker has
   overscroll-behavior:contain; desktop picker + studio dialogs
   chain wheel/touch scroll to the page behind the modal. This
   layer finishes those in studio.css. Progressive: engines
   without @starting-style/allow-discrete keep today's snap.
   Run: node --test tests/premium-ui19.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { css, layerAfter, sw } from "./premium-ui-helpers.mjs";

const layer = layerAfter("Premium custom UI slice 19");

test("slice-19 CSS layer: cascade-last, warm-only, no assets", () => {
  assert.ok(layer.length > 600, "slice-19 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 19") > css.indexOf("Premium custom UI slice 18"),
    "slice 19 layers after slice 18");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-19 layer`);
  }
  assert.ok(sw.includes("premium-ui19"), "sw cache bumped for slice 19");
});

test("dialog: entry rises, exit fades, backdrop follows", () => {
  assert.match(layer, /dialog\)\{[^}]*transition:[^}]*opacity[^}]*transform[^}]*display[^}]*allow-discrete[^}]*overlay[^}]*allow-discrete/,
    "dialog transitions opacity/transform and stays in top layer through exit");
  assert.match(layer, /dialog\[open\]\)\{[^}]*opacity:1[^}]*transform:none/,
    "open dialog rests fully visible, untransformed");
  assert.match(layer, /@starting-style\{[^}]*dialog\[open\]\)\{[^}]*opacity:0[^}]*translateY\(/,
    "entry starts faded and risen below rest");
  assert.match(layer, /dialog\)::backdrop\{[^}]*transition:[^}]*opacity[^}]*display[^}]*allow-discrete/,
    "backdrop fades with the dialog, not after it");
  assert.match(layer, /@starting-style\{[\s\S]*dialog\[open\]\)::backdrop\{opacity:0\}/,
    "backdrop entry starts transparent");
});

test("dialog: no scroll chaining, reduced-motion still snaps", () => {
  assert.match(layer, /dialog\)\{[^}]*overscroll-behavior:contain/,
    "modal scroll never chains to the page behind");
  assert.match(layer, /@media\(prefers-reduced-motion:reduce\)\{[^}]*dialog\)\{transition:none\}/,
    "reduced motion keeps the instant dialog");
  assert.match(layer, /@media\(prefers-reduced-motion:reduce\)\{[\s\S]*dialog\)::backdrop\{transition:none\}/,
    "reduced motion keeps the instant backdrop");
});
