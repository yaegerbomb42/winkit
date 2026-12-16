import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const v = require("../vm/verified.cjs");

const scene = (over = {}) => ({
  version: 1, sceneId: "s1", desktopEpoch: "epoch-1", capturedAt: 0,
  display: { width: 1280, height: 800, coordinateSpace: "normalized-1000" },
  foreground: { app: "Editor", title: "Invoice editor", windowId: "w1", modal: false },
  focus: "e1",
  elements: [
    { ref: "e1", role: "textbox", label: "Filename", bounds: [100, 100, 200, 40], sources: ["ax"], confidence: 1, enabled: true, focused: true, sensitive: false, actions: ["fill"] },
    { ref: "e2", role: "button", label: "Save", bounds: [400, 100, 80, 40], sources: ["ax"], confidence: 1, enabled: true, focused: false, sensitive: false, actions: ["activate"] },
  ],
  changes: [], sources: { ax: "ok", dom: "unavailable", ocr: "unavailable" },
  frame: { dhash: "abc" }, truncated: false, ...over,
});
const step = (over = {}) => ({
  version: 1, sceneId: "s1", desktopEpoch: "epoch-1",
  action: { kind: "activate", target: { ref: "e2" } },
  expect: [{ kind: "appears", label: "Save As", role: "dialog" }], ...over,
});

test("validateVerifiedStep: complete schema/bounds validation pre-input", () => {
  assert.equal(v.validateVerifiedStep(step()).ok, true);
  assert.equal(v.validateVerifiedStep(step({ version: 2 })).ok, false);
  assert.equal(v.validateVerifiedStep(step({ action: { kind: "activate", target: { ref: "e2", point: [1, 2] } } })).ok, false, "ref xor point");
  assert.equal(v.validateVerifiedStep(step({ action: { kind: "activate", target: { point: [1001, 0] } } })).ok, false);
  assert.equal(v.validateVerifiedStep(step({ action: { kind: "fill", target: { ref: "e1" }, text: "x".repeat(10001) } })).ok, false);
  assert.equal(v.validateVerifiedStep(step({ action: { kind: "key", combo: "ctrl+l\nrm" } })).ok, false);
  assert.equal(v.validateVerifiedStep(step({ expect: [{ kind: "regionChanged", bounds: [900, 900, 200, 200] }] })).ok, false);
  assert.equal(v.validateVerifiedStep(step({ expect: Array(9).fill({ kind: "window", titleContains: "x" }) })).ok, false);
  assert.equal(v.validateVerifiedStep(null).ok, false);
});

test("resolveTarget: stale scene, missing, ambiguous, disabled, point", () => {
  assert.deepEqual(v.resolveTarget(scene(), step(), { ref: "e2" }).point, [440, 120]);
  assert.equal(v.resolveTarget(scene(), step({ sceneId: "old" }), { ref: "e2" }).code, "STALE_SCENE");
  assert.equal(v.resolveTarget(scene(), step({ desktopEpoch: "epoch-0" }), { ref: "e2" }).code, "STALE_SCENE");
  assert.equal(v.resolveTarget(scene(), step(), { ref: "e9" }).code, "TARGET_MISSING");
  const dup = scene({ elements: [...scene().elements, { ...scene().elements[1] }] });
  const amb = v.resolveTarget(dup, step(), { ref: "e2" });
  assert.equal(amb.code, "AMBIGUOUS_TARGET");
  assert.equal(amb.alternatives.length, 2);
  const disabled = scene({ elements: [{ ...scene().elements[1], enabled: false }] });
  assert.equal(v.resolveTarget(disabled, step(), { ref: "e2" }).code, "TARGET_MISSING");
  assert.deepEqual(v.resolveTarget(scene(), step(), { point: [10, 20] }).point, [10, 20]);
  assert.equal(v.resolveTarget(null, step(), { ref: "e2" }).code, "PERCEPTION_UNAVAILABLE");
});

