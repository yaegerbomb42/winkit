/* Premium custom UI slice 24 (James 2026-12-22 priorities): orphan-class
   finish. CSS-only, zero inline bytes. Measured before (probe on
   7b9c895d): every class studio.js renders has a studio.css rule except
   three — .sr-only (0 rules anywhere: #stage-announcer, the aria-live
   polite announcer, renders as a visible raw paragraph duplicating the
   stage-state meter inside the trajectory card), .sep (0 rules: the
   composer toolbar divider between attach/repo and the run chips is a
   0x0 span, no separation), .sugg (0 rules: first-run suggestion
   buttons fall through to the #studio button reset — borderless raw
   text next to the designed .pill ideas row). This layer designs all
   three in the warm language; amber stays wink/CTA only (sugg hover
   hairline, no fill).
   Run: node --test tests/premium-ui24.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { css, layerAfter, read, sw } from "./premium-ui-helpers.mjs";

const layer = layerAfter("Premium custom UI slice 24");
const studioJs = read("assets/studio.js");

test("slice-24 CSS layer: cascade-last, warm-only, no assets", () => {
  assert.ok(layer.length > 500, "slice-24 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 24") > css.indexOf("Premium custom UI slice 23"),
    "slice 24 layers after slice 23");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-24 layer`);
  }
  assert.ok(sw.includes("premium-ui24"), "sw cache bumped for slice 24");
  for (const cls of ["sr-only", "sep", "sugg"])
    assert.ok(studioJs.includes(`class="${cls}"`) || studioJs.includes(`class=\\"${cls}\\"`),
      `.${cls} is really rendered by studio.js`);
});

test("sr-only announcer is visually hidden but AT-available", () => {
  assert.match(layer, /#studio \.sr-only\{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip-path:inset\(50%\);white-space:nowrap;border:0\}/,
    "classic visually-hidden: out of layout, still announced (never display:none)");
  assert.ok(!/\.sr-only\{[^}]*display:none/.test(layer),
    "display:none would silence the aria-live announcer");
});

test("composer sep is a hairline divider, sugg chips match pill language", () => {
  assert.match(layer, /#studio #tools \.sep\{width:1px;align-self:stretch;margin:4px 2px;background:var\(--wk-hairline-strong,#f5f1e82e\);border-radius:1px\}/,
    "toolbar divider: 1px warm hairline, inset from the row edges");
  assert.match(layer, /#studio \.sugg\{display:inline-flex;align-items:center;min-height:40px;padding:8px 14px;border:1px solid var\(--wk-hairline-strong,#f5f1e82e\);border-radius:999px;background:#f5f1e806;color:var\(--wk-ink,#f5f1e8\);font-size:14px;text-align:left;transition:/,
    "suggestion chips share the .pill geometry (40px, full radius, hairline)");
  assert.match(layer, /#studio \.sugg:hover\{border-color:color-mix\(in srgb,#ffc43d 55%,transparent\);background:#f5f1e80d\}/,
    "hover is the amber hairline wink, no fill");
  assert.match(layer, /#studio \.sugg:active\{transform:translateY\(1px\)\}/,
    "press settles 1px like the other chips");
});

test("reduced-motion + forced-colors parity", () => {
  assert.match(layer, /@media\(prefers-reduced-motion:reduce\)\{[^}]*#studio \.sugg\{transition:none\}/,
    "sugg motion off under reduced-motion");
  assert.match(layer, /@media\(forced-colors:active\)\{[\s\S]*#studio #tools \.sep\{background:ButtonText\}/,
    "divider survives forced-colors");
  assert.match(layer, /#studio \.sugg\{border-color:ButtonText\}/,
    "chip border survives forced-colors");
});
