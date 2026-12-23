/* Premium custom UI slice 16 (James 2026-12-22 priorities): agent-output
   interaction finish. CSS-only, zero inline bytes. Measured before
   (probe on 931b9161): output tables are inert — row hover/focus rules
   0, so scanning a wide proof table loses the row; .md-table scrolls
   with no edge affordance (background-attachment 0) and no focus ring
   when keyboard-scrolled; bare output links have hover/focus but no
   :active press state (0); proof figure links have no focus-visible
   ring (0) — keyboard users tab onto an invisible target; task rows
   have no hover (0); text selection is amber in #studio/.wrap but UA
   blue in #provider-picker (picker ::selection 0); tap highlight is
   UA grey everywhere (-webkit-tap-highlight-color 0). This layer
   finishes the interaction surface in studio.css.
   Run: node --test tests/premium-ui16.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { css, layerAfter, renderMarkdown, sw } from "./premium-ui-helpers.mjs";

const layer = layerAfter("Premium custom UI slice 16");

test("output surface exists: table/task/figure hooks render as before", () => {
  const out = renderMarkdown(
    "| step | state |\n|---|---|\n| build | done |\n\n- [x] shipped\n\n![chart](https://example.com/c.png)");
  assert.match(out, /md-table/);
  assert.match(out, /md-task md-done/);
  assert.match(out, /md-figure-link/);
});

test("slice-16 CSS layer: cascade-last, warm-only, no assets", () => {
  assert.ok(layer.length > 600, "slice-16 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 16") > css.indexOf("Premium custom UI slice 15"),
    "slice 16 layers after slice 15");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-16 layer`);
  }
  assert.ok(sw.includes("premium-ui16"), "sw cache bumped for slice 16");
});

test("tables: row tracking, scroll-edge affordance, keyboard ring", () => {
  assert.match(layer, /tbody tr\):hover\{[^}]*background:color-mix/,
    "hovered proof row tracks warm");
  assert.match(layer, /tbody tr\):focus-within\{[^}]*background:color-mix/,
    "row holding keyboard focus tracks too");
  assert.match(layer, /\.md-table\)\{[^}]*background-attachment:local,local,scroll,scroll/,
    "scroll shadows appear only while more table is off-edge");
  assert.match(layer, /\.md-table\):focus-visible[^{]*\{[^}]*outline:2px solid #ffc43d/,
    "keyboard-scrolled table shows the amber ring");
});

test("links/figures/tasks: press state, visible focus, row hover", () => {
  assert.match(layer, /a:not\(\[class\]\)\):active\{[^}]*text-decoration-color:#ffc43d/,
    "bare output link press state is the amber wink");
  assert.match(layer, /\.md-figure-link\):focus-visible[^{]*\{[^}]*outline:2px solid #ffc43d/,
    "figure link keyboard landing is visible");
  assert.match(layer, /\.md-task\):hover\{[^}]*background:color-mix/,
    "task row hover tracks the checklist");
  assert.match(layer, /-webkit-tap-highlight-color:transparent/,
    "no UA grey tap flash on the dark stage");
  assert.match(layer, /#provider-picker\) ::selection\{[^}]*background:#ffc43d66/,
    "picker selection matches studio/wrap amber");
  assert.match(layer, /@media\(forced-colors:active\)/, "forced-colors parity");
  assert.match(layer, /@media\(prefers-reduced-motion:no-preference\)/,
    "row tracking animates only when motion is welcome");
});