test("evaluateExpectations: semantic proof only; frame diff never verifies", () => {
  const after = scene({ sceneId: "s2", elements: [...scene().elements,
    { ref: "e3", role: "dialog", label: "Save As", bounds: [300, 300, 400, 200], sources: ["ax"], confidence: 1, enabled: true, focused: false, sensitive: false, actions: [] }] });
  assert.equal(v.evaluateExpectations({ before: scene(), after, action: step().action, expect: step().expect, frameDiffPct: 0 }).status, "verified",
    "semantic postcondition verifies even with zero pixel diff (copy-style success)");
  const clock = v.evaluateExpectations({ before: scene(), after: scene({ sceneId: "s2" }), action: step().action, expect: step().expect, frameDiffPct: 42 });
  assert.equal(clock.status, "failed", "moving clock pixel change does not verify");
  assert.equal(clock.code, "POSTCONDITION_FAILED");
  assert.equal(v.evaluateExpectations({ before: scene(), after, action: step().action, expect: [], frameDiffPct: 42 }).status, "unverified");
  assert.equal(v.evaluateExpectations({ before: scene(), after, action: step().action, expect: [{ kind: "regionChanged", bounds: [0, 0, 500, 500] }], frameDiffPct: 42 }).status, "unverified",
    "regionChanged alone is pixel evidence, not proof");
  assert.equal(v.evaluateExpectations({ before: scene(), after: null, action: step().action, expect: step().expect }).code, "PERCEPTION_UNAVAILABLE");
});

test("evaluateExpectations: focused/checked/window/valueMatchesInput without echoing text", () => {
  const filled = scene({ sceneId: "s2", elements: [{ ...scene().elements[0], value: "hunter2-secret" },
    { ref: "e4", role: "checkbox", label: "Overwrite", bounds: [0, 0, 20, 20], sources: ["ax"], confidence: 1, enabled: true, focused: false, sensitive: false, actions: [], checked: true }] });
  const action = { kind: "fill", target: { ref: "e1" }, text: "hunter2-secret" };
  const verdict = v.evaluateExpectations({ before: scene(), after: filled, action, expect: [
    { kind: "valueMatchesInput", ref: "e1" }, { kind: "focused", ref: "e1" },
    { kind: "checked", ref: "e4", value: true }, { kind: "window", titleContains: "invoice" },
  ] });
  assert.equal(verdict.status, "verified");
  assert.ok(!JSON.stringify(verdict).includes("hunter2"), "evidence never echoes entered text");
  assert.ok(!v.summarizeAction(action).includes("hunter2"));
  const wrong = v.evaluateExpectations({ before: scene(), after: filled, action: { ...action, text: "other" }, expect: [{ kind: "valueMatchesInput", ref: "e1" }] });
  assert.equal(wrong.status, "failed");
});

test("recoveryPlan: bounded, never blind-repeat uncertain mutation", () => {
  assert.deepEqual(v.recoveryPlan("EFFECT_UNKNOWN"), { action: "reobserve", retryMutation: false, reason: "reconcile state; never blindly repeat an uncertain mutation" });
  assert.equal(v.recoveryPlan("EFFECT_UNKNOWN", { observationsUsed: 2 }).action, "handoff");
  assert.equal(v.recoveryPlan("AMBIGUOUS_TARGET").action, "handoff");
  assert.equal(v.recoveryPlan("NO_EFFECT", { idempotent: true }).action, "safe_alternative");
  assert.equal(v.recoveryPlan("NO_EFFECT", { idempotent: false }).retryMutation, false);
  assert.equal(v.recoveryPlan("HUMAN_CONTROL").action, "handoff");
  assert.equal(v.isIdempotent({ kind: "focus" }), true);
  assert.equal(v.isIdempotent({ kind: "activate" }), false);
});

test("toLegacyActions: fill clicks, selects, pastes; drag/scroll/key shapes", () => {
  assert.deepEqual(v.toLegacyActions({ kind: "fill", target: { ref: "e1" }, text: "a.txt" }, { target: [200, 120] }), [
    { action: "click", x: 200, y: 120 }, { action: "key", text: "ctrl+a" }, { action: "paste", text: "a.txt" },
  ]);
  assert.deepEqual(v.toLegacyActions({ kind: "drag", from: { point: [1, 2] }, to: { point: [3, 4] } }, { from: [1, 2], to: [3, 4] }),
    [{ action: "drag", x: 1, y: 2, to_x: 3, to_y: 4 }]);
});

/* ── MCP shim verified envelope against a fake controller socket ── */

function fakeController(handler) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-vm-"));
  const sockPath = path.join(dir, "vm.sock");
  const server = net.createServer((sock) => {
    let buf = "";
    sock.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        const req = JSON.parse(line);
        Promise.resolve(handler(req.method, req.params)).then(
          (result) => sock.write(JSON.stringify({ id: req.id, result }) + "\n"),
          (e) => sock.write(JSON.stringify({ id: req.id, error: { code: e.code || "internal", message: String(e.message || e) } }) + "\n"),
        );
      }
    });
  });
  return new Promise((resolve) => server.listen(sockPath, () => resolve({ server, sockPath, dir })));
}

