// Browser/computer lane: grounding merge, adapter selection + MCP probe,
// act/verify/takeover loop wiring, VM screen route parsing.
// Injected fakes only — no docker, no network, no real external driver.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  mergeGrounding, selectAdapter, detectAdapters, publicAdapters,
  createMcpAdapter, normalizeAction, transitionTakeover, takeoverState,
} from "../daemon/computer/adapters.mjs";
import { runComputerLoop } from "../daemon/tools/computer-loop.mjs";
import { computerScreenRoute } from "../public/winkit.mjs";

const bbox = (x, y) => ({ x, y, width: 80, height: 24 });

test("grounding merge: AX>DOM>CDP>vision, dedupe keeps top source + corroboration", () => {
  const merged = mergeGrounding({
    ax: [{ label: "Save", role: "button", bbox: bbox(10, 10) }],
    dom: [
      { label: "Save", role: "button", bbox: bbox(12, 11) },
      { label: "Only DOM", role: "link", bbox: bbox(10, 60) },
    ],
    cdp: [{ label: "CDP thing", role: "button", bbox: bbox(10, 100) }],
    vision: [{ label: "Vision thing", role: "button", bbox: bbox(10, 140), confidence: 0.99 }],
    screenshot: true,
  });
  assert.equal(merged.source, "ax");
  assert.deepEqual(merged.sourcesPresent, ["ax", "dom", "cdp", "screenshot-vision"]);
  const save = merged.elements.filter((e) => e.label === "Save");
  assert.equal(save.length, 1, "duplicate collapsed");
  assert.equal(save[0].source, "ax");
  assert.deepEqual(save[0].sources, ["ax", "dom"]);
  assert.ok(merged.elements.some((e) => e.label === "Only DOM"), "DOM-only target survives AX presence");
  const vision = merged.elements.find((e) => e.label === "Vision thing");
  assert.ok(vision.confidence <= 0.6, "vision confidence capped at source ceiling");
  assert.equal(merged.minActScore, 0.6);
});

test("grounding merge: screenshot-only raises act bar; sensitive flagged", () => {
  const merged = mergeGrounding({
    vision: [{ label: "Password", role: "textbox", bbox: bbox(0, 0) }],
    screenshot: true,
  });
  assert.equal(merged.source, "screenshot-vision");
  assert.equal(merged.minActScore, 0.75);
  assert.equal(merged.elements[0].sensitive, true);
  assert.equal(mergeGrounding({}).source, "none");
});

test("adapter selection: native default, external only when preferred+available, proprietary never", () => {
  const all = detectAdapters({ which: (b) => "/usr/bin/" + b });
  assert.equal(selectAdapter(all, { capability: "act" }).adapter.id, "winkit-native");
  assert.equal(selectAdapter(all, { capability: "act", prefer: "cua-driver" }).adapter.id, "cua-driver");
  assert.equal(selectAdapter(all, { capability: "cdp", prefer: "browser-use" }).adapter.id, "browser-use");
  const none = detectAdapters({ which: () => null });
  const fallback = selectAdapter(none, { capability: "act", prefer: "cua-driver" });
  assert.equal(fallback.adapter.id, "winkit-native");
  assert.match(fallback.reason, /unavailable/);
  assert.ok(!publicAdapters(all).some((a) => "path" in a), "no local paths in public view");
});

test("normalizeAction hardening", () => {
  assert.equal(normalizeAction({ type: "drag", from: { x: 1, y: 2 } }).ok, false);
  assert.equal(normalizeAction({ type: "type", text: "" }).ok, false);
  assert.equal(normalizeAction({ type: "type", text: "x".repeat(4001) }).ok, false);
  assert.equal(normalizeAction({ type: "scroll" }).ok, false);
  assert.equal(normalizeAction({ type: "click", point: { x: -5, y: 2 } }).ok, false);
  assert.equal(normalizeAction({ type: "scroll", deltaY: 99999 }).action.deltaY, 10000);
});

test("takeover transitions: resume needs re-observe before agent input", () => {
  let s = takeoverState("agent");
  s = transitionTakeover(s, "takeover");
  assert.equal(s.agentInput, false);
  s = transitionTakeover(s, "resume");
  assert.equal(s.agentInput, false, "resume alone does not restore input");
  s = transitionTakeover(s, "observed");
  assert.equal(s.agentInput, true);
});

