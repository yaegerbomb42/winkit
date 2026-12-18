#!/usr/bin/env node
// Thin stdio MCP shim (docs/notes/04). Forwards computer tools to the persistent Python daemon
// over /run/winkit/vm.sock. Keeps the legacy "computer" tool so existing prompts keep working.
"use strict";
const net = require("net");
const crypto = require("crypto");
const { spawn } = require("child_process");
const fsp = require("fs/promises");

// SceneV1 perception (Astra Worker 03). Both siblings ship in vm/; if a packaged
// install lacks them, scene requests degrade to legacy observe instead of failing.
let sceneLib = null;
let domSceneFn = null;
let verifiedLib = null;
let fastToolsLib = null;
try { sceneLib = require("./scene.cjs"); } catch (e) { /* legacy only */ }
try { verifiedLib = require("./verified.cjs"); } catch (e) { /* legacy only */ }
try { domSceneFn = require("./browser-mcp.cjs").domScene; } catch (e) { /* no DOM source */ }
try { fastToolsLib = require("./fast-tools.cjs"); } catch (e) { /* fast tools unavailable */ }
let previousScene = null;

const SOCKET_PATH = process.env.WINKIT_VM_SOCK || "/run/winkit/vm.sock";

const COORD = "Normalized 0..1000 coordinate (resolution independent).";
const REGION_SCHEMA = {
  type: "object",
  description: "Region in normalized 0..1000 coordinates; omit for the full screen.",
  properties: { x: { type: "number" }, y: { type: "number" }, w: { type: "number" }, h: { type: "number" } },
  required: ["w", "h"],
};
const ACTION_SCHEMA = {
  type: "object",
  properties: {
    action: { type: "string", enum: ["screenshot", "move", "click", "double_click", "right_click", "middle_click", "drag", "type", "paste", "key", "scroll", "wait"] },
    x: { type: "number", description: COORD },
    y: { type: "number", description: COORD },
    to_x: { type: "number", description: COORD },
    to_y: { type: "number", description: COORD },
    element_id: { type: "integer", description: "Set-of-Marks id from computer_observe({som:true}); alternative to x,y." },
    to_element_id: { type: "integer" },
    text: { type: "string", description: "Text to type/paste, or key combo such as ctrl+l." },
    direction: { type: "string", enum: ["up", "down", "left", "right"] },
    amount: { type: "number" },
    ms: { type: "number" },
  },
  required: ["action"],
};

