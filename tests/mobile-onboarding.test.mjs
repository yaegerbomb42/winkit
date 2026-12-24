/* Fleet lane 5 mobile onboarding (2026-12-22): stranger at 390x844/360px
   landing -> connect -> paste key -> connected -> Start.
   Dialog top-anchored with dvh so keyboard cannot cover paste+Connect,
   paste autofocus + focus return, key-input attrs, 16px inputs (no iOS
   zoom), 44px targets. Run: node tests/mobile-onboarding.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const css = read("assets/studio.css");
const picker = read("assets/provider-picker.js");
const index = read("landing/index.html");
const sw = read("sw.js");

/* Viewport: device width + safe areas */
assert.match(index, /name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/,
  "viewport meta with viewport-fit=cover");

/* Mobile dialog: top-anchored, dvh-bounded, no horizontal overflow */
assert.match(css, /#provider-picker\{width:calc\(100vw - 20px\)[^}]*max-height:calc\(100dvh/,
  "mobile picker width/max-height use vw/dvh");
assert.match(css, /margin:calc\(10px \+ env\(safe-area-inset-top,0px\)\) auto auto/,
  "mobile picker top-anchored with safe-area inset");
assert.match(css, /overscroll-behavior:contain/, "dialog scroll contained");
assert.match(css, /html,body\{overflow-x:hidden;overflow-x:clip\}/, "no horizontal page scroll; clip keeps sticky bars working");

/* Primary actions thumb-sized on mobile */
assert.match(css, /#provider-picker \.pp-actions button\{[^}]*min-height:52px\}/,
  "detail actions >=52px on mobile");
assert.match(css, /#provider-picker #pp-probe\{flex-basis:100%\}/,
  "Probe & save full-width on mobile");
assert.match(css, /\.pp-paste \.go\{width:100%\}/, "Connect full-width on mobile");
assert.match(css, /#studio \.bar \.square,#studio \.bar #studio-runs\{min-width:44px/,
  "header icon squares 44px wide on mobile");

/* Inputs >=16px so iOS does not zoom on focus */
assert.match(css, /#pp-body input,#pp-body select\{[^}]*font-size:16px;min-height:48px\}/,
  "detail inputs 16px/48px");
assert.match(css, /\.pp-paste input\{[^}]*font-size:16px\}/, "paste input 16px");

/* Key/search input attributes: no autocorrect/capitalize, enterkeyhint */
for (const [re, msg] of [
  [/id="pp-paste"[^>]*autocorrect="off"[^>]*enterkeyhint="go"/, "pp-paste attrs"],
  [/id="pp-search"[^>]*autocorrect="off"[^>]*enterkeyhint="search"/, "pp-search attrs"],
  [/id="pp-key"[^>]*autocorrect="off"[^>]*enterkeyhint="done"/, "pp-key attrs"],
  [/id="pp-base" type="url" inputmode="url"[^>]*autocorrect="off"/, "pp-base attrs"],
  [/id="pp-model-custom"[^>]*autocorrect="off"/, "pp-model-custom attrs"],
]) assert.match(picker, re, msg);
assert.match(index, /id="api-key"[^>]*autocorrect="off"[^>]*enterkeyhint="done"/,
  "legacy setup api-key attrs");

/* Dialog behavior: paste autofocus on open, focus returns to invoker,
   and the connected flow's task focus is not stolen back. */
assert.match(picker, /paste\.focus\(\{ preventScroll: true \}\)/, "paste autofocus on open");
assert.match(picker, /invoker\.isConnected && document\.activeElement === document\.body/,
  "focus return only when focus fell back to body");
assert.match(picker, /addEventListener\("close"/, "close listener for focus return");

/* SW cache bumped for shell change */
assert.match(sw, /tap-targets-env-claim-guard-mobile-onboarding(-[a-z0-9-]+)?"/, "sw VERSION bumped");

console.log("mobile-onboarding: ok");
