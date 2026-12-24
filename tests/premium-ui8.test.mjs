/* Premium custom UI slice 8 (James 2026-12-22 priorities): prose /
   reading-surface finish. Measured before (assets/studio.css +
   index.html inline style on 060ccfbe): 26 <code> in DOM/JS strings
   with font-family only (no chip background/border/padding anywhere),
   19 bare <a href> with UA blue/visited-purple (a:hover/a:visited = 0
   in both sheets, text-underline-offset only on .linkish), prose lists
   (onboard/next-actions ol, pp-diff/receipt/ext-plan ul, bare ul/ol)
   on UA disc/decimal markers (li::marker = 0; only summary::marker
   from slice 6), tab-size = 0, progress (ctx-meter + JS multi-cap)
   accent-color only (::-webkit-progress/::-moz-progress = 0), and 3
   JS-generated <hr> with only the rail rule covering them. Slices 1-7
   designed stage/states/disclosure/print/controls; the words users
   actually read still leaked UA defaults. Hand-built cascade-last
   layer in assets/studio.css only: currentColor-mixed warm neutrals
   (works on dark stage + light .wrap), amber wink on hover/progress
   only, no assets, no UI libs, layout/density untouched.
   Run: node --test tests/premium-ui8.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const css = read("assets/studio.css");
const html = read("landing/index.html");
const sw = read("sw.js");
/* Bounded to the slice-8 layer: later slices (11: task-list items)
   may legitimately suppress markers on their own elements. */
const layer = css.slice(css.indexOf("Premium custom UI slice 8"),
  css.indexOf("Premium custom UI slice 9"));

test("slice-8 layer present, cascade-last, warm-only, no external assets", () => {
  assert.ok(layer.length > 400, "slice-8 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 8") > css.indexOf("Premium custom UI slice 7"),
    "slice 8 layers after slice 7");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-8 layer`);
  }
  assert.ok(sw.includes("premium-ui8"), "sw cache bumped for slice 8");
  assert.ok((html.match(/<code/g) ?? []).length >= 10, "guard matches real inline code");
  assert.ok((html.match(/<a href/g) ?? []).length >= 10, "guard matches real bare links");
  assert.ok(html.includes('class="onboard"') || html.includes("onboard"),
    "guard matches real prose list");
});

test("inline code is a warm chip; code inside pre stays bare", () => {
  assert.match(layer,
    /:not\(pre\)>code\{[^}]*background:color-mix\(in srgb,currentColor[^}]*border:1px solid color-mix/,
    "inline code chip from currentColor, theme-adaptive");
  assert.match(layer, /:not\(pre\)>code\{[^}]*border-radius:6px[^}]*box-decoration-break:clone/,
    "chip radius + clean wrap across lines");
  assert.match(layer, /pre>code\{[^}]*background:transparent[^}]*border:0/,
    "pre code never double-chips");
  assert.match(layer, /pre\{[^}]*tab-size:2/,
    "tab stops designed, not UA 8");
});

test("prose list markers are designed, card lists untouched", () => {
  assert.match(layer, /li::marker\{[^}]*color:color-mix\(in srgb,currentColor/,
    "marker ink is warm-dimmed, not UA full ink");
  assert.match(layer, /ol>li::marker\{[^}]*font-variant-numeric:tabular-nums/,
    "ordered markers tabular like telemetry");
  assert.ok(!/list-style:none/.test(layer),
    "slice 8 never strips card-list resets from earlier layers");
  assert.match(layer, /:is\(ul,ol\):not\(\[class\]\)\{[^}]*padding-left:22px/,
    "bare prose lists get designed indent, not UA 40px");
});

test("bare links inherit ink with a quiet underline, amber wink on hover", () => {
  assert.match(layer,
    /a:not\(\[class\]\)\{[^}]*color:inherit[^}]*text-underline-offset:3px/,
    "no UA blue/purple; offset underline");
  assert.match(layer, /a:not\(\[class\]\)\{[^}]*text-decoration-color:color-mix\(in srgb,currentColor/,
    "underline quieter than ink at rest");
  assert.match(layer, /a:not\(\[class\]\):hover\{[^}]*text-decoration-color:var\(--wk-amber/,
    "hover is the amber wink");
  assert.match(layer, /a:not\(\[class\]\):focus-visible\{[^}]*outline:2px solid var\(--wk-amber/,
    "keyboard focus visible on prose links");
});

test("progress and hr are hand-built, forced-colors/reduced-motion parity", () => {
  assert.match(layer, /progress\{[^}]*appearance:none[^}]*height:6px[^}]*border-radius:999px/,
    "progress drops UA bar for hairline pill");
  assert.match(layer, /progress::-webkit-progress-value\{[^}]*background:var\(--wk-amber/,
    "webkit fill is the amber wink");
  assert.match(layer, /progress::-moz-progress-bar\{[^}]*background:var\(--wk-amber/,
    "moz fill matches");
  assert.match(layer, /hr\{[^}]*border:0[^}]*border-top:1px solid color-mix/,
    "JS hr is a warm hairline, not UA groove");
  assert.match(layer, /@media\(forced-colors:active\)\{[\s\S]*?Highlight/,
    "forced-colors parity");
  assert.match(layer, /@media\(prefers-reduced-motion:reduce\)\{[\s\S]*?transition:none/,
    "reduced-motion parity");
});
