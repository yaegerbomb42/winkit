/* Premium custom UI slice 17 (James 2026-12-22 priorities): reading +
   chrome finish. CSS-only, zero inline bytes. Measured before (probe
   on a5e62a9a; autofill/user-invalid verified already designed):
   user-select 0 (drag-copying agent output selects button/summary
   chrome too), .md-table overscroll 0 (horizontal table scroll chains
   into page scroll / back-nav gesture), hyphens 0 (narrow prose
   rivers around long words despite lang="en"), abbr[title] 0,
   text-decoration-skip-ink 0 (link underlines strike descenders),
   scrollbar-width 0 (Firefox thick default bars; webkit styled),
   touch-action 0 (double-tap-zoom delay on controls),
   hanging-punctuation / font-optical-sizing / text-size-adjust 0
   (quotes indent prose, variable font never optically sizes, iOS
   landscape inflates text). This layer finishes those in studio.css.
   Run: node --test tests/premium-ui17.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { css, layerAfter, sw } from "./premium-ui-helpers.mjs";

const layer = layerAfter("Premium custom UI slice 17");

test("slice-17 CSS layer: cascade-last, warm-only, no assets", () => {
  assert.ok(layer.length > 600, "slice-17 layer present at end of studio.css");
  assert.ok(css.indexOf("Premium custom UI slice 17") > css.indexOf("Premium custom UI slice 16"),
    "slice 17 layers after slice 16");
  assert.ok(!/https?:\/\/|@import|url\(/.test(layer), "no assets at all");
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-17 layer`);
  }
  assert.ok(sw.includes("premium-ui17"), "sw cache bumped for slice 17");
});

test("chrome: copy selects content, taps act, scroll stays put", () => {
  assert.match(layer, /:where\(button,summary\)\{[^}]*user-select:none/,
    "drag-copy never grabs button/summary chrome");
  assert.match(layer, /:where\(button,summary,a,input,select,textarea,label\)\{[^}]*touch-action:manipulation/,
    "controls answer taps without double-tap-zoom delay");
  assert.match(layer, /\.md-table\)\{[^}]*overscroll-behavior-x:contain/,
    "wide-table scroll never chains to page/back-nav");
  assert.match(layer, /scrollbar-width:thin/,
    "Firefox bars match the thin webkit finish");
});

test("reading: narrow prose, abbreviations, underlines, type", () => {
  assert.match(layer, /@media\(max-width:560px\)\{[^}]*hyphens:auto/,
    "narrow prose hyphenates instead of rivering");
  assert.match(layer, /abbr\[title\]\)\{[^}]*text-decoration:underline dotted/,
    "abbreviations advertise their expansion");
  assert.match(layer, /abbr\[title\]\)\{[^}]*cursor:help/,
    "abbreviation cursor promises the title");
  assert.match(layer, /text-decoration-skip-ink:auto/,
    "link underlines skip descenders");
  assert.match(layer, /hanging-punctuation:first last/,
    "opening quotes hang outside the prose edge");
  assert.match(layer, /font-optical-sizing:auto/,
    "variable type optically sizes at display sizes");
  assert.match(layer, /-webkit-text-size-adjust:100%/,
    "iOS landscape never inflates designed type");
  assert.match(layer, /@media\(forced-colors:active\)/, "forced-colors parity");
});