const TOOLS = [
  {
    name: "computer_observe",
    description: "Observe the Linux desktop. Returns a WebP screenshot; som=true adds numbered AT-SPI2 Set-of-Marks overlay and manifest. scene=true adds SceneV1: bounded structured elements (refs e1..) merged from accessibility, foreground-tab DOM and optional local OCR, with scene_text for text-only models. include_image=false returns zero image bytes.",
    inputSchema: {
      type: "object",
      properties: {
        som: { type: "boolean" },
        scene: { type: "boolean", description: "Return SceneV1 structured perception." },
        ocr: { type: "boolean", description: "Force (true) or forbid (false) local OCR; default only when semantic coverage is inadequate." },
        dom: { type: "boolean", description: "Include foreground-tab DOM evidence (default true when scene=true)." },
        language: { type: "string", description: "OCR language pack, default eng." },
        include_image: { type: "boolean" },
        include_ax_tree: { type: "boolean" },
        roi: { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, w: { type: "number" }, h: { type: "number" } } },
        quality: { type: "number" },
      },
    },
  },
  {
    name: "computer_act",
    description: "Run 1-8 desktop actions in one call, wait for the screen to settle, and report per-action outcomes (partial execution is explicit). Verified form: pass {version:1, sceneId, desktopEpoch, action:{kind:activate|focus|fill|key|scroll|drag|wait, target:{ref}|{point}, ...}, expect:[{kind:appears|disappears|focused|checked|window|valueMatchesInput|regionChanged, ...}]} from a computer_observe({scene:true}) — one mutation, postconditions judged on a fresh scene, result verified/unverified/failed with evidence. Frame diffs never prove success. Coordinates are 0..1000.",
    inputSchema: {
      type: "object",
      properties: {
        actions: { type: "array", items: ACTION_SCHEMA, minItems: 1, maxItems: 8 },
        version: { type: "integer", enum: [1], description: "VerifiedStep envelope version." },
        sceneId: { type: "string" },
        desktopEpoch: { type: "string" },
        action: { type: "object", description: "Verified action {kind, target:{ref} xor {point}, text?, combo?, direction?, amount?, from?, to?, ms?}." },
        expect: { type: "array", items: { type: "object" }, maxItems: 8 },
        verify: { type: "boolean" },
        return_som: { type: "boolean" },
        include_image: { type: "boolean" },
      },
    },
  },
  {
    name: "computer",
    description: "Legacy single desktop action. Coordinates are 0..1000 normalized. Prefer computer_act for sequences.",
    inputSchema: ACTION_SCHEMA,
  },
  {
    name: "batch_actions",
    description: "Run an ordered desktop sequence in one turn: click, double_click, right_click, middle_click, move, drag, type, paste, key, scroll, sleep_ms, capture_end. Consecutive display actions are coalesced into one daemon batch (one settle); sleep_ms/wait are bounded (10s total) and capture_end returns a final frame hash. abort_on_error (default true) stops at the first failed step; false runs each action independently and reports every outcome. Returns per-step results plus per-batch timings.",
    inputSchema: {
      type: "object",
      properties: {
        actions: {
          type: "array",
          minItems: 1,
          maxItems: 32,
          items: {
            type: "object",
            properties: {
              action: { type: "string", enum: ["click", "double_click", "right_click", "middle_click", "move", "drag", "type", "paste", "key", "scroll", "sleep_ms", "capture_end"] },
              x: { type: "number", description: COORD },
              y: { type: "number", description: COORD },
              to_x: { type: "number", description: COORD },
              to_y: { type: "number", description: COORD },
              text: { type: "string", description: "Text to type, or key combo such as ctrl+l." },
              direction: { type: "string", enum: ["up", "down", "left", "right"] },
              amount: { type: "number" },
              ms: { type: "number", description: "sleep_ms duration." },
              region: REGION_SCHEMA,
              include_image: { type: "boolean" },
            },
            required: ["action"],
          },
        },
        abort_on_error: { type: "boolean", description: "Stop the batch at the first failed step (default true)." },
      },
      required: ["actions"],
    },
  },
  {
    name: "screenshot_region",
    description: "Capture one region (normalized 0..1000) instead of the whole desktop. Returns the image plus a hash usable as baseline_hash for wait_for_change.",
    inputSchema: {
      type: "object",
      properties: {
        region: REGION_SCHEMA,
        quality: { type: "number" },
        include_image: { type: "boolean" },
      },
    },
  },
  {
    name: "wait_for_change",
    description: "Poll a region or the full screen until its hash changes or timeout_ms elapses, then return changed, elapsed_ms and polls. Replaces blind sleep-and-retry turns. min_distance compares perceptual dhashes (Hamming) so tiny noise does not count as a change.",
    inputSchema: {
      type: "object",
      properties: {
        region: REGION_SCHEMA,
        timeout_ms: { type: "number" },
        interval_ms: { type: "number" },
        min_distance: { type: "integer" },
        baseline_hash: { type: "string" },
        quality: { type: "number" },
      },
    },
  },
  {
    name: "run_fast_shell",
    description: "Run one bounded command (argv, no shell interpretation) and return the exit code, timeout flag and stdout/stderr truncated to max_output_bytes with the original byte counts. Use command:\"bash\", args:[\"-lc\", \"...\"] when you need shell features.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string" },
        args: { type: "array", items: { type: "string" } },
        cwd: { type: "string" },
        timeout_ms: { type: "number" },
        max_output_bytes: { type: "number" },
        stdin: { type: "string" },
        env: { type: "object" },
      },
      required: ["command"],
    },
  },
  {
    name: "patch_file_fast",
    description: "Atomic exact search/replace in one file: verifies the occurrence count, writes a temp file and renames it over the original. Defaults to exactly one match; all:true replaces every match; count:n requires exactly n. Use this instead of click-driven editors.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        search: { type: "string" },
        replace: { type: "string" },
        all: { type: "boolean" },
        count: { type: "integer" },
      },
      required: ["path", "search"],
    },
  },
];

