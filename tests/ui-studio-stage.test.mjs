import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const css = readFileSync(new URL("../assets/studio.css", import.meta.url), "utf8");
const js = readFileSync(new URL("../assets/studio.js", import.meta.url), "utf8");
test("studio lighting reacts to real agent states", () => {
  for (const s of ["working","approval","verified","uncertain","failed","idle"])
    assert.match(css, new RegExp(`data-agent-state="${s}"|data-agent-state=.${s}`), s);
  assert.match(js, /root\.dataset\.agentState = stageState/);
  assert.match(js, /pending \? "approval"/);
});
test("lower input bar sticks to stage bottom, mobile included", () => {
  assert.match(css, /#studio #compose\{position:sticky;bottom:14px/);
  assert.match(css, /#studio #direct-form\{position:sticky;bottom:14px/);
  assert.match(css, /@media\(max-width:700px\)\{#studio #compose\{bottom:8px\}/);
});
test("telemetry meters honest: unknown cost/tokens never fake zero", () => {
  assert.match(js, /stage-cost.*unknown/);
  assert.match(js, /stage-tokens.*unknown/);
  assert.doesNotMatch(js, /stage-cost[^;]*\$0\.0000/);
});
test("reduced motion and aria-live announcer", () => {
  assert.match(css, /prefers-reduced-motion:reduce\)\{#studio \.glow/);
  assert.match(js, /stage-announcer.*aria-live="polite"/);
});
