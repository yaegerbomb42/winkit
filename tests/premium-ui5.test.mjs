/* Premium custom UI slice 5 (James 2026-12-22 priorities): interactive
   state completeness. Measured before (assets/studio.css + index.html):
   :hover had 25 studio rules but :disabled only 2 selectors
   (#studio-start, .multi-plug-head button), cursor:not-allowed 0 in
   studio.css, [aria-disabled] 0 rules despite studio.js setting it on
   Start + provider-picker buttons, input/select/textarea:disabled 0,
   ::placeholder only #prompt (25 placeholder= attrs across shells got
   UA-default grey), :-webkit-autofill 0 (Chrome paints pale blue/yellow
   over the warm dark theme), accent-color only ctx-meter progress +
   pp-env checkboxes (other checkbox/radio/range = UA blue),
   :user-invalid 0, [aria-busy] 0, and prefers-reduced-motion blocks
   were all #studio-scoped (legacy .wrap + #provider-picker kept
   animating). Hand-built cascade-last layer in assets/studio.css only:
   warm tokens, amber wink/CTA only, no new assets, layout untouched.
   Run: node --test tests/premium-ui5.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const css = read("assets/studio.css");
const sw = read("sw.js");
const layer = css.slice(css.indexOf("Premium custom UI slice 5"));

test("slice-5 layer present, cascade-last, warm-only, no external assets", () => {
  assert.ok(layer.length > 400, "slice-5 layer present at end of studio.css");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no external assets");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-5 layer`);
  }
  assert.ok(sw.includes("premium-ui5"), "sw cache bumped for slice 5");
});

test("disabled + aria-disabled parity across studio, legacy shell, picker", () => {
  assert.match(layer,
    /:is\(#studio,\.wrap,#provider-picker\) :is\(button,input,select,textarea\):disabled\{[^}]*opacity:\.45[^}]*cursor:not-allowed/,
    "generic disabled state, not just #studio-start");
  assert.match(layer, /\[aria-disabled="true"\]:not\(#studio-start\)\{[^}]*opacity:\.45[^}]*cursor:not-allowed/,
    "aria-disabled parity (Start excluded: .not-ready already mutes it, no double-dim)");
  assert.match(layer, /:disabled:hover[^{]*\{[^}]*transform:none[^}]*box-shadow:none/,
    "disabled controls do not lift/glow on hover");
  assert.match(layer, /@media\(forced-colors:active\)\{[^}]*:disabled\{[^}]*color:GrayText/,
    "forced-colors disabled maps to GrayText");
});

test("placeholder parity beyond #prompt, warm dim, full opacity", () => {
  assert.match(layer,
    /:is\(#studio,\.wrap,#provider-picker\) :is\(input,textarea\)::placeholder\{color:var\(--wk-dim,#8a857c\);opacity:1\}/,
    "every shell input gets the warm placeholder (ID rules for #prompt/#task still win)");
});

test("autofill stays warm dark instead of Chrome pale paint", () => {
  assert.match(layer, /input:-webkit-autofill[^{]*\{[^}]*-webkit-text-fill-color:#f5f1e8/,
    "autofill text stays warm ink");
  assert.match(layer, /-webkit-box-shadow:inset 0 0 0 999px #171614/,
    "autofill background repainted warm panel");
  assert.match(layer, /:-webkit-autofill[^{]*\{[^}]*caret-color:var\(--wk-amber\)/,
    "autofill caret amber");
});

test("native controls take amber accent, invalid is warm err only after interaction", () => {
  assert.match(layer,
    /input\[type="checkbox"\][^{]*input\[type="radio"\][^{]*input\[type="range"\]\{accent-color:var\(--wk-amber\)\}/,
    "checkbox/radio/range amber, not UA blue");
  assert.match(layer, /:user-invalid\{[^}]*border-color:var\(--wk-err\)/,
    "user-invalid warm err border");
  assert.ok(!/(^|[^-])\b:invalid\{/.test(layer.replaceAll(":user-invalid", "")),
    "no bare :invalid (would flag untouched required fields on load)");
});

test("busy state + reduced-motion covers legacy shell and picker too", () => {
  assert.match(layer, /\[aria-busy="true"\]\{cursor:progress\}/,
    "busy affordance hook");
  const rm = layer.match(/@media\(prefers-reduced-motion:reduce\)\{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.ok(rm.includes(".wrap *"), "reduced-motion reaches legacy .wrap");
  assert.ok(rm.includes("#provider-picker *"), "reduced-motion reaches picker");
  assert.match(rm, /transition:none!important/, "transitions off");
  assert.match(rm, /animation:none!important/, "animations off");
});
