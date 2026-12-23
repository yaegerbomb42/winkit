/* Premium custom UI slice 7 (James 2026-12-22 priorities): native
   form-control finish. Measured before (assets/studio.css on
   e5ca642a): appearance = 0, :checked = 0, ::-webkit-slider /
   ::-moz-range = 0, ::-webkit-search-cancel-button = 0,
   ::file-selector-button = 0, fieldset/legend/option rules = 0 —
   while the DOM ships 3 exec-mode radios, consent/opt-in checkboxes
   (plus JS-generated picker/memory checkboxes), the replay-scrub
   range, 5+ selects, search inputs and 2 fieldsets. Slice 5 gave
   them accent-color only, so every control still renders as a UA
   default (cold grey box, OS slider, OS select arrow) inside the
   warm hand-built stage. Hand-built cascade-last layer in
   assets/studio.css only: warm tokens, amber wink/CTA only, inline
   SVG data-URI chevrons (no external assets, no UI libs), layout
   and density untouched.
   Run: node --test tests/premium-ui7.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const css = read("assets/studio.css");
const html = read("index.html");
const sw = read("sw.js");
const layer = css.slice(css.indexOf("Premium custom UI slice 7"));

test("slice-7 layer present, cascade-last, warm-only, no external assets", () => {
  assert.ok(layer.length > 400, "slice-7 layer present at end of studio.css");
  assert.ok(!/https?:\/\/|@import/.test(layer), "no external assets");
  for (const m of layer.matchAll(/url\(([^)]*)\)/g)) {
    assert.match(m[1], /^"data:image\/svg\+xml,/, "only inline hand-built SVG data URIs");
  }
  for (const m of layer.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
    const r = parseInt(m[1].slice(0, 2), 16), b = parseInt(m[1].slice(4, 6), 16);
    assert.ok(b <= r + 20, `cold hex #${m[1]} in slice-7 layer`);
  }
  assert.ok(sw.includes("premium-ui7"), "sw cache bumped for slice 7");
  assert.ok((html.match(/type="radio"/g) ?? []).length >= 3, "guard matches real radios");
  assert.ok(html.includes('id="replay-scrub"'), "guard matches real range");
  assert.ok((html.match(/<fieldset/g) ?? []).length >= 2, "guard matches real fieldsets");
});

test("checkbox/radio hand-built: warm box, amber checked, spring mark", () => {
  assert.match(layer,
    /input\[type="checkbox"\][^{]*\{[^}]*appearance:none[^}]*border:1px solid/,
    "checkbox drops UA box for warm hairline");
  assert.match(layer,
    /input\[type="radio"\][^{]*\{[^}]*appearance:none[^}]*border-radius:50%/,
    "radio drops UA circle for warm hairline ring");
  assert.match(layer,
    /input\[type="checkbox"\]:checked\{[^}]*background:var\(--wk-amber/,
    "checked checkbox is the amber wink");
  assert.match(layer,
    /input\[type="checkbox"\]:checked::after\{[^}]*clip-path:polygon/,
    "hand-built check mark, not a glyph font");
  assert.match(layer,
    /input\[type="radio"\]:checked::after\{[^}]*background:var\(--wk-amber[^}]*transform:scale\(1\)/,
    "radio dot springs in amber");
  assert.match(layer, /input\[type="checkbox"\]:indeterminate::after/,
    "indeterminate state designed too, not UA dash");
  assert.match(layer,
    /:is\(input\[type="checkbox"\],input\[type="radio"\]\):focus-visible\{[^}]*outline:2px solid var\(--wk-amber/,
    "keyboard focus ring matches slice-1/6 language");
});

test("range (replay scrub) hand-built track + thumb, webkit and moz", () => {
  assert.match(layer, /input\[type="range"\]\{[^}]*appearance:none[^}]*background:transparent/,
    "range drops UA track");
  assert.match(layer, /::-webkit-slider-runnable-track\{[^}]*height:4px[^}]*border-radius:999px/,
    "webkit hairline track");
  assert.match(layer, /::-webkit-slider-thumb\{[^}]*appearance:none[^}]*border-radius:50%/,
    "webkit round thumb");
  assert.match(layer, /::-moz-range-track\{[^}]*height:4px/, "moz hairline track");
  assert.match(layer, /::-moz-range-progress\{[^}]*background:var\(--wk-amber/,
    "moz played-portion amber fill");
  assert.match(layer, /::-moz-range-thumb\{[^}]*border-radius:50%/, "moz round thumb");
});

test("select/search/file/fieldset finish, chip overlay untouched", () => {
  assert.match(layer,
    /select:not\(\.chip select\)\{[^}]*appearance:none[^}]*background-image:url\("data:image\/svg\+xml,/,
    "select hand-built chevron replaces OS arrow");
  assert.ok(!/\.chip select\{[^}]*appearance/.test(layer),
    "invisible chip overlay select keeps its hit-area behaviour");
  assert.match(layer, /option,optgroup|option\{[^}]*background:/,
    "dropdown options stay on the warm stage, not OS white");
  assert.match(layer, /::-webkit-search-cancel-button\{[^}]*-webkit-appearance:none[^}]*background-image:url\("data:image\/svg\+xml,/,
    "search clear is a hand-built warm x, not UA blue");
  assert.match(layer, /::file-selector-button\{[^}]*border:1px solid[^}]*cursor:pointer/,
    "file button matches ghost-button language");
  assert.match(layer, /fieldset\{[^}]*border:1px solid[^}]*border-radius:/,
    "fieldset hairline panel, not UA groove");
  assert.match(layer, /legend\{[^}]*padding:0 /,
    "legend sits on the hairline with breathing room");
});

test("preference parity: forced-colors, reduced-motion, coarse pointer", () => {
  const fc = layer.match(/@media\(forced-colors:active\)\{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(fc, /:checked\{[^}]*background:Highlight/,
    "forced-colors: checked state survives via Highlight");
  assert.match(fc, /border-color:ButtonText/, "forced-colors: control borders visible");
  const rm = layer.match(/@media\(prefers-reduced-motion:reduce\)\{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(rm, /transition:none/, "reduced-motion: marks do not spring");
  const coarse = layer.match(/@media\(pointer:coarse\)\{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(coarse, /input\[type="checkbox"\][^{]*\{[^}]*width:22px/,
    "coarse pointer: bigger check/radio targets");
});
