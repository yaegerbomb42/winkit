/* Premium custom UI slice 9 (James 2026-12-22 priorities): type
   hierarchy finish. Measured before (assets/studio.css + index.html +
   assets/studio.js on a0f71820): 40 bare headings (11 h2, 25 h3, 4 h4)
   with no class — only rail/pp/graph headings were designed, the rest
   rendered UA scale (h2 1.5em/h3 1.17em/h4 1em, weight 700, margins
   .83em/1em/1.33em) against the designed h1 clamp(34-48px,-.038em);
   36 bare <p> on UA 1em top+bottom margins (double gaps between
   paragraphs); 6 <small> at UA .83em full ink. Slices 1-8 designed
   stage/states/disclosure/print/controls/prose-inline; the heading
   hierarchy itself still leaked UA defaults. Hand-built cascade-last
   layer in assets/studio.css only, :where() zero-specificity so every
   designed heading/paragraph rule (rail, pane, pp-head, graph) keeps
   winning; warm neutrals, no amber needed, no assets, no UI libs.
   Run: node --test tests/premium-ui9.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const css = read("assets/studio.css");
const html = read("landing/index.html");
const studio = read("assets/studio.js");
const sw = read("sw.js");
const layer = css.slice(css.indexOf("Premium custom UI slice 9"));

test("slice-9 layer present, cascade-last, warm-only, no external assets", () => {
  assert.ok(layer.length > 400, "slice-9 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 9") > css.indexOf("Premium custom UI slice 8"),
    "slice 9 layers after slice 8");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-9 layer`);
  }
  assert.ok(sw.includes("premium-ui9"), "sw cache bumped for slice 9");
  const bare = (html + studio).match(/<h[234]>/g) ?? [];
  assert.ok(bare.length >= 30, `guard matches real bare headings (${bare.length})`);
  assert.ok(((html + studio).match(/<p>/g) ?? []).length >= 20,
    "guard matches real bare paragraphs");
  assert.ok(((html + studio).match(/<small>/g) ?? []).length >= 3,
    "guard matches real small print");
});

test("bare headings get the designed scale, designed headings keep winning", () => {
  assert.match(layer, /:where\(#studio,\.wrap,#provider-picker\) :where\(h2,h3,h4\):not\(\[class\]\)\{[^}]*text-wrap:balance/,
    "zero-specificity scope so rail/pane/pp rules still win");
  assert.match(layer, /:where\(h2\):not\(\[class\]\)\{[^}]*font-size:20px[^}]*letter-spacing:-.025em[^}]*margin:28px 0 10px/,
    "h2 designed size/tracking/rhythm, not UA 1.5em/.83em");
  assert.match(layer, /:where\(h3\):not\(\[class\]\)\{[^}]*font-size:16px[^}]*letter-spacing:-.018em[^}]*margin:22px 0 8px/,
    "h3 designed size/tracking/rhythm, not UA 1.17em/1em");
  assert.match(layer, /:where\(h4\):not\(\[class\]\)\{[^}]*font-size:14px[^}]*margin:18px 0 6px/,
    "h4 designed size/rhythm, not UA 1em/1.33em");
  assert.match(layer, /:where\(h2,h3,h4\):not\(\[class\]\):first-child\{margin-top:0\}/,
    "first heading in a pane never pushes off the top");
});

test("bare paragraphs and small print get designed rhythm/ink", () => {
  assert.match(layer, /:where\(p\):not\(\[class\]\)\{[^}]*margin:0 0 12px[^}]*text-wrap:pretty/,
    "single-direction paragraph rhythm, no UA double gaps");
  assert.match(layer, /:where\(p\):not\(\[class\]\):last-child\{margin-bottom:0\}/,
    "last paragraph never pads the pane bottom");
  assert.match(layer, /:where\(small\)\{[^}]*font-size:.82em[^}]*color:color-mix\(in srgb,currentColor 72%,transparent\)/,
    "small print dimmed from currentColor, theme-adaptive");
});
