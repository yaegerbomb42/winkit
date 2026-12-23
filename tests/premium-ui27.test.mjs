/* Premium custom UI slice 27 (James 2026-12-22 priorities): state-
   indicator finish. CSS-only, zero inline bytes. Measured before
   (probe on 106de42a): three state indicators render but do not
   show. (1) The 7 dashboard tabs set role=tab + aria-selected in JS
   (index.html renderDashboard) but studio.css + inline styles carry
   0 dash-tab[aria-selected] rules — the only selected rule targets
   aria-pressed, which dash-tab JS never sets, so the active
   dashboard section is visually indistinguishable. (2) The pending-
   approvals count in the studio tab bar (#badge, textContent set in
   studio.js clock()) has 0 rules — a raw numeral, and its empty span
   still eats the tab button's flex gap. (3) The provider-picker
   .env import toggle (#pp-env-open) flips aria-expanded in 4 places
   with 0 aria-expanded rules — no chevron, no open state.
   This layer designs all three in the warm language: amber selected
   pill (the #tabs/ext-chip language, retiring the dead green rule's
   job), count pill that inverts on the amber tab and vanishes when
   empty, hand-built chevron that flips open like summary.
   Run: node --test tests/premium-ui27.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { css, html, layerAfter, read, sw } from "./premium-ui-helpers.mjs";

const layer = layerAfter("Premium custom UI slice 27");
const studioJs = read("assets/studio.js");
const pickerJs = read("assets/provider-picker.js");

test("slice-27 CSS layer: cascade-last, warm-only, no assets", () => {
  assert.ok(layer.length > 500, "slice-27 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 27") > css.indexOf("Premium custom UI slice 26"),
    "slice 27 layers after slice 26");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-27 layer`);
  }
  assert.ok(sw.includes("premium-ui27"), "sw cache bumped for slice 27");
  assert.match(html, /setAttribute\("aria-selected", String\(id === dashTab\)\)/,
    "dashboard JS really sets aria-selected on the tabs");
  assert.equal((html.match(/\["(?:runs|brain|providers|ledger|routing|pillars|analytics)",/g) || []).length, 7,
    "7 dashboard tabs render");
  assert.match(studioJs, /\$\("badge"\)\.textContent = pending \|\| ""/,
    "approvals badge really carries the pending count");
  assert.match(pickerJs, /id="pp-env-open" aria-expanded="false"/,
    ".env toggle really carries aria-expanded");
});

test("selected dashboard tab is visible; approvals count is a pill", () => {
  assert.match(layer, /\.wrap \.dash-tab\[aria-selected="true"\]\{background:var\(--wk-amber,#ffc43d\);border-color:transparent;color:#171204;font-weight:700\}/,
    "amber selected pill, same language as #tabs/ext-chip");
  assert.match(layer, /\.wrap \.dash-tab:hover\{[^}]*border-color:color-mix\(in srgb,#ffc43d 45%,transparent\)/,
    "amber hairline wink on hover");
  assert.match(layer, /#studio #tabs #badge\{display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:20px;padding:0 6px;border-radius:999px;background:color-mix\(in srgb,#ffc43d 22%,transparent\);color:var\(--wk-amber,#ffc43d\);font-size:11px;font-weight:750;font-variant-numeric:tabular-nums\}/,
    "tabular count pill in the amber tint");
  assert.match(layer, /#studio #tabs button\[aria-pressed="true"\] #badge\{background:#171204;color:var\(--wk-amber,#ffc43d\)\}/,
    "badge inverts on the amber active tab so it stays readable");
  assert.match(layer, /#studio #tabs #badge:empty\{display:none\}/,
    "empty badge takes no flex gap");
});

test(".env toggle chevron + focus + reduced-motion + forced-colors parity", () => {
  assert.match(layer, /#provider-picker #pp-env-open::after\{content:"";width:7px;height:7px;margin-left:2px;border-right:2px solid currentColor;border-bottom:2px solid currentColor;border-radius:1px;transform:rotate\(45deg\);transition:transform var\(--wk-dur,180ms\) var\(--wk-ease,cubic-bezier\(\.2,0,0,1\)\)\}/,
    "hand-built chevron, same geometry as summary");
  assert.match(layer, /#provider-picker #pp-env-open\[aria-expanded="true"\]::after\{transform:rotate\(225deg\)\}/,
    "chevron flips when the panel is open");
  assert.match(layer, /\.wrap \.dash-tab:focus-visible\{outline:2px solid var\(--wk-amber,#ffc43d\);outline-offset:2px\}/,
    "keyboard focus ring on tabs");
  assert.match(layer, /@media\(prefers-reduced-motion:reduce\)\{[\s\S]*\.wrap \.dash-tab\{transition:none\}[\s\S]*#pp-env-open::after\{transition:none\}/,
    "reduced-motion instant");
  assert.match(layer, /@media\(forced-colors:active\)\{[\s\S]*\.wrap \.dash-tab\[aria-selected="true"\]\{background:Highlight;color:HighlightText\}[\s\S]*#studio #tabs #badge\{background:Highlight;color:HighlightText\}/,
    "selected state and count survive forced-colors");
});