let seq = 0;
function callDaemon(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    const sock = net.createConnection(SOCKET_PATH);
    let buf = "";
    const timer = setTimeout(() => { sock.destroy(); reject(new Error("VM daemon timed out")); }, 30000);
    sock.on("connect", () => sock.write(JSON.stringify({ id, method, params }) + "\n"));
    sock.on("data", (d) => {
      buf += d;
      const i = buf.indexOf("\n");
      if (i < 0) return;
      clearTimeout(timer);
      sock.end();
      try {
        const msg = JSON.parse(buf.slice(0, i));
        if (msg.error) reject(Object.assign(new Error(msg.error.message), { code: msg.error.code }));
        else resolve(msg.result || {});
      } catch (e) {
        reject(e);
      }
    });
    sock.on("error", (e) => { clearTimeout(timer); reject(new Error("VM control daemon unavailable: " + e.message)); });
  });
}

// ── Fast VM tools: live dependencies for fast-tools.cjs ──
const FAST_CLOCK = {
  now: () => (typeof performance !== "undefined" && performance.now ? performance.now() : Date.now()),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

// One frame of the desktop. Region captures are hashed from the encoded crop
// because the daemon's dhash covers the full frame; full-screen polls reuse the
// daemon hash so waiting stays cheap (no image bytes on the wire).
async function fastCapture({ region = null, quality = 50, includeImage = false } = {}) {
  const params = { include_image: includeImage || !!region, quality };
  if (region) params.roi = region;
  const res = await callDaemon("observe", params);
  const image = res.image || null;
  const hash = region
    ? "roi-" + crypto.createHash("sha1").update(image ? image.data : String(res.dhash || "")).digest("hex")
    : String(res.dhash || "");
  return { hash, dhash: res.dhash || "", width: res.width, height: res.height, image: includeImage ? image : null };
}

function fastAct(actions) {
  return callDaemon("act", { actions, include_image: false, verify: false });
}

// Bounded child process: argv only (no shell), 2 MiB safety cap per stream, and
// SIGKILL on timeout so a hung command cannot hold the MCP turn open.
const MAX_EXEC_BUFFER = 2 * 1024 * 1024;
function fastExec({ command, args = [], cwd, timeout_ms = 10000, stdin, env } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, {
        cwd: cwd || undefined,
        env: env ? { ...process.env, ...env } : process.env,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (e) {
      resolve({ code: null, signal: null, stdout: "", stderr: String(e.message || e), timed_out: false });
      return;
    }
    const out = [];
    const errChunks = [];
    let outLen = 0;
    let errLen = 0;
    let timedOut = false;
    let settled = false;
    let timer = null;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(payload);
    };
    timer = setTimeout(() => {
      timedOut = true;
      try { child.kill("SIGKILL"); } catch (e) { /* already gone */ }
    }, Math.max(1, timeout_ms));
    child.stdout.on("data", (d) => { if (outLen < MAX_EXEC_BUFFER) { out.push(d); outLen += d.length; } });
    child.stderr.on("data", (d) => { if (errLen < MAX_EXEC_BUFFER) { errChunks.push(d); errLen += d.length; } });
    child.on("error", (e) => finish({ code: null, signal: null, stdout: Buffer.concat(out).toString("utf8"), stderr: String(e.message || e), timed_out: timedOut }));
    child.on("close", (code, signal) => finish({ code, signal, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(errChunks).toString("utf8"), timed_out: timedOut }));
    if (child.stdin) {
      // A command may exit before reading stdin; EPIPE must not crash the shim.
      child.stdin.on("error", () => {});
      if (stdin != null) child.stdin.write(String(stdin));
      child.stdin.end();
    }
  });
}

let fastTools = null;
function getFast() {
  if (!fastToolsLib) throw new Error("fast-tools.cjs unavailable in this install");
  if (!fastTools) fastTools = fastToolsLib.createFastTools({ capture: fastCapture, act: fastAct, exec: fastExec, fs: fsp, clock: FAST_CLOCK });
  return fastTools;
}

function toContent(result) {
  const image = result.image;
  const meta = Object.assign({}, result);
  delete meta.image;
  const content = [{ type: "text", text: JSON.stringify(meta) }];
  if (image && image.data) content.push({ type: "image", data: image.data, mimeType: image.mimeType || "image/webp" });
  return content;
}

