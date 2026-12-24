// Custom computer control adapters. Winkit owns loop/policy/verify;
// external drivers are optional, license-checked, never copied proprietary.
// OpenAI CUA/Operator: proprietary. Cua Driver MIT (Spaces FSL, cua-som
// AGPL excluded). Browser Use MIT library, cloud paid separate.
//
// Grounding order is AX > DOM > CDP > screenshot-vision. Sources are merged
// (not winner-take-all): a DOM-only button still grounds when AX is present
// but empty for it, while a duplicate seen by both AX and DOM keeps the AX
// identity and records DOM as corroboration.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

export const COMPUTER_ADAPTERS = Object.freeze([
  { id: "winkit-native", license: "MIT (Winkit)", kind: "computer+browser", capabilities: ["screenshot", "ax", "dom", "cdp", "ground", "act", "verify", "takeover"] },
  { id: "cua-driver", license: "MIT", source: "https://github.com/trycua/cua", binary: "cua-driver", mcpArgs: ["mcp"], capabilities: ["screenshot", "ax", "act", "browser"], excluded: ["Cua Spaces FSL-1.1-MIT", "cua-som AGPL-3.0"] },
  { id: "browser-use", license: "MIT", source: "https://github.com/browser-use/browser-use", binary: "browser-use", mcpArgs: ["mcp"], capabilities: ["dom", "cdp", "browser"], note: "pin exact version; cloud paid separate" },
  { id: "openai-cua", license: "proprietary", source: "https://openai.com/index/computer-using-agent/", capabilities: ["paid-api-only"], note: "do not copy" },
]);

/** Real PATH lookup (executable bit), no shell. Binary names only. */
export function whichOnPath(binary, env = process.env) {
  const name = String(binary || "");
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return null;
  for (const dir of String(env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* keep searching PATH */ }
  }
  return null;
}

export function detectAdapters({ which = whichOnPath } = {}) {
  return COMPUTER_ADAPTERS.map((a) => {
    const found = a.binary ? which(a.binary) : null;
    return { ...a, path: found, available: a.binary ? Boolean(found) : a.id === "winkit-native" };
  });
}

/** Client-safe adapter view: no local filesystem paths. */
export function publicAdapters(adapters = detectAdapters()) {
  return adapters.map((a) => ({
    id: a.id, license: a.license, kind: a.kind || null,
    capabilities: a.capabilities, available: !!a.available,
    ...(a.excluded ? { excluded: a.excluded } : {}),
    ...(a.note ? { note: a.note } : {}),
  }));
}

const LICENSE_OK = /^MIT\b/i;

/**
 * Pick an adapter for a capability. Proprietary/excluded components are
 * never selected. Native wins by default; an external driver is chosen
 * only when explicitly preferred AND detected available — presence on
 * PATH alone never silently reroutes computer control.
 */
export function selectAdapter(adapters = detectAdapters(), { capability = "act", prefer = null } = {}) {
  const usable = adapters.filter((a) => a.available && LICENSE_OK.test(a.license || "")
    && (a.capabilities || []).includes(capability));
  if (prefer) {
    const wanted = usable.find((a) => a.id === prefer);
    if (wanted) return { adapter: wanted, reason: "preferred" };
    return { adapter: usable.find((a) => a.id === "winkit-native") || null, reason: `preferred ${prefer} unavailable or license-blocked; native fallback` };
  }
  return { adapter: usable.find((a) => a.id === "winkit-native") || usable[0] || null, reason: "native default" };
}

export function claudeMcpConfig(adapters = detectAdapters()) {
  const mcpServers = {};
  for (const a of adapters) {
    if (a.available && a.mcpArgs && LICENSE_OK.test(a.license || "")) {
      mcpServers[a.id] = { command: a.path || a.binary, args: a.mcpArgs };
    }
  }
  return { mcpServers };
}

/**
 * Minimal MCP stdio client for external drivers (cua-driver mcp,
 * browser-use mcp). Winkit does not assume tool names: probe() lists the
 * driver's real tools and callTool refuses names the driver did not
 * advertise. Bounded lines, per-call timeout, child killed on close.
 */
