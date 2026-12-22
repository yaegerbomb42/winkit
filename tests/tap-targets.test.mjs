/* Tap targets (James-approved corrected Claude patch, 2026-12-22):
   header/footer/summary hit areas 40px desktop, 44px phone (<=767px),
   scoped to studio chrome + legacy shell header/footer only.
   Run: node tests/tap-targets.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const css = read("assets/studio.css");
const sw = read("sw.js");

/* Token + phone bump */
assert.match(css, /:root\{--wk-tap:40px\}/, "--wk-tap defaults to 40px");
assert.match(css, /@media\(max-width:767px\)\{:root\{--wk-tap:44px\}\}/,
  "--wk-tap is 44px at <=767px");

/* Scoped chrome selectors use the token */
assert.match(css, /#studio \.bar button[^{]*\{[^}]*min-height:var\(--wk-tap\)/,
  "studio header buttons use --wk-tap");
assert.match(css, /\.wrap>header :is\(button,a\)[^{]*\{[^}]*min-height:var\(--wk-tap\)/,
  "legacy shell header controls use --wk-tap");
assert.match(css, /\.wrap>footer a[^{]*\{[^}]*min-height:var\(--wk-tap\)/,
  "legacy shell footer links use --wk-tap");
assert.match(css, /:is\(#studio,\.wrap\) summary[^{]*\{[^}]*min-height:var\(--wk-tap\)/,
  "summaries in studio/shell use --wk-tap");

/* No broad unscoped selectors from the original patch */
assert.ok(!css.includes('a[href*="status"]'), "no broad status href selector");
assert.ok(!css.includes('a[href*="github.com"]'), "no broad github href selector");
assert.ok(!css.includes('a[href^="/legal"]'), "no broad legal href selector");
assert.ok(!/(^|[,\s])a\.linkish/.test(css), "no unscoped a.linkish selector");
assert.ok(!css.includes("html body summary"), "no global summary selector");

/* Hidden controls stay hidden (inline-flex must not resurrect them) */
assert.match(css, /#studio \.bar #studio-runs:not\(\[hidden\]\)/, "studio-runs ID specificity overridden so phone gets 44px");
assert.match(css, /#studio \.bar button:not\(\[hidden\]\)/,
  "hidden studio header buttons excluded");

/* SW cache bumped from current version */
assert.match(sw, /provider-onboarding-tap-targets-env-claim-guard-mobile-onboarding-env-owner-order"/,
  "sw VERSION appends -tap-targets-env-claim-guard-mobile-onboarding to current version");

assert.ok(!/[“”]/.test(sw), "sw.js has no smart quotes");

console.log("tap-targets: ok");
