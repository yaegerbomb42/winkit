/* Premium custom UI slice 6 (James 2026-12-22 priorities): disclosure,
   anchor and print finish. Measured before (assets/studio.css +
   index.html on ca0a2fbd): 9 static <details>/<summary> in index.html
   plus studio.js-generated ones (run events, approvals), but
   summary::marker / ::-webkit-details-marker rules = 0 (UA triangle,
   inconsistent across browsers, no open-state affordance), :target = 0
   and scroll-margin/scroll-padding = 0 despite the sticky #studio .bar
   (top:0) inside the fixed overflow:auto #studio scroller, so
   deep-linked sections land under the bar with no highlight, and
   @media print = 0 in both files, so printing a trajectory/proof
   prints the dark stage, sticky chrome and compose bar (and the fixed
   #studio clips print to one viewport). Hand-built cascade-last layer
   in assets/studio.css only: warm tokens, amber wink/CTA only, no new
   assets, screen layout untouched.
   Run: node --test tests/premium-ui6.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const css = read("assets/studio.css");
const html = read("landing/index.html");
const sw = read("sw.js");
const layer = css.slice(css.indexOf("Premium custom UI slice 6"));
const print = layer.slice(layer.indexOf("@media print"));

test("slice-6 layer present, cascade-last, warm-only, no external assets", () => {
  assert.ok(layer.length > 400, "slice-6 layer present at end of studio.css");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no external assets");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-6 layer`);
  }
  assert.ok(sw.includes("premium-ui6"), "sw cache bumped for slice 6");
  assert.ok((html.match(/<details/g) ?? []).length >= 9,
    "guard still matches real disclosure DOM in index.html");
});

test("hand-built chevron replaces the UA disclosure triangle in every shell", () => {
  assert.match(layer,
    /:is\(#studio,\.wrap,#provider-picker\) summary\{[^}]*list-style:none/,
    "summary drops UA marker styling");
  assert.match(layer, /summary::-webkit-details-marker\{display:none\}/,
    "webkit UA triangle hidden");
  assert.match(layer, /summary::marker\{content:""\}/,
    "standard marker emptied");
  assert.match(layer,
    /summary::after\{[^}]*border-right:2px solid[^}]*border-bottom:2px solid[^}]*transform:rotate\(45deg\)/,
    "border chevron, pointing down when closed");
  assert.match(layer,
    /details\[open\]>summary::after\{[^}]*transform:rotate\(225deg\)/,
    "chevron flips up when open (open-state affordance)");
  assert.match(layer, /summary::after\{[^}]*transition:transform/,
    "chevron turn is a micro-interaction, not a snap");
  const rm = layer.match(/@media\(prefers-reduced-motion:reduce\)\{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(rm, /summary::after\{transition:none\}/,
    "reduced-motion: chevron does not animate");
  const fc = layer.match(/@media\(forced-colors:active\)\{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(fc, /summary::after\{border-color:CanvasText\}/,
    "forced-colors: chevron stays visible");
});

test("deep links clear the sticky bar and land highlighted, no layout shift", () => {
  assert.match(layer, /#studio\{scroll-padding-top:88px\}/,
    "scroll-padding on the real scroller (#studio fixed overflow:auto), clearing sticky .bar");
  assert.match(layer, /html\{scroll-padding-top:16px\}/,
    "document scroller (.wrap shell) gets breathing room too");
  assert.match(layer,
    /:is\(#studio,\.wrap\) :is\(section,details,main\)\[id\]:target\{[^}]*outline:1px solid #ffc43d/,
    ":target warm amber hairline highlight on real section/details/main ids");
  const target = layer.match(/:target\{([^}]*)\}/)?.[1] ?? "";
  assert.ok(!/margin|padding|border:/.test(target),
    "highlight uses outline only: no layout shift");
});

test("print: white paper, dark ink, chrome hidden, studio un-fixed so nothing clips", () => {
  assert.ok(print.length > 400, "@media print block present");
  assert.match(print, /#studio\{[^}]*position:static!important[^}]*overflow:visible!important/,
    "key correctness point: fixed overflow:auto #studio un-fixed or print clips to one page");
  assert.match(print, /\[hidden\]\{display:none!important\}/,
    "hidden shells/views stay hidden in print");
  assert.match(print, /background:#fff!important/, "white paper");
  assert.match(print, /color:#171512!important/, "dark warm ink");
  for (const sel of ["#studio .bar", "#studio #compose", "#studio .glow",
    ".wrap>header", ".skip-link", "#provider-picker"]) {
    assert.ok(print.includes(sel), `print hides chrome: ${sel}`);
  }
  assert.match(print, /button[,\{][^}]*display:none!important\}/,
    "print hides buttons (summary disclosure stays)");
  assert.match(print, /#studio #landing\{display:block[;}]/,
    "landing grid stacks for paper");
  assert.match(print, /break-inside:avoid/,
    "cards/trajectory do not split across pages");
  assert.match(print, /a\[href\^="http"\]::after\{[^}]*attr\(href\)/,
    "external link URLs printed for proof legibility");
  assert.match(print, /-webkit-text-fill-color:#171512!important/,
    "amber text-fill (h1 em) does not leak low-contrast amber onto paper");
  assert.match(print, /textarea\{display:none!important\}/,
    "print hides form controls, not just buttons");
  assert.match(print, /pre\{[^}]*white-space:pre-wrap/,
    "trajectory/proof pre blocks wrap instead of clipping");
});