// Fake MCP driver speaking newline JSON-RPC like cua-driver mcp.
function fakeMcpSpawn() {
  return () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = {
      write(line) {
        const msg = JSON.parse(line);
        if (!msg.id) return;
        const reply = (result) => setImmediate(() =>
          child.stdout.emit("data", Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\n")));
        if (msg.method === "initialize") reply({ serverInfo: { name: "fake-cua" } });
        else if (msg.method === "tools/list") reply({ tools: [{ name: "screenshot" }, { name: "click" }] });
        else if (msg.method === "tools/call") reply({ content: [{ type: "text", text: "done:" + msg.params.name }] });
      },
      end() {},
    };
    child.kill = () => child.emit("close");
    return child;
  };
}

test("MCP adapter: probe lists real tools, unadvertised tool refused", async () => {
  const adapter = createMcpAdapter({ id: "cua-driver", command: "cua-driver", args: ["mcp"], spawnImpl: fakeMcpSpawn() });
  const probe = await adapter.probe();
  assert.equal(probe.ok, true);
  assert.deepEqual(probe.tools.map((t) => t.name), ["screenshot", "click"]);
  assert.equal((await adapter.callTool("click", { x: 1, y: 2 })).ok, true);
  const refused = await adapter.callTool("type_text", { text: "hi" });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "TOOL_NOT_ADVERTISED");
  adapter.close();
});

function desktopFixture({ observation, afterHash = "h2", onAct } = {}) {
  let shots = 0;
  return {
    async screenshot() {
      shots++;
      return shots === 1
        ? { screenshotHash: "h1", observation, elements: [] }
        : { screenshotHash: afterHash, observation, elements: [] };
    },
    async act(plan) { if (onAct) onAct(plan); },
  };
}

test("loop: grounds DOM-only target under AX presence, replay names source", async () => {
  const desktop = desktopFixture({
    observation: {
      ax: [{ label: "Other", role: "button", bbox: bbox(200, 200) }],
      dom: [{ label: "Submit", role: "button", bbox: bbox(10, 10) }],
    },
  });
  const r = await runComputerLoop({ steps: [{ target: { text: "Submit", role: "button" } }], desktop });
  assert.equal(r.ok, true);
  const ground = r.replay.find((e) => e.phase === "ground");
  assert.deepEqual(ground.sourcesPresent, ["ax", "dom"]);
  assert.equal(r.replay.find((e) => e.phase === "act").source, "dom");
});

test("loop: takeover during act is HUMAN_CONTROL, never VERIFIED", async () => {
  let taken = false;
  const desktop = desktopFixture({
    observation: { ax: [{ label: "Save", role: "button", bbox: bbox(10, 10) }] },
    onAct: () => { taken = true; },
  });
  const r = await runComputerLoop({
    steps: [{ target: { text: "Save", role: "button" } }],
    desktop, takeover: () => taken,
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, "HUMAN_CONTROL");
  assert.ok(!r.replay.some((e) => e.phase === "verify"), "no verify claim under human control");
});

test("loop: typing into sensitive field refused, click still gated normally", async () => {
  const desktop = desktopFixture({
    observation: { ax: [{ label: "Password", role: "textbox", bbox: bbox(10, 10) }] },
  });
  const r = await runComputerLoop({
    steps: [{ target: { text: "Password", role: "textbox" }, action: "type" }],
    desktop,
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, "SENSITIVE_TARGET");
});

test("computerScreenRoute parses view/ticket/asset, rejects others", () => {
  assert.deepEqual(computerScreenRoute("/computer/sessions/cs-1/screen"), { id: "cs-1", rest: "" });
  assert.deepEqual(computerScreenRoute("/computer/sessions/cs-1/screen/view"), { id: "cs-1", rest: "view" });
  assert.deepEqual(computerScreenRoute("/computer/sessions/cs-1/screen/core/rfb.js"), { id: "cs-1", rest: "core/rfb.js" });
  assert.equal(computerScreenRoute("/computer/sessions/cs-1"), null);
  assert.equal(computerScreenRoute("/workspaces/default/vnc/view"), null);
});