function mcpCall(sockPath, name, args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [path.join(process.cwd(), "vm/computer-mcp.cjs")], {
      env: { ...process.env, WINKIT_VM_SOCK: sockPath }, stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    proc.stdout.on("data", (d) => { out += d; });
    proc.on("error", reject);
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) + "\n");
    const timer = setTimeout(() => { proc.kill(); reject(new Error("mcp timeout: " + out)); }, 10000);
    proc.stdout.on("data", () => {
      const line = out.split("\n").find((l) => l.trim());
      if (!line) return;
      clearTimeout(timer);
      proc.kill();
      try { resolve(JSON.parse(line).result); } catch (e) { reject(e); }
    });
  });
}

const axEl = (label, role, x) => ({ label, role, bounds: [x, 100, 80, 40], sources: ["ax"], confidence: 1, enabled: true, focused: false, sensitive: false, actions: ["activate"] });

test("computer-mcp verified envelope: observe -> act -> verified, stale rejected pre-input", async () => {
  let acts = 0;
  let dialogOpen = false;
  const { server, sockPath } = await fakeController(async (method, params) => {
    if (method === "observe") {
      const elements = [axEl("Save", "button", 400)];
      if (dialogOpen) elements.push(axEl("Save As", "dialog", 300));
      return {
        width: 1280, height: 800, dhash: "d" + acts, desktopEpoch: "epoch-1", hitl: false,
        scene_sources: { ax: { status: "ok", elements }, ocr: { status: "unavailable", elements: [] },
          foreground: { app: "Editor", title: "Invoice", windowId: "w1", modal: dialogOpen } },
      };
    }
    if (method === "act") {
      acts++;
      dialogOpen = true;
      return { executed: ["click"], outcomes: [{ index: 0, action: "click", executed: true }], interrupted: null, full_diff_pct: 5, dhash: "x", width: 1280, height: 800 };
    }
    throw new Error("unknown " + method);
  });
  try {
    const obs = await mcpCall(sockPath, "computer_observe", { scene: true, include_image: false, dom: false });
    const obsMeta = JSON.parse(obs.content[0].text);
    assert.ok(obsMeta.scene.sceneId);
    const saveRef = obsMeta.scene.elements.find((e) => e.label === "Save").ref;
    const res = await mcpCall(sockPath, "computer_act", {
      version: 1, sceneId: obsMeta.scene.sceneId, desktopEpoch: "epoch-1",
      action: { kind: "activate", target: { ref: saveRef } },
      expect: [{ kind: "appears", label: "Save As", role: "dialog" }],
    });
    const meta = JSON.parse(res.content[0].text);
    assert.equal(meta.status, "verified");
    assert.equal(meta.executed, 1);
    assert.ok(meta.actionId);
    // Stale epoch: rejected before any further input.
    const stale = await mcpCall(sockPath, "computer_act", {
      version: 1, sceneId: obsMeta.scene.sceneId, desktopEpoch: "epoch-0",
      action: { kind: "activate", target: { ref: saveRef } }, expect: [],
    });
    assert.equal(JSON.parse(stale.content[0].text).code, "STALE_SCENE");
    assert.equal(acts, 1, "stale step dispatched no input");
    // Legacy batch still works and reports outcomes.
    const legacy = await mcpCall(sockPath, "computer_act", { actions: [{ action: "click", x: 440, y: 120 }] });
    assert.equal(JSON.parse(legacy.content[0].text).outcomes[0].executed, true);
  } finally { server.close(); }
});

test("computer-mcp verified envelope: human control blocks observation and input", async () => {
  let acts = 0;
  const { server, sockPath } = await fakeController(async (method) => {
    if (method === "observe") return { width: 1280, height: 800, dhash: "d", desktopEpoch: "epoch-2", hitl: true,
      scene_sources: { blocked: "human_control", ax: { status: "unavailable", elements: [] }, ocr: { status: "unavailable", elements: [] }, foreground: null } };
    acts++;
    return { executed: [], outcomes: [], full_diff_pct: 0 };
  });
  try {
    const res = await mcpCall(sockPath, "computer_act", {
      version: 1, sceneId: "s1", desktopEpoch: "epoch-2",
      action: { kind: "activate", target: { point: [10, 10] } }, expect: [],
    });
    assert.equal(JSON.parse(res.content[0].text).code, "HUMAN_CONTROL");
    assert.equal(acts, 0);
  } finally { server.close(); }
});
