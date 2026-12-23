/* Premium custom UI slice 20 (James 2026-12-22 priorities): native
   chrome finish. CSS-only, zero inline bytes. Measured before
   (probe on e30f24bb): designed scrollbars stop at #studio — the
   only 3 ::-webkit-scrollbar rules are #studio-scoped, so the
   .wrap scrollers (2 .timeline, .thread, .chat-runs, output pre)
   and the provider-picker .pp-grid (overflow:auto, 52vh) render
   thick UA bars in Chromium/Safari, and scrollbar-width:thin
   covers only .md-table/pre/.pane for Firefox; scrollbar-gutter
   appears once (.pane), so filtering the picker grid shifts
   every card when the bar appears. Credential chrome is raw too:
   6 password (API-key) fields have 0 ::-ms-reveal/::-ms-clear
   (Edge) and 0 ::-webkit-credentials-auto-fill-button (Safari)
   rules, and 4 search fields have a designed cancel button but
   0 ::-webkit-search-decoration. This layer finishes those in
   studio.css. Run: node --test tests/premium-ui20.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { css, layerAfter, sw } from "./premium-ui-helpers.mjs";

const layer = layerAfter("Premium custom UI slice 20");

test("slice-20 CSS layer: cascade-last, warm-only, no assets", () => {
  assert.ok(layer.length > 600, "slice-20 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 20") > css.indexOf("Premium custom UI slice 19"),
    "slice 20 layers after slice 19");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-20 layer`);
  }
  assert.ok(sw.includes("premium-ui20"), "sw cache bumped for slice 20");
});

test("scroll chrome: wrap + picker get the studio bar, no card shift", () => {
  assert.match(layer, /:where\(\.wrap,#provider-picker\) ::-webkit-scrollbar\{width:10px;height:10px\}/,
    "wrap/picker webkit bar matches studio geometry");
  assert.match(layer, /:where\(\.wrap,#provider-picker\) ::-webkit-scrollbar-thumb\{[^}]*background:color-mix\(in srgb,currentColor 26%,transparent\)[^}]*border-radius:999px/,
    "thumb is a warm currentColor wash, pill like studio");
  assert.match(layer, /:where\(\.wrap,#provider-picker\) ::-webkit-scrollbar-track\{background:transparent\}/,
    "track stays invisible");
  assert.match(layer, /:where\(\.wrap,#provider-picker\) :where\(\.timeline,\.thread,\.chat-runs,\.pp-grid\)\{scrollbar-width:thin;scrollbar-gutter:stable\}/,
    "Firefox thin + stable gutter so filtering never shifts cards");
});

test("credential + search chrome: tinted, never hidden", () => {
  assert.match(layer, /input\[type="password"\]\)::-ms-reveal[^{]*\{[^}]*color:color-mix\(in srgb,currentColor 62%,transparent\)/,
    "Edge reveal eye tinted warm-muted, still usable");
  assert.match(layer, /input\[type="password"\]\)::-ms-clear/,
    "Edge clear cross covered too");
  assert.match(layer, /input\[type="password"\]\)::-webkit-credentials-auto-fill-button[^{]*\{[^}]*background-color:color-mix\(in srgb,currentColor 62%,transparent\)/,
    "Safari key-autofill glyph tinted, not removed");
  assert.match(layer, /input\[type="search"\]\)::-webkit-search-decoration[^{]*\{-webkit-appearance:none\}/,
    "search decoration joins the designed cancel button");
  assert.ok(!/::-ms-reveal[^{]*\{[^}]*display:none/.test(layer),
    "reveal is never display:none (key fields stay checkable)");
  assert.match(layer, /@media\(forced-colors:active\)\{[\s\S]*::-webkit-scrollbar-thumb\{background:ButtonText\}/,
    "forced-colors thumb uses a system colour");
});
