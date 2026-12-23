// First-paint density (live browser audit 2026-12-22): one obvious path.
// Until a model is connected, Connect is primary, side panels collapse,
// labels are plain, and the privacy line says exactly what leaves.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const studio = readFileSync(new URL("../assets/studio.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../assets/studio.css", import.meta.url), "utf8");
// No insider panels/labels on first paint; #627 plain copy kept.
for (const banned of ["THE BRAIN", "THE HANDS", "Tools · MCP · Skills",
  "Nothing leaves this browser", ">Trajectory</button>", ">Contexts</button>"])
  assert.ok(!studio.includes(banned), `dense/jargon first paint remains: ${banned}`);
for (const want of ["YOUR MODELS, ONE AGENT", "Start in 60 seconds",
  "Import from ChatGPT, Claude, or Cursor", "<strong>Progress</strong>",
  "Step 1: connect a model (free or local). Step 2: type your task and press Start",
  "Keys and tasks stay in this browser. When you run, your prompt goes to the model provider you chose",
  'root.classList.toggle("needs-model", !ready)',
  'id="first-run-import-wrap"'])
  assert.ok(studio.includes(want), `missing first-paint fix: ${want}`);
// Connect sequencing wins over empty-task sequencing.
assert.ok(studio.indexOf('state: "no-model"') < studio.indexOf('state: "no-task"'),
  "Start must say Connect a model before it says type a task");
// Panels collapse only while a model is missing.
assert.ok(css.includes("#studio.needs-model .rail"), "rails must collapse pre-connect");
assert.ok(css.includes("#studio.needs-model #trajectory-card"), "empty progress must collapse pre-connect");
console.log("first-paint-density: all assertions passed");
