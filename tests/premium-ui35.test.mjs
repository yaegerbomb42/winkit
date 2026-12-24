/* Premium custom UI slice 35 (James 2026-12-22 priorities):
   opacity-stacked state dimming finish. Wired, CSS-only layer.
   Measured before (probe on 4a23be3e): inactive states dim the
   whole subtree with opacity, stacking on already-dim small
   text and pushing it under AA. Replay future nodes
   (.tnode.ahead, inline opacity .38): 14px body ink blends to
   3.29:1, 12px meta muted to 2.07:1, kind to 2.82:1 on the
   #121110 surface. Inactive role lanes (#studio .role-lane
   opacity .55): 11px dim state label 2.39:1; done lanes .85
   still 4.05:1. Waiting home-plan phases (opacity .55): span
   muted 3.06:1. Needs-model composer (opacity .78 until
   focus): prompt placeholder dim 3.51:1. Disabled controls
   (.45) are WCAG-exempt inactive components and stay. This
   layer replaces subtree opacity with colour/border dimming:
   ahead nodes dashed hairline + muted body (7.45:1), lanes and
   waiting phases full opacity with muted/dim type (7.45 /
   5.14:1), needs-model placeholder raised to muted so its
   .78 blend clears AA (4.81:1). Forced-colors and print
   (where .38 opacity survived the colour reset) follow.
   Run: node --test tests/premium-ui35.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { css, html, layerAfter, read, sw } from "./premium-ui-helpers.mjs";

const layer = layerAfter("Premium custom UI slice 35");
const before = css.slice(0, css.indexOf("Premium custom UI slice 35"));
const studioJs = read("assets/studio.js");
const traj = read("trajectory-run-view.js");

// WCAG contrast of fg blended at opacity o over bg, vs bg.
const blendCr = (fg, bg, o) => {
  const ch = (h) => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  const f = ch(fg), b = ch(bg);
  const eff = f.map((v, i) => Math.round(v * o + b[i] * (1 - o)));
  const lum = (rgb) => rgb
    .map((v) => v / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const [l1, l2] = [lum(eff), lum(b)];
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
};

test("slice-35 CSS layer: cascade-last, warm-only, no assets", () => {
  assert.ok(layer.length > 300, "slice-35 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 35") > css.indexOf("Premium custom UI slice 34"),
    "slice 35 layers after slice 34");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-35 layer`);
  }
  assert.ok(sw.includes("premium-ui35"), "sw cache bumped for slice 35");
  // The probed gap really ships, and no repaint exists before 35.
  assert.ok(html.includes(".tnode.ahead{opacity:.38}"), "ahead nodes ship .38 subtree dim");
  assert.match(before, /#studio \.role-lane\{[^}]*opacity:\.55/, "lanes ship .55 subtree dim");
  assert.ok(before.includes("#studio .role-lane-done{opacity:.85}"), "done lanes ship .85");
  assert.ok(before.includes("#studio #home-plan li.phase-wait{opacity:.55}"),
    "waiting phases ship .55");
  assert.ok(before.includes("#studio.needs-model #compose{opacity:.78}"),
    "needs-model composer ships .78");
  assert.ok(!before.includes(".tnode.ahead"), "no ahead repaint before slice 35");
  // Wired: replay marks future nodes ahead, lanes/phases render live.
  assert.equal((traj.match(/" ahead"/g) || []).length, 2, "replay marks ahead nodes x2 paths");
  assert.ok(studioJs.includes("role-lane role-lane-"), "role lanes render live");
  assert.ok(studioJs.includes('"phase-wait"'), "waiting phases render live");
  assert.ok(studioJs.includes('classList.toggle("needs-model"'), "needs-model toggles live");
  // Measured before: every stacked label under AA 4.5:1.
  assert.ok(blendCr("f5f1e8", "121110", 0.38) < 3.4, "ahead body 3.29:1 before");
  assert.ok(blendCr("a8a29a", "121110", 0.38) < 2.2, "ahead meta 2.07:1 before");
  assert.ok(blendCr("8a857c", "121110", 0.55) < 2.5, "lane label 2.39:1 before");
  assert.ok(blendCr("8a857c", "121110", 0.85) < 4.5, "done lane label 4.05:1 before");
  assert.ok(blendCr("a8a29a", "121110", 0.55) < 3.2, "phase span 3.06:1 before");
  assert.ok(blendCr("8a857c", "171614", 0.78) < 3.6, "placeholder 3.51:1 before");
});

test("ahead nodes dim by colour and dash, never subtree opacity", () => {
  assert.match(layer,
    /:is\(#studio,\.wrap,#provider-picker\) \.tnode\.ahead\{opacity:1;border-style:dashed;border-color:var\(--wk-hairline-strong,#f5f1e859\)\}/,
    "ahead full opacity, dashed hairline reads not-yet-reached");
  assert.match(layer,
    /:is\(#studio,\.wrap,#provider-picker\) \.tnode\.ahead \.body\{color:var\(--wk-muted,#a8a29a\)\}/,
    "ahead body muted 7.45:1, past nodes keep ink");
  assert.ok(blendCr("a8a29a", "121110", 1) >= 4.5, "ahead body clears AA after");
  assert.match(layer,
    /:is\(#studio,\.wrap,#provider-picker\) \.tnode\.ahead \.kind\{color:var\(--wk-dim,#8a857c\)\}/,
    "ahead kind dim 5.14:1, amber reserved for reached steps");
  assert.ok(blendCr("8a857c", "121110", 1) >= 4.5, "ahead kind clears AA after");
  assert.match(layer,
    /:is\(#studio,\.wrap,#provider-picker\) \.tnode\.ahead::before\{border-color:var\(--wk-dim,#8a857c\);background:transparent\}/,
    "ahead rail node hollow dim");
});

test("lanes and waiting phases keep hierarchy without opacity", () => {
  assert.match(layer, /#studio \.role-lane\{opacity:1\}/, "lanes full opacity");
  assert.match(layer, /#studio \.role-lane b\{color:var\(--wk-muted\)\}/,
    "inactive lane title muted 7.45:1");
  assert.match(layer, /#studio \.role-lane-active b\{color:var\(--wk-ink\)\}/,
    "active lane title ink, glow + amber border unchanged");
  assert.match(layer, /#studio \.role-lane-done\{opacity:1\}/, "done lanes full opacity");
  assert.match(layer, /#studio \.role-lane-done b\{color:#d8d2c4\}/,
    "done lane title warm near-ink");
  assert.ok(blendCr("8a857c", "121110", 1) >= 4.5, "lane 11px label dim 5.14:1 after");
  assert.match(layer, /#studio #home-plan li\.phase-wait\{opacity:1\}/,
    "waiting phases full opacity");
  assert.match(layer, /#studio #home-plan li\.phase-wait b\{color:var\(--wk-muted\)\}/,
    "waiting phase title muted 7.45:1");
  assert.match(layer, /#studio #home-plan li\.phase-wait span\{color:var\(--wk-dim\)\}/,
    "waiting phase span dim 5.14:1, active/done keep muted span");
});

test("needs-model placeholder clears AA through the .78 composer", () => {
  assert.match(layer,
    /#studio\.needs-model #compose #prompt::placeholder\{color:var\(--wk-muted\)\}/,
    "placeholder raised dim -> muted while composer dimmed");
  assert.ok(blendCr("a8a29a", "171614", 0.78) >= 4.5,
    "placeholder blend 4.81:1 after, was 3.51:1");
  assert.match(layer, /#studio #compose\{transition:[^}]*opacity var\(--wk-dur,180ms\)/,
    "composer dim eases instead of snapping on connect/focus");
});

test("motion, forced-colors and print parity", () => {
  assert.match(layer,
    /:is\(#studio,\.wrap,#provider-picker\) \.tnode\.ahead\{transition:border-color 160ms var\(--wk-ease,ease\)\}/,
    "ahead border eases as the cursor passes");
  assert.match(layer, /@media\(prefers-reduced-motion:reduce\)\{/, "reduced-motion block present");
  assert.match(layer,
    /:is\(#studio,\.wrap,#provider-picker\) \.tnode\.ahead\{transition:none\}/,
    "reduced motion removes the ease");
  assert.match(layer, /@media\(forced-colors:active\)\{/, "forced-colors block present");
  assert.match(layer,
    /:is\(#studio,\.wrap,#provider-picker\) \.tnode\.ahead\{border-color:CanvasText\}/,
    "forced-colors ahead follows the system");
  assert.match(layer, /@media print\{/, "print block present");
  assert.match(layer, /\.tnode\.ahead\{opacity:1!important\}/,
    "printed future nodes not .38-faint under the colour reset");
});