// Merge daemon AX/OCR evidence with foreground-tab DOM into one SceneV1.
// During human takeover there is no automated observation: scene is null.
async function observeWithScene(args) {
  const result = await callDaemon("observe", args);
  if (!sceneLib) { result.scene = null; result.scene_error = "scene.cjs unavailable"; return result; }
  const sources = result.scene_sources || {};
  delete result.scene_sources;
  if (sources.blocked) {
    result.scene = null;
    result.scene_blocked = sources.blocked;
    previousScene = null;
    return result;
  }
  const display = { width: result.width, height: result.height };
  let dom = { status: "unavailable", elements: [] };
  if (args.dom !== false && domSceneFn) {
    try { dom = await domSceneFn(); } catch (e) { /* status stays unavailable */ }
  }
  const foreground = sources.foreground || null;
  const scene = sceneLib.buildScene({
    display,
    foreground,
    sources: {
      ax: (sources.ax && sources.ax.elements) || [],
      dom: sceneLib.domCandidates(dom.elements, dom.viewport, display, foreground && foreground.windowId),
      ocr: (sources.ocr && sources.ocr.elements) || [],
    },
    sourceStatus: {
      ax: sources.ax && sources.ax.status,
      dom: dom.status,
      ocr: sources.ocr && sources.ocr.status,
    },
    frame: { dhash: result.dhash },
    desktopEpoch: result.desktopEpoch,
    previous: previousScene,
  });
  previousScene = scene;
  result.scene = scene;
  result.scene_text = sceneLib.renderSceneText(scene);
  return result;
}

// Verified execution (Astra W04): validate -> fresh-scene recheck (epoch,
// target identity, HITL) -> dispatch once -> fresh scene -> judge
// postconditions. The host broker adds ownership/journal/dedupe when the
// runner is attached; in-VM this shim is the semantic controller client.
let verifiedCounter = 0;
async function verifiedAct(step, args) {
  const actionId = "act-" + (++verifiedCounter).toString(36) + "-" + Date.now().toString(36);
  const fail = (status, code, extra) => Object.assign(
    { verified: true, actionId, status, code, executed: 0, evidence: [], recovery: verifiedLib.recoveryPlan(code) }, extra || {});
  if (!verifiedLib || !sceneLib) return fail("failed", "PERCEPTION_UNAVAILABLE", { message: "verified.cjs/scene.cjs unavailable in this install" });
  const validation = verifiedLib.validateVerifiedStep(step);
  if (!validation.ok) return fail("failed", "INVALID_STEP", { errors: validation.errors });
  let before;
  try { before = await observeWithScene({ scene: true, include_image: false }); }
  catch (e) { return fail("failed", "TRANSPORT_LOST", { message: String(e.message || e) }); }
  if (before.scene_blocked || before.hitl) return fail("failed", "HUMAN_CONTROL");
  const beforeScene = before.scene;
  if (!beforeScene) return fail("unverified", "PERCEPTION_UNAVAILABLE");
  if (beforeScene.desktopEpoch !== step.desktopEpoch) {
    return fail("failed", "STALE_SCENE", { beforeSceneId: beforeScene.sceneId, message: "desktop epoch changed; re-observe" });
  }
  const a = step.action;
  const points = {};
  const targets = a.kind === "drag" ? [["from", a.from], ["to", a.to]] : a.target ? [["target", a.target]] : [];
  for (const [name, target] of targets) {
    const resolved = verifiedLib.resolveTarget(beforeScene, { sceneId: beforeScene.sceneId, desktopEpoch: beforeScene.desktopEpoch }, target);
    if (!resolved.ok) return fail("failed", resolved.code, { beforeSceneId: beforeScene.sceneId, alternatives: resolved.alternatives });
    points[name] = resolved.point;
  }
  let legacy;
  try {
    legacy = await callDaemon("act", { actions: verifiedLib.toLegacyActions(a, points), verify: true, include_image: false });
  } catch (e) {
    return fail("unverified", e.code === "human_control" ? "HUMAN_CONTROL" : "EFFECT_UNKNOWN",
      { executed: 1, beforeSceneId: beforeScene.sceneId, message: "dispatch outcome unknown; reconcile by observing, do not repeat" });
  }
  const executed = Array.isArray(legacy.outcomes) ? legacy.outcomes.filter((o) => o.executed).length : (legacy.executed || []).length;
  if (legacy.interrupted === "human_control") {
    return fail("unverified", "HUMAN_CONTROL", { executed, beforeSceneId: beforeScene.sceneId, outcomes: legacy.outcomes });
  }
  let after = null;
  for (let i = 0; i < 2 && !(after && after.scene); i++) {
    try { after = await observeWithScene({ scene: true, include_image: !!args.include_image }); } catch (e) { after = null; }
  }
  const afterScene = after && after.scene;
  const verdict = verifiedLib.evaluateExpectations({
    before: beforeScene, after: afterScene, action: a, expect: step.expect || [],
    frameDiffPct: typeof legacy.full_diff_pct === "number" ? legacy.full_diff_pct : null,
  });
  const result = {
    verified: true, actionId, status: verdict.status, code: verdict.code || null, executed,
    beforeSceneId: beforeScene.sceneId, afterSceneId: afterScene ? afterScene.sceneId : null,
    desktopEpoch: afterScene ? afterScene.desktopEpoch : beforeScene.desktopEpoch,
    evidence: verdict.evidence, outcomes: legacy.outcomes,
    scene: afterScene, scene_text: after && after.scene_text,
    recovery: verdict.status === "verified" ? null : verifiedLib.recoveryPlan(verdict.code || "POSTCONDITION_FAILED", { idempotent: verifiedLib.isIdempotent(a) }),
  };
  if (after && after.image) result.image = after.image;
  return result;
}

