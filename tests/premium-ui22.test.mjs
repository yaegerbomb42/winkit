/* Premium custom UI slice 22 (James 2026-12-22 priorities): stage
   state-change motion finish. CSS-only, zero inline bytes. Measured
   before (probe on 773e33b4): @property rules 0, so --stage-light /
   --stage-core are unregistered custom properties and every
   data-agent-state change (idle/working/approval/verified/failed)
   hard-cuts the glow gradient, #outcome, stage-state and role-lane
   colours; the glow's only transition is opacity. Trajectory phase
   nodes (#home-plan li::before) and the agent-state dot likewise
   snap background/border/shadow. This layer registers both stage
   colours as <color> so the whole stage cross-fades, and gives the
   nodes/dot matching colour transitions. Progressive: engines
   without @property keep today's instant swap.
   Run: node --test tests/premium-ui22.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { css, layerAfter, sw } from "./premium-ui-helpers.mjs";

const layer = layerAfter("Premium custom UI slice 22");

test("slice-22 CSS layer: cascade-last, warm-only, no assets", () => {
  assert.ok(layer.length > 500, "slice-22 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 22") > css.indexOf("Premium custom UI slice 21"),
    "slice 22 layers after slice 21");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-22 layer`);
  }
  assert.ok(sw.includes("premium-ui22"), "sw cache bumped for slice 22");
});

test("stage colours register as <color> and cross-fade on state change", () => {
  assert.match(layer, /@property --stage-light\{syntax:"<color>";inherits:true;initial-value:#ffc43d22\}/,
    "stage-light registered with the idle amber initial");
  assert.match(layer, /@property --stage-core\{syntax:"<color>";inherits:true;initial-value:#ffc43d\}/,
    "stage-core registered with the amber initial");
  assert.match(layer, /:where\(#studio\)\{transition:--stage-light 600ms var\(--wk-ease,cubic-bezier\(\.2,0,0,1\)\),--stage-core 600ms var\(--wk-ease,cubic-bezier\(\.2,0,0,1\)\)\}/,
    "both stage colours transition on #studio, descendants inherit the animated value");
});

test("trajectory nodes + agent dot join the cross-fade, reduced-motion instant", () => {
  assert.match(layer, /:where\(#studio #home-plan li\)::before\{transition:background-color var\(--wk-dur,180ms\) var\(--wk-ease,cubic-bezier\(\.2,0,0,1\)\),border-color var\(--wk-dur,180ms\) var\(--wk-ease,cubic-bezier\(\.2,0,0,1\)\),box-shadow var\(--wk-dur,180ms\) var\(--wk-ease,cubic-bezier\(\.2,0,0,1\)\)\}/,
    "phase node colour/shadow ease instead of snapping");
  assert.match(layer, /:where\(#studio #agent-state i\)\{transition:background-color var\(--wk-dur,180ms\) var\(--wk-ease,cubic-bezier\(\.2,0,0,1\)\),box-shadow var\(--wk-dur,180ms\) var\(--wk-ease,cubic-bezier\(\.2,0,0,1\)\)\}/,
    "agent-state dot eases ready/not-ready");
  assert.match(layer, /@media\(prefers-reduced-motion:reduce\)\{[\s\S]*:where\(#studio\)\{transition:none\}[\s\S]*::before,:where\(#studio #agent-state i\)\{transition:none\}/,
    "reduced-motion: state change is instant again");
});
