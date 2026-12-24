/* Premium custom UI slice 4 (James 2026-12-22 priorities): system-
   preference + touch finish. Measured before: forced-colors,
   prefers-contrast, prefers-reduced-transparency, pointer:coarse and
   caret-color had 0 rules across studio.css+index.html; the legacy
   shell had no ::selection; 17 interactive rules sat at 32-42px
   min-height (--wk-tap covered only chrome/summary at <=767px, so
   touch tablets and index presets/chips stayed under 44px).
   Hand-built cascade-last layer in assets/studio.css only: warm
   tokens, amber wink/CTA only, no new assets.
   Run: node --test tests/premium-ui4.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const css = read("assets/studio.css");
const index = read("landing/index.html");
const sw = read("sw.js");

const block = (re) => css.match(re)?.[1] ?? "";

test("coarse pointers get 44px targets beyond chrome/summary", () => {
  const coarse = block(/@media\(pointer:coarse\)\{([\s\S]*?)\n\}/);
  assert.ok(coarse, "@media(pointer:coarse) block present");
  assert.match(coarse, /--wk-tap:44px/, "tap token 44px on coarse pointers");
  for (const sel of [".chip", ".pill", "#tabs button", ".topnav button",
                     ".pp-filters button", ".preset", ".tpl-chip",
                     ".dash-tab", ".linkish", ".choice-tab"]) {
    assert.ok(coarse.includes(sel), `coarse targets cover ${sel}`);
  }
  assert.match(coarse, /min-height:44px/, "44px floor applied");
  // Desktop fine-pointer density unchanged: no global 44px rewrite.
  assert.match(css, /:root\{--wk-tap:40px\}/, "desktop tap token stays 40px");
});

test("forced-colors: system focus/primary, hairlines survive, glow off", () => {
  const forced = block(/@media\(forced-colors:active\)\{([\s\S]*?)\n\}/);
  assert.ok(forced, "@media(forced-colors:active) block present");
  assert.match(forced, /:focus-visible\{[^}]*outline:2px solid Highlight/,
    "focus uses Highlight, not amber (invisible in forced palette)");
  assert.match(forced, /#studio-start[^{]*\{[^}]*background:Highlight[^}]*color:HighlightText/,
    "primary CTA maps to Highlight/HighlightText");
  assert.match(forced, /border-color:CanvasText/, "hairlines map to CanvasText");
  assert.match(forced, /\.glow\{display:none\}/, "stage glow removed");
  assert.match(forced, /box-shadow:none/, "shadows dropped");
});

test("prefers-contrast more strengthens muted/dim/hairline tokens", () => {
  const contrast = block(/@media\(prefers-contrast:more\)\{([\s\S]*?)\n\}/);
  assert.ok(contrast, "@media(prefers-contrast:more) block present");
  assert.match(contrast, /--wk-muted:#[0-9a-f]{6}/i, "studio muted strengthened");
  assert.match(contrast, /--wk-dim:#[0-9a-f]{6}/i, "studio dim strengthened");
  assert.match(contrast, /--muted:#[0-9a-f]{6}/i, "legacy muted strengthened");
  assert.match(contrast, /--line:#[0-9a-f]{6}/i, "legacy line strengthened");
});

test("prefers-reduced-transparency: solid surfaces, no backdrop blur", () => {
  const rt = block(/@media\(prefers-reduced-transparency:reduce\)\{([\s\S]*?)\n\}/);
  assert.ok(rt, "@media(prefers-reduced-transparency:reduce) block present");
  assert.match(rt, /backdrop-filter:none/, "backdrop blur removed");
  assert.match(rt, /#compose[^{]*\{[^}]*background:var\(--wk-panel\)/,
    "composer goes solid");
  assert.match(rt, /\.bar\{[^}]*background:var\(--wk-bg\)/, "bar goes solid");
});

test("caret + legacy-shell selection/scrollbar parity, amber only", () => {
  assert.match(css, /caret-color:var\(--wk-amber\)/, "amber caret in studio");
  assert.match(css, /\.wrap ::selection\{background:#ffc43d66;color:#171204\}/,
    "legacy shell selection matches studio");
  assert.match(css, /\.wrap\{scrollbar-color:#3a352a transparent\}/,
    "legacy shell scrollbar matches studio");
  // No cold/system-default blue sneaks in with the new layer.
  const layer = css.slice(css.indexOf("Premium custom UI slice 4"));
  assert.ok(layer.length > 200, "slice-4 layer present");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-4 layer`);
  }
  assert.ok(!index.includes("forced-colors"), "index.html untouched by slice 4");
});

test("sw cache bumped for premium-ui4", () => {
  assert.ok(sw.includes("premium-ui4"), "sw VERSION carries premium-ui4");
});
