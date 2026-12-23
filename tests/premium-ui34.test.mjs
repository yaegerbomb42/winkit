/* Premium custom UI slice 34 (James 2026-12-22 priorities):
   dark trajectory phase/gap finish. Wired, CSS-only layer.
   Measured before (probe on 5f87eaf0): trajectory-run-view.css
   is lazy-appended to <head> after studio.css and still carries
   light-theme state colors into the dark-first UI. The phase
   strip (Plan/Work/Checkpoint/Proof, live #run-phases + replay
   #output-phases, states pending/active/complete/uncertain/
   failed from deriveTrajectoryPhases) paints .phase.active
   #8a5a00 on the #121110 surface = 3.18:1 for its 11-12px
   labels (below AA), and .phase.failed plus the UNCERTAIN
   .tnode.gap journal card sit on near-white #fff7f6 panels —
   the only light panels in the run view. Uncertain and failed
   also share a solid danger border, so the two states read
   alike at a glance. This layer repaints active amber on the
   warm soft panel (11.0:1), failed/gap on a dark warm danger
   panel (7.47:1 / 15.13:1), gives uncertain a dashed border,
   and adds forced-colors + print parity. The :is() scope
   outranks the lazy sheet appended after studio.css.
   Run: node --test tests/premium-ui34.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { css, html, layerAfter, read, sw } from "./premium-ui-helpers.mjs";

const layer = layerAfter("Premium custom UI slice 34");
const before = css.slice(0, css.indexOf("Premium custom UI slice 34"));
const trajCss = read("trajectory-run-view.css");
const traj = read("trajectory-run-view.js");

test("slice-34 CSS layer: cascade-last, warm-only, no assets", () => {
  assert.ok(layer.length > 300, "slice-34 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 34") > css.indexOf("Premium custom UI slice 33"),
    "slice 34 layers after slice 33");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-34 layer`);
  }
  assert.ok(sw.includes("premium-ui34"), "sw cache bumped for slice 34");
  // The probed gap really ships: light panels + dim active in the
  // lazy sheet, no phase/gap repaint in studio.css before slice 34.
  assert.equal((trajCss.match(/#fff7f6/g) || []).length, 2,
    "failed phase + gap card ship near-white panels");
  assert.ok(trajCss.includes(".phase.active{border-color:#8a5a00;color:#8a5a00}"),
    "active phase ships 3.18:1 brown-on-dark");
  assert.ok(!before.includes(".phase.active"), "no active repaint before slice 34");
  assert.ok(!before.includes(".tnode.gap"), "no gap repaint before slice 34");
  assert.ok(traj.includes('livePhases.id = "run-phases"'), "live phase strip ships");
  assert.ok(traj.includes('replayPhases.id = "output-phases"'), "replay phase strip ships");
  assert.ok(traj.includes('class="tnode gap'), "UNCERTAIN gap card ships");
  assert.ok(html.includes('id="budget-note"'), "live strip anchor ships");
  assert.ok(html.includes('id="replay-bar"'), "replay strip anchor ships");
});

test("phase states read dark: amber active, dark danger failed, dashed uncertain", () => {
  assert.match(layer,
    /:is\(#studio,\.wrap,#provider-picker\) \.phase\.active\{border-color:var\(--wk-amber,#ffc43d\);background:#2a2110;color:#ffd166\}/,
    "active phase amber on warm soft panel, 11.0:1 not 3.18:1");
  assert.match(layer,
    /:is\(#studio,\.wrap,#provider-picker\) \.phase\.failed\{border-color:var\(--danger,#ff8a80\);background:#2a1714;color:#ff8a80\}/,
    "failed phase dark warm danger panel, 7.47:1, no near-white slab");
  assert.match(layer,
    /:is\(#studio,\.wrap,#provider-picker\) \.phase\.uncertain\{border-style:dashed\}/,
    "uncertain dashed, distinct from solid failed at a glance");
});

test("UNCERTAIN gap card joins the dark surface", () => {
  assert.match(layer,
    /:is\(#studio,\.wrap,#provider-picker\) \.tnode\.gap\{background:#2a1714;color:#f5f1e8\}/,
    "gap card dark panel, ink text 15.13:1");
  assert.match(layer,
    /:is\(#studio,\.wrap,#provider-picker\) \.tnode\.gap \.meta\{color:#d8b8b0\}/,
    "gap meta warm muted on dark, 9.26:1");
  assert.match(layer,
    /:is\(#studio,\.wrap,#provider-picker\) \.tnode\.gap \.kind\{color:#ff8a80\}/,
    "gap UNCERTAIN kind danger-bright on dark");
});

test("motion, forced-colors and print parity", () => {
  assert.match(layer,
    /:is\(#studio,\.wrap,#provider-picker\) :is\(\.phase,\.tnode\.gap\)\{transition:border-color 160ms var\(--wk-ease,ease\),background-color 160ms var\(--wk-ease,ease\),color 160ms var\(--wk-ease,ease\)\}/,
    "state changes ease, never snap");
  assert.match(layer, /@media\(prefers-reduced-motion:reduce\)\{/, "reduced-motion block present");
  assert.match(layer,
    /:is\(#studio,\.wrap,#provider-picker\) :is\(\.phase,\.tnode\.gap\)\{transition:none\}/,
    "reduced motion removes the ease");
  assert.match(layer, /@media\(forced-colors:active\)\{/, "forced-colors block present");
  assert.match(layer,
    /:is\(#studio,\.wrap,#provider-picker\) \.phase\.active\{border-color:Highlight;background:Canvas;color:CanvasText\}/,
    "forced-colors active follows the system");
  assert.match(layer,
    /:is\(#studio,\.wrap,#provider-picker\) :is\(\.phase\.failed,\.tnode\.gap\)\{border-color:ButtonText;background:Canvas;color:CanvasText\}/,
    "forced-colors failed/gap never invisible");
  assert.match(layer, /@media print\{/, "print block present");
  assert.match(layer,
    /:is\(\.phase,\.tnode\.gap\)\{print-color-adjust:exact;-webkit-print-color-adjust:exact\}/,
    "printed trajectory keeps its state colors");
});
