/* Lane B home polish (James 2026-12-22): onboarding dead simple.
   One obvious amber connect CTA, hero must not eat the fold,
   first-run 3 honest steps compact, run-choices de-emphasized.
   Run: node tests/home-polish-lane-b.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const studio = read("assets/studio.js");
const css = read("assets/studio.css");
const sw = read("sw.js");

/* Hero: natural wrap, not forced 3-line billboard competing with compose */
assert.ok(!studio.includes("Get work done<br><em>without staying<br>to watch.</em>"),
  "hero is not forced into 3 lines");
assert.ok(studio.includes("without staying to watch"),
  "hero promise preserved");

/* One obvious amber CTA: Connect a model, not Import */
assert.match(studio, /id="first-run-model" class="go"/,
  "amber go CTA is Connect a model");
assert.ok(!/id="first-run-import" class="go"/.test(studio),
  "Import is secondary, not the amber primary");
assert.match(studio, /Connect a model[^<]*free or local/i,
  "connect CTA says free or local in plain words");

/* Pass-3 CSS contract */
assert.ok(css.includes("Lane B home polish pass 3"), "pass 3 block present");
assert.match(css, /#studio h1\{font-size:clamp\(32px,3vw,44px\)/,
  "hero capped at 44px so compose + first-run clear the fold");
assert.match(css, /#landing-choices\{[^}]*opacity:\.72/,
  "run-choices de-emphasized below compose");
assert.match(css, /#first-run \.row button\.go\{[^}]*min-height:48px/,
  "amber connect CTA is the biggest target in first-run");
assert.match(css, /#studio h1\{font-size:30px/,
  "mobile hero 30px so steps reach the fold");
assert.ok(sw.includes("home-polish"), "sw cache bumped for home polish");

console.log("home-polish-lane-b: ok");
