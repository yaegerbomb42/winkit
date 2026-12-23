/* Premium custom UI slice 33 (James 2026-12-22 priorities):
   replay-scrub fill finish. Wired, not CSS-only: one JS var.
   Measured before (probe on dafb40cd): the trajectory replay
   scrubber (#replay-scrub, the only range input) got a hand-built
   track/thumb in slice 7, and Firefox shows position as an amber
   fill via ::-moz-range-progress. WebKit/Blink have no progress
   pseudo-element, so the runnable track is a uniform hairline:
   Chrome/Safari users scrubbing a run see the thumb but no filled
   portion, so "how far through the trajectory am I" reads only
   from the text label. renderReplay (trajectory-run-view.js) is
   the sole funnel — scrub input, Prev/Next, Play and showResult
   all call it, and it already sets scrub.max/value/disabled —
   but it sets no fill var and no aria-valuetext, so assistive
   tech announces the raw 0-based index ("7") instead of the
   step the label shows ("Step 8 of 12"). This layer paints the
   WebKit track as an amber-to-hairline gradient driven by
   --wk-scrub-pct, renderReplay sets that var plus aria-valuetext
   on every cursor move, forced-colors follows the system, and
   print keeps the fill. Firefox keeps its native progress fill.
   Run: node --test tests/premium-ui33.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { css, html, layerAfter, read, sw } from "./premium-ui-helpers.mjs";

const layer = layerAfter("Premium custom UI slice 33");
const before = css.slice(0, css.indexOf("Premium custom UI slice 33"));
const traj = read("trajectory-run-view.js");

test("slice-33 CSS layer: cascade-last, warm-only, no assets", () => {
  assert.ok(layer.length > 300, "slice-33 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 33") > css.indexOf("Premium custom UI slice 32"),
    "slice 33 layers after slice 32");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-33 layer`);
  }
  assert.ok(sw.includes("premium-ui33"), "sw cache bumped for slice 33");
  // The probed gap really ships: one range, Firefox-only fill,
  // uniform WebKit track, renderReplay sets no var/valuetext.
  assert.ok(html.includes('id="replay-scrub" type="range"'), "scrub range ships");
  assert.ok(before.includes("::-moz-range-progress"), "Firefox fill from slice 7");
  assert.ok(!before.includes("--wk-scrub-pct"), "no fill var before slice 33");
  assert.ok(!html.includes("--wk-scrub-pct"), "no fill var hiding inline");
  assert.ok(traj.includes('scrub.max = String(Math.max(0, snap.length - 1))'),
    "renderReplay owns scrub max");
  assert.ok(traj.includes("scrub.disabled = snap.length < 2"),
    "renderReplay owns scrub disabled");
});

test("WebKit track fills amber to the cursor, hairline after", () => {
  assert.match(layer,
    /:is\(#studio,\.wrap,#provider-picker\) #replay-scrub::-webkit-slider-runnable-track\{background:linear-gradient\(90deg,var\(--wk-amber,#ffc43d\) var\(--wk-scrub-pct,0%\),var\(--wk-hairline-strong,#f5f1e859\) var\(--wk-scrub-pct,0%\)\)\}/,
    "gradient stop at --wk-scrub-pct: amber played, hairline ahead, 0% before first render");
  assert.match(layer, /@media\(forced-colors:active\)\{/,
    "forced-colors block present");
  assert.match(layer,
    /:is\(#studio,\.wrap,#provider-picker\) #replay-scrub::-webkit-slider-runnable-track\{background:linear-gradient\(90deg,Highlight var\(--wk-scrub-pct,0%\),ButtonText var\(--wk-scrub-pct,0%\)\)\}/,
    "forced-colors fill follows the system, never invisible");
  assert.match(layer, /@media print\{/, "print block present");
  assert.match(layer,
    /#replay-scrub\{print-color-adjust:exact;-webkit-print-color-adjust:exact\}/,
    "printed replay keeps its position fill");
});

test("renderReplay wires the fill var and step valuetext", () => {
  assert.ok(traj.includes(
    'scrub.style.setProperty("--wk-scrub-pct", (snap.length > 1 ? (replayCursor / (snap.length - 1)) * 100 : 0) + "%")'),
    "every cursor move (scrub/prev/next/play/showResult) paints the fill; 0/1-entry runs stay 0%");
  assert.ok(traj.includes(
    'scrub.setAttribute("aria-valuetext", snap.length ? "Step " + (replayCursor + 1) + " of " + snap.length : "No trajectory entries to replay")'),
    "assistive tech hears the step the label shows, not the raw 0-based index");
  // Wiring sits inside renderReplay, after value/disabled are set,
  // so it can never drift from the thumb position.
  const fn = traj.slice(traj.indexOf("function renderReplay"));
  assert.ok(fn.indexOf("scrub.disabled") < fn.indexOf("--wk-scrub-pct"),
    "fill set inside renderReplay after disabled");
  assert.ok(fn.indexOf("--wk-scrub-pct") < fn.indexOf('scrub.setAttribute("aria-valuetext"'),
    "valuetext set beside the fill");
});
