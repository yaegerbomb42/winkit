/* Premium custom UI slice 29 (James 2026-12-22 priorities):
   empty-container chrome finish. CSS-only, zero inline bytes.
   Measured before (probe on ee37e560): slice 28 collapsed empty
   status/hint paragraphs, but 15 JS-filled containers still ship
   empty with visible chrome and 0 :empty rules for any of them:
   .choices (bordered rounded card, margin-top:16px) x1,
   .timeline x2 (padding-left:26px + a ::before rail line drawn
   before the first trajectory entry exists — run-journal is
   explicitly reset to innerHTML="" at run start), .traj-hud x3
   (26px of grid margins), .providers/.chips/.view-toggles/
   .dash-tabs/.dash-panel x1 each (12-26px phantom margins),
   .pane-rows x2 + .past-list x2 + .chat-runs x1 (list margins
   beside their separate empty-state messages), #onboard-steps
   (UA ol margins). This layer hides empty chrome containers
   outright (nothing to announce, nothing to focus — the empty
   role=list timeline included) and zeroes empty list margins.
   Run: node --test tests/premium-ui29.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { css, html, layerAfter, sw } from "./premium-ui-helpers.mjs";

const layer = layerAfter("Premium custom UI slice 29");

test("slice-29 CSS layer: cascade-last, warm-only, no assets", () => {
  assert.ok(layer.length > 300, "slice-29 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 29") > css.indexOf("Premium custom UI slice 28"),
    "slice 29 layers after slice 28");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-29 layer`);
  }
  assert.ok(sw.includes("premium-ui29"), "sw cache bumped for slice 29");
  // The probed containers really ship empty in markup.
  for (const [cls, id] of [["choices", "run-choices"], ["traj-hud", "traj-hud"],
    ["traj-hud", "output-hud"], ["traj-hud", "claude-telemetry"],
    ["timeline", "run-journal"], ["timeline", "output-journal"],
    ["providers", "providers"], ["chips", "example-chips"],
    ["view-toggles", "view-toggles"], ["dash-tabs", "dash-tabs"],
    ["dash-panel", "dash-panel"], ["pane-rows", "claude-events"],
    ["pane-rows", "computer-rows"], ["past-list", "past-list"],
    ["past-list", "dash-runs"], ["chat-runs", "chat-runs"]]) {
    assert.match(html, new RegExp(`class="${cls}"[^>]*id="${id}"[^>]*></`),
      `#${id} (.${cls}) ships empty`);
  }
  assert.match(html, /<ol id="onboard-steps"><\/ol>/, "#onboard-steps ships empty");
  assert.match(html, /\$\("run-journal"\)\.innerHTML = "";/,
    "run journal really resets to empty at run start");
});

test("empty chrome containers vanish, rail included", () => {
  assert.match(layer,
    /\.wrap :is\(\.choices,\.timeline,\.traj-hud,\.providers,\.chips,\.view-toggles,\.dash-tabs,\.dash-panel\):empty\{display:none\}/,
    "empty bordered/grid/flex containers take no space or chrome");
});

test("empty lists keep their place, lose phantom margins", () => {
  assert.match(layer,
    /\.wrap :is\(\.pane-rows,\.past-list,\.chat-runs,#onboard-steps\):empty\{margin:0\}/,
    "empty lists beside their empty-state messages add no spacing");
  assert.ok(!/\.thread:empty/.test(layer),
    "chat thread min-height is intentional, untouched");
});
