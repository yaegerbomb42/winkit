/* Premium custom UI slice 15 (James 2026-12-22 priorities): agent-output
   proof finish — print + footnote anchor landing. CSS-only, zero inline
   bytes (inline 266,867 of 266,929 regression cap; baseline is CEO1
   territory). Measured before (probe on 20371046): the print layer hides
   every input, so printed task lists lose done/not-done state (md-task
   print rules 0); .md-table keeps overflow-x:auto in print, clipping wide
   tables (print rules 0); headings can orphan at a page foot
   (break-after/orphans/widows rules 0); the print link expansion prints a
   giant URL under every proof figure (.md-figure-link suppression 0);
   footnote targets land invisible (:target covers section/details/main
   only, scroll-margin 0) and visited output links are indistinguishable
   (a:visited 0). This layer finishes the proof surface in studio.css.
   Run: node --test tests/premium-ui15.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { css, layerAfter, renderMarkdown, sw } from "./premium-ui-helpers.mjs";

const layer = layerAfter("Premium custom UI slice 15");

test("proof surface exists: task/footnote/figure hooks render as before", () => {
  const out = renderMarkdown(
    "- [x] shipped\n- [ ] next\n\nClaim.[^1]\n\n[^1]: source\n\n![chart](https://example.com/c.png)");
  assert.match(out, /md-task md-done/);
  assert.match(out, /id="fn-1"/);
  assert.match(out, /md-figure-link/);
});

test("slice-15 CSS layer: cascade-last, warm-only, no assets", () => {
  assert.ok(layer.length > 600, "slice-15 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 15") > css.indexOf("Premium custom UI slice 14"),
    "slice 15 layers after slice 14");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-15 layer`);
  }
  assert.ok(sw.includes("premium-ui15"), "sw cache bumped for slice 15");
});

test("print: task state, wide tables, headings and figures survive paper", () => {
  assert.match(layer, /@media print\{/, "print finish present");
  assert.match(layer, /\.md-task input\[type="checkbox"\]\{[^}]*display:inline-grid!important/,
    "printed task checkboxes visible despite print input hide");
  assert.match(layer, /\.md-task input\[type="checkbox"\]\{[^}]*print-color-adjust:exact/,
    "task checkbox colours print exact");
  assert.match(layer, /\.md-task input\[type="checkbox"\]:checked\{[^}]*background:#ffc43d!important/,
    "done state prints in amber, not blank");
  assert.match(layer, /\.md-table\{[^}]*overflow:visible!important/,
    "wide tables unclip in print");
  assert.match(layer, /\.md-table :where\(thead\)\{[^}]*display:table-header-group/,
    "table header repeats across pages");
  assert.match(layer, /:where\(h2,h3,h4,h5,h6\)\{[^}]*break-after:avoid/,
    "headings never orphan at a page foot");
  assert.match(layer, /orphans:3;widows:3/, "prose keeps 3 lines together");
  assert.match(layer, /\.md-figure-link::after\{[^}]*content:none!important/,
    "no giant URL printed under proof figures");
  assert.match(layer, /blockquote:has\(>\.md-alert-t\)[^}]*break-inside:avoid/,
    "alert cards do not split across pages");
});

test("screen: footnote landing is visible, visited links quiet down", () => {
  assert.match(layer, /:where\(\.md-footnotes\) :where\(li\):target\{[^}]*background:/,
    "jumped-to footnote is highlighted");
  assert.match(layer, /:where\(\.md-fn-ref\):target\{[^}]*background:/,
    "backlink landing highlighted too");
  assert.match(layer, /scroll-margin-top:/, "anchors clear the sticky bar");
  assert.match(layer, /:where\(a\):visited\{[^}]*color:color-mix/,
    "visited output links distinguishable, warm neutral");
  assert.match(layer, /@media\(forced-colors:active\)/, "forced-colors parity");
  assert.match(layer, /@media\(prefers-reduced-motion:no-preference\)/,
    "target highlight animates only when motion is welcome");
});
