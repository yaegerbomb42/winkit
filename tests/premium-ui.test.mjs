/* Premium custom UI slice 1 (James 2026-12-22): hand-built token layer.
   Warm near-black, amber wink/CTA only, no violet glow/gradient text,
   trajectory phase nodes+connector, spring micro-interactions,
   reduced-motion respected, no external assets.
   Run: node tests/premium-ui.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const css = read("assets/studio.css");
const index = read("landing/index.html");
const sw = read("sw.js");
const layer = css.slice(css.indexOf("Premium custom UI slice 1"));
assert.ok(layer.length > 500, "premium layer present at end of studio.css (cascade wins)");
for (const tok of ["--wk-bg:#0a0a09", "--wk-amber:#ffc43d", "--wk-spring:cubic-bezier(.22,1.36,.36,1)",
  "--wk-hairline:", "--wk-panel:", "--wk-ink:", "--wk-muted:"])
  assert.ok(layer.includes(tok), `token ${tok}`);
assert.ok(!/#a78bfa|#7c3aed|#6d3df0|#c4b5fd/i.test(layer), "no violet in premium layer");
assert.match(layer, /#studio \.glow\{display:none\}/, "violet glow removed");
assert.ok(!/#studio \.glow\{[^}]*#7c3aed/.test(css), "studio stage glow amber-only, never violet");
assert.match(layer, /#studio h1 em\{[^}]*background:none[^}]*color:var\(--wk-amber\)/, "hero em solid amber, no gradient text");
assert.match(layer, /#home-plan li::before/, "trajectory phase nodes hand-built");
assert.match(layer, /#home-plan::before/, "trajectory connector line");
assert.match(layer, /#studio-start\{[^}]*background:var\(--wk-amber\)[^}]*color:#171204/, "Start amber on warm black text");
assert.match(layer, /prefers-reduced-motion:reduce/, "reduced motion respected");
assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no external assets in premium layer");
assert.match(index, /--bg:#0a0a09/, "index shell warm black matches studio");
assert.match(index, /--amber:#ffc43d/, "index amber token");
assert.ok(sw.includes("premium-ui"), "sw cache bumped");
console.log("premium-ui: ok");