async function callTool(name, args) {
  if (name === "computer_observe") {
    return toContent(args && args.scene ? await observeWithScene(args) : await callDaemon("observe", args));
  }
  if (name === "computer_act") {
    if (args && args.version === 1) return toContent(await verifiedAct(args, args));
    return toContent(await callDaemon("act", Object.assign({ actions: [] }, args)));
  }
  if (name === "computer") {
    if (args.action === "screenshot" || !args.action) return toContent(await callDaemon("observe", {}));
    return toContent(await callDaemon("act", { actions: [args] }));
  }
  if (name === "batch_actions") return toContent(await getFast().batchActions(args));
  if (name === "screenshot_region") return toContent(await getFast().screenshotRegion(args));
  if (name === "wait_for_change") return toContent(await getFast().waitForChange(args));
  if (name === "run_fast_shell") return toContent(await getFast().runFastShell(args));
  if (name === "patch_file_fast") return toContent(await getFast().patchFileFast(args));
  throw new Error("unknown tool " + name);
}

// MCP protocol revisions these servers implement; unknown/newer requests get the newest supported one.
const SUPPORTED_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
function negotiateProtocolVersion(requested) {
  return typeof requested === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[SUPPORTED_PROTOCOL_VERSIONS.length - 1];
}
const out = (m) => process.stdout.write(JSON.stringify(Object.assign({ jsonrpc: "2.0" }, m)) + "\n");

async function handle(msg) {
  if (msg.id === undefined || msg.id === null) return;
  const id = msg.id;
  try {
    if (msg.method === "initialize") {
      out({ id, result: { protocolVersion: negotiateProtocolVersion(msg.params && msg.params.protocolVersion), capabilities: { tools: {} }, serverInfo: { name: "computer", version: "2.0.0" } } });
    } else if (msg.method === "tools/list") {
      out({ id, result: { tools: TOOLS } });
    } else if (msg.method === "tools/call") {
      const p = msg.params || {};
      try {
        out({ id, result: { content: await callTool(p.name, p.arguments || {}) } });
      } catch (e) {
        out({ id, result: { isError: true, content: [{ type: "text", text: (e.code ? e.code + ": " : "") + String(e.message || e) }] } });
      }
    } else if (msg.method === "ping") {
      out({ id, result: {} });
    } else {
      out({ id, error: { code: -32601, message: "method not found" } });
    }
  } catch (e) {
    out({ id, error: { code: -32000, message: String(e) } });
  }
}

let buf = "";
// Only serve stdio when executed as an MCP server; importing for tests must not hold stdin open.
if (require.main === module) process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    try { handle(JSON.parse(line)); } catch (e) {}
  }
});

module.exports = Object.assign(module.exports || {}, { negotiateProtocolVersion });
