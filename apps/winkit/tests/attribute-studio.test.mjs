import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const plane = await import("../src/lib/attributePlane.ts");
const compiler = await import("../src/lib/agentConfigCompiler.ts");

const idx = (name) => compiler.ATTRIBUTE_NAMES.indexOf(name);

/* ───────────── minimalist controls ───────────── */

test("the attributes pane exposes four clean controls with real presets", () => {
  assert.deepEqual(
    plane.ATTRIBUTE_CONTROLS.map((c) => c.label),
    ["Mode", "Autonomy", "Reasoning Depth", "Verification"],
  );
  for (const control of plane.ATTRIBUTE_CONTROLS) {
    assert.ok(control.options.length >= 3, `${control.id} needs real presets`);
    assert.equal(new Set(control.options.map((o) => o.id)).size, control.options.length, `${control.id} option ids are unique`);
  }
});

test("every control option compiles to a distinct runtime plan", () => {
  for (const control of plane.ATTRIBUTE_CONTROLS) {
    const seen = new Map();
    for (const option of control.options) {
      const values = plane.controlOptionValues(null, control.id, option.id);
      assert.equal(values.length, compiler.ATTRIBUTE_NAMES.length);
      assert.ok(values.every((v) => Number.isInteger(v) && v >= 0 && v <= 100));
      const plan = compiler.compileAgentConfig(values);
      assert.ok(!seen.has(plan.fingerprint), `${control.id}/${option.id} duplicates ${seen.get(plan.fingerprint)}`);
      seen.set(plan.fingerprint, option.id);
    }
  }
});

test("control options map onto the attributes they promise", () => {
  const autonomous = plane.controlOptionValues(null, "autonomy", "autonomous");
  const guided = plane.controlOptionValues(null, "autonomy", "guided");
  assert.ok(autonomous[idx("Autonomy")] > guided[idx("Autonomy")]);
  assert.equal(compiler.compileAgentConfig(guided).hitl.mode, "strict");
  assert.notEqual(compiler.compileAgentConfig(autonomous).hitl.mode, "strict");

  const deep = compiler.compileAgentConfig(plane.controlOptionValues(null, "reasoning", "deep"));
  const light = compiler.compileAgentConfig(plane.controlOptionValues(null, "reasoning", "light"));
  assert.ok(deep.reasoning.budgetTokens > light.reasoning.budgetTokens);
  assert.ok(deep.limits.maxTurns > light.limits.maxTurns);

  const strict = compiler.compileAgentConfig(plane.controlOptionValues(null, "verification", "strict"));
  const loose = compiler.compileAgentConfig(plane.controlOptionValues(null, "verification", "light"));
  assert.ok(strict.trajectory.verificationPasses >= loose.trajectory.verificationPasses);
  assert.ok(strict.directives.some((d) => d.id.startsWith("verify_")));

  // Mode presets are exactly the calibrated plane anchors.
  const flash = plane.controlOptionValues(null, "mode", "flash");
  assert.deepEqual(flash, plane.PLANE_ANCHORS.find((a) => a.id === "flash").values.map((v) => Math.round(v)));

  // Unknown ids and partial base vectors are safe.
  assert.equal(plane.controlOptionValues(null, "nope", "nope"), null);
  assert.equal(plane.controlOptionValues(null, "autonomy", "nope"), null);
  const partial = plane.controlOptionValues([50], "verification", "standard");
  assert.equal(partial.length, compiler.ATTRIBUTE_NAMES.length);
  assert.equal(partial[idx("Verification")], 72);
  assert.equal(partial[0], 50, "existing values are preserved");
});

/* ───────────── pane wiring ───────────── */

test("Workspace mounts the minimal studio and a wired Swarm tab", () => {
  const src = fs.readFileSync(new URL("../src/components/Workspace.tsx", import.meta.url), "utf8");
  assert.match(src, /id: "swarm"/, "Swarm tab present");
  assert.match(src, /<SwarmPanel /, "Swarm tab mounts the dispatch panel");
  assert.match(src, /type InspectorTab = "context" \| "attributes" \| "memory"/);
  assert.match(src, /<AttributeStudio /);
  assert.match(src, /ATTRIBUTE_CONTROLS/);
  assert.match(src, /ROTATION_STYLE_INFO/);
  assert.match(src, /Main Agent/);
  assert.match(src, /Sub-Agent/);
  assert.match(src, /availablePoolModels\(v2\)/, "models come only from configured providers");
  assert.match(src, /data-on=\{rotation\.style === style\.id\}/, "rotation style is a real control");
});

test("agent sends the sub-agent model env and advances pool cursors", () => {
  const src = fs.readFileSync(new URL("../src/lib/agent.ts", import.meta.url), "utf8");
  assert.match(src, /subAgentEnv\(brainRoute\.subAgent\?\.ref\)/);
  assert.match(src, /poolCursorPatch\(v2\.routing/);
  assert.match(src, /updateRouting\(cursorPatch\)/);
  assert.match(src, /rotation,\n/);
});

test("model router wires pools into tier routing, rotation and Claude Code env", () => {
  const src = fs.readFileSync(new URL("../src/lib/modelRouter.ts", import.meta.url), "utf8");
  assert.match(src, /export function orderModelPool/);
  assert.match(src, /export function selectPoolModel/);
  assert.match(src, /export function subAgentEnv/);
  assert.match(src, /CLAUDE_CODE_SUBAGENT_MODEL/);
  assert.match(src, /const mainPool = materializePool\(settings, rotation\.main\)/);
  assert.match(src, /ROTATION_STYLE_INFO/);
});

test("the compiler carries the rotation config into the plan", () => {
  const src = fs.readFileSync(new URL("../src/lib/agentConfigCompiler.ts", import.meta.url), "utf8");
  assert.match(src, /export const ROTATION_STYLES = \["ranked", "round-robin", "random", "cost-first"\]/);
  assert.match(src, /export function normalizeModelRotation/);
  assert.match(src, /rotation: ModelRotationConfig/);
  const plan = compiler.compileAgentConfig(compiler.DEFAULT_ATTRIBUTES, { rotation: { style: "cost-first", main: [{ profileId: "a", model: "m" }] } });
  assert.equal(plan.rotation.style, "cost-first");
  assert.equal(plan.rotation.main.length, 1);
});
