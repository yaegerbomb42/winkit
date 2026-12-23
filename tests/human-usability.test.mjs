// Human usability (James 2026-12-22): first paint must speak plainly.
// A first-time human should know what to type, what happens next, and
// that connecting a model is step one - without jargon (contexts,
// trajectory, UNCERTAIN, ultimate one-agent system) in the hero.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const studio = readFileSync(new URL("../assets/studio.js", import.meta.url), "utf8");
for (const banned of ["THE ULTIMATE ONE-AGENT SYSTEM",
  "manages its contexts and tools, checkpoints every step",
  "Bring your life over. 60 seconds.",
  "<strong>Visible trajectory</strong>"])
  assert.ok(!studio.includes(banned), `jargon first-paint copy remains: ${banned}`);
for (const want of ["YOUR MODELS, ONE AGENT",
  "walk away. Winkit uses your connected models",
  "Start in 60 seconds",
  "Import from ChatGPT, Claude, or Cursor",
  "<strong>Progress</strong>",
  "e.g. research a topic and write a report"])
  assert.ok(studio.includes(want), `missing plain copy: ${want}`);
console.log("human-usability: all assertions passed");