export function createMcpAdapter({ id = "mcp", command, args = [], spawnImpl = spawn, timeoutMs = 10_000, maxLineBytes = 1024 * 1024 } = {}) {
  if (!command) throw new Error("createMcpAdapter needs command");
  let child = null;
  let seq = 0;
  let buffer = "";
  let tools = null;
  const pending = new Map();

  const failAll = (err) => {
    for (const [, p] of pending) { clearTimeout(p.timer); p.reject(err); }
    pending.clear();
  };

  function ensureChild() {
    if (child) return child;
    child = spawnImpl(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    child.stdout.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (buffer.length > maxLineBytes && !buffer.includes("\n")) {
        failAll(new Error(`${id}: MCP line exceeds ${maxLineBytes} bytes`));
        close();
        return;
      }
      let i;
      while ((i = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, i).trim();
        buffer = buffer.slice(i + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        const p = pending.get(msg.id);
        if (!p) continue;
        pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(`${id}: ${msg.error.message || "MCP error"}`));
        else p.resolve(msg.result || {});
      }
    });
    child.on("error", (e) => failAll(new Error(`${id}: spawn failed: ${e.message}`)));
    child.on("close", () => { child = null; tools = null; failAll(new Error(`${id}: MCP process exited`)); });
    child.stderr?.on("data", () => {}); // driver logs never enter tool results
    return child;
  }

  function rpc(method, params = {}) {
    const c = ensureChild();
    const rpcId = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(rpcId);
        reject(new Error(`${id}: MCP ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      pending.set(rpcId, { resolve, reject, timer });
      c.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: rpcId, method, params }) + "\n");
    });
  }

  function notify(method, params = {}) {
    ensureChild().stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }

  async function probe() {
    const init = await rpc("initialize", {
      protocolVersion: "2024-11-05", capabilities: {},
      clientInfo: { name: "winkit", version: "1.0.0" },
    });
    notify("notifications/initialized");
    const listed = await rpc("tools/list");
    tools = (listed.tools || []).map((t) => ({ name: t.name, description: String(t.description || "").slice(0, 200) }));
    return { id, ok: tools.length > 0, server: init.serverInfo?.name || null, tools };
  }

  async function callTool(name, toolArgs = {}) {
    if (!tools) await probe();
    if (!tools.some((t) => t.name === name)) {
      return { ok: false, code: "TOOL_NOT_ADVERTISED", tool: name, advertised: tools.map((t) => t.name) };
    }
    const result = await rpc("tools/call", { name, arguments: toolArgs });
    return { ok: !result.isError, code: result.isError ? "TOOL_ERROR" : "OK", tool: name, result };
  }

  function close() {
    if (!child) return;
    const c = child;
    child = null;
    tools = null;
    try { c.stdin.end(); } catch { /* already closed */ }
    try { c.kill("SIGTERM"); } catch { /* already exited */ }
  }

  return { id, probe, callTool, close, get tools() { return tools; } };
}

export const GROUNDING_SOURCES = Object.freeze([
  { id: "ax", rank: 4, confidence: 0.95 },
  { id: "dom", rank: 3, confidence: 0.9 },
  { id: "cdp", rank: 2, confidence: 0.85 },
  { id: "screenshot-vision", rank: 1, confidence: 0.6 },
]);

function bboxOf(el) {
  const b = el?.bbox || el?.bounds || null;
  if (Array.isArray(b) && b.length >= 4) return { x: +b[0] || 0, y: +b[1] || 0, width: +b[2] || 0, height: +b[3] || 0 };
  if (b && typeof b === "object") {
    return { x: +b.x || 0, y: +b.y || 0, width: +(b.width ?? b.w) || 0, height: +(b.height ?? b.h) || 0 };
  }
  return null;
}

function iou(a, b) {
  if (!a || !b) return 0;
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width), y1 = Math.min(a.y + a.height, b.y + b.height);
  if (x1 <= x0 || y1 <= y0) return 0;
  const inter = (x1 - x0) * (y1 - y0);
  return inter / (a.width * a.height + b.width * b.height - inter || 1);
}

const normLabel = (s) => String(s || "").normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
const SENSITIVE = /\b(password|passwd|passcode|pin|secret|token|api[- ]?key|ssn|credit card|card number|cvv|otp|one[- ]?time code)\b/i;

/**
 * Merge AX/DOM/CDP/vision element lists into one ranked grounding set.
 * Duplicates (same label+role, overlapping bbox) collapse to the
 * highest-ranked source with the rest recorded as corroboration, which
 * raises confidence slightly but never above the top source's ceiling+0.04.
 */
export function mergeGrounding(obs = {}, { maxElements = 120 } = {}) {
  const lists = {
    ax: obs.ax || [], dom: obs.dom || [], cdp: obs.cdp || [],
    "screenshot-vision": obs.vision || obs.screenshotVision || [],
  };
  const merged = [];
  const present = [];
  for (const src of GROUNDING_SOURCES) {
    const list = Array.isArray(lists[src.id]) ? lists[src.id] : [];
    if (list.length) present.push(src.id);
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      const label = String(raw.label || raw.text || raw.name || "").slice(0, 300);
      const role = String(raw.role || raw.tag || "unknown").toLowerCase();
      const bbox = bboxOf(raw);
      const el = {
        ...raw, label, role, bbox,
        id: raw.id || raw.ref || null,
        source: src.id, sources: [src.id], rank: src.rank,
        confidence: Math.min(
          typeof raw.confidence === "number" ? raw.confidence : src.confidence, src.confidence),
        sensitive: raw.sensitive === true || SENSITIVE.test(label)
          || String(raw.inputType || raw.type || "").toLowerCase() === "password",
      };
      const dupe = merged.find((m) => normLabel(m.label) === normLabel(label)
        && m.role === role && (iou(m.bbox, bbox) > 0.5 || (!m.bbox && !bbox)));
      if (dupe) {
        if (!dupe.sources.includes(src.id)) dupe.sources.push(src.id);
        dupe.confidence = Math.min(0.99, dupe.confidence + 0.02);
        if (!dupe.bbox && bbox) dupe.bbox = bbox;
        continue;
      }
      merged.push(el);
    }
  }
  merged.sort((a, b) => b.rank - a.rank || b.confidence - a.confidence);
  const best = present[0] || (obs.screenshot ? "screenshot-vision" : "none");
  return {
    source: best,
    sourcesPresent: present,
    elements: merged.slice(0, maxElements),
    truncated: Math.max(0, merged.length - maxElements),
    confidence: GROUNDING_SOURCES.find((s) => s.id === best)?.confidence || 0,
    // Screenshot-only grounding must clear a higher bar before acting.
    minActScore: best === "screenshot-vision" ? 0.75 : 0.6,
  };
}

export function groundingPriority(obs = {}) {
  const merged = mergeGrounding(obs);
  return { source: merged.source, elements: merged.elements, confidence: merged.confidence };
}

const ACTION_TYPES = ["click", "type", "key", "scroll", "drag", "wait", "screenshot"];
const MAX_TYPE_CHARS = 4000;

function validPoint(p) {
  return p && Number.isFinite(p.x) && Number.isFinite(p.y)
    && p.x >= 0 && p.y >= 0 && p.x <= 10000 && p.y <= 10000;
}

export function normalizeAction(a = {}) {
  const type = String(a.type || "").toLowerCase();
  if (!ACTION_TYPES.includes(type)) return { ok: false, reason: `unsupported action ${type}` };
  if (type === "click" && !a.elementId && !validPoint(a.point)) {
    return { ok: false, reason: "click needs grounded point/elementId" };
  }
  if (type === "drag" && !(validPoint(a.from) && validPoint(a.to))) {
    return { ok: false, reason: "drag needs from/to points" };
  }
  if (type === "type" && (typeof a.text !== "string" || !a.text)) {
    return { ok: false, reason: "type needs text" };
  }
  if (type === "type" && a.text.length > MAX_TYPE_CHARS) {
    return { ok: false, reason: `type text exceeds ${MAX_TYPE_CHARS} chars` };
  }
  if (type === "key" && !String(a.key || "").trim()) return { ok: false, reason: "key needs a key name" };
  if (type === "scroll" && !Number.isFinite(a.deltaY ?? a.amount)) {
    return { ok: false, reason: "scroll needs deltaY" };
  }
  return {
    ok: true,
    action: {
      type,
      point: validPoint(a.point) ? { x: a.point.x, y: a.point.y } : null,
      from: validPoint(a.from) ? { x: a.from.x, y: a.from.y } : null,
      to: validPoint(a.to) ? { x: a.to.x, y: a.to.y } : null,
      elementId: a.elementId || null,
      text: type === "type" ? a.text : null,
      key: type === "key" ? String(a.key).slice(0, 64) : null,
      deltaY: type === "scroll" ? Math.max(-10000, Math.min(10000, a.deltaY ?? a.amount)) : null,
      verify: a.verify || { screenshotChanged: true },
    },
  };
}

export function powerOnboarding({ ollama = null, vmRuntime = null, hasKey = false, paired = false } = {}) {
  const steps = [
    ollama?.models?.length
      ? { id: "ollama", state: "ready", detail: `Local Ollama ${ollama.models[0]} ready, no key` }
      : { id: "ollama", state: "one-click", detail: "Install/start Ollama, auto-pull hardware model, 64K context" },
    vmRuntime
      ? { id: "vm", state: "ready", detail: `${vmRuntime} detected, start local VM` }
      : { id: "vm", state: "one-click", detail: "Install Podman/Colima/WSL2 runtime, start isolated workspace" },
    hasKey
      ? { id: "key", state: "ready", detail: "Key saved locally only" }
      : { id: "key", state: "optional", detail: "Paste free/paid key, stored browser/daemon vault 0600, never VPS" },
    paired
      ? { id: "pair", state: "ready", detail: "Daemon paired" }
      : { id: "pair", state: "one-click", detail: "Pair local daemon with winkit.live" },
  ];
  const next = steps.find((s) => s.state !== "ready" && s.state !== "optional") || null;
  return { ready: !next, steps, next };
}

export function takeoverState(owner = "agent") {
  return {
    owner,
    agentInput: owner === "agent",
    userInput: owner === "user",
    resumeRequiresReobserve: owner === "user",
  };
}

/**
 * Takeover transitions: user takeover suspends agent input immediately;
 * resume does not restore it until a fresh observation proves the agent
 * sees the desktop the human left behind.
 */
export function transitionTakeover(state, event) {
  const cur = state || takeoverState("agent");
  if (event === "takeover") return { ...takeoverState("user"), needsReobserve: true };
  if (event === "resume") {
    return { owner: "agent", agentInput: false, userInput: false, resumeRequiresReobserve: true, needsReobserve: true };
  }
  if (event === "observed" && cur.owner === "agent" && cur.needsReobserve) {
    return { ...takeoverState("agent"), needsReobserve: false };
  }
  return cur;
}
