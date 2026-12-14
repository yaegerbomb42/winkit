#!/usr/bin/env node
// Thin stdio MCP shim (docs/notes/04). Forwards computer tools to the persistent Python daemon
// over /run/winkit/vm.sock. Keeps the legacy "computer" tool so existing prompts keep working.
"use strict";
const net = require("net");

const SOCKET_PATH = process.env.WINKIT_VM_SOCK || "/run/winkit/vm.sock";

const COORD = "Normalized 0..1000 coordinate (resolution independent).";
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
    description: "Observe the Linux desktop (1280x800). Returns a WebP screenshot; som=true adds numbered AT-SPI2 Set-of-Marks overlay and a compact manifest like [12] push button \"Save\" (820,45).",
    inputSchema: {
      type: "object",
      properties: {
        som: { type: "boolean" },
        include_image: { type: "boolean" },
        include_ax_tree: { type: "boolean" },
        roi: { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, w: { type: "number" }, h: { type: "number" } } },
        quality: { type: "number" },
      },
    },
  },
  {
    name: "computer_act",
    description: "Run 1-8 desktop actions in one call, wait for the screen to settle, and verify with frame diffs (full_diff_pct, roi_diff_pct; VERIFY_WARN when nothing changed). Coordinates are 0..1000.",
    inputSchema: {
      type: "object",
      properties: {
        actions: { type: "array", items: ACTION_SCHEMA, minItems: 1, maxItems: 8 },
        verify: { type: "boolean" },
        return_som: { type: "boolean" },
        include_image: { type: "boolean" },
      },
      required: ["actions"],
    },
  },
  {
    name: "computer",
    description: "Legacy single desktop action. Coordinates are 0..1000 normalized. Prefer computer_act for sequences.",
    inputSchema: ACTION_SCHEMA,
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

function toContent(result) {
  const image = result.image;
  const meta = Object.assign({}, result);
  delete meta.image;
  const content = [{ type: "text", text: JSON.stringify(meta) }];
  if (image && image.data) content.push({ type: "image", data: image.data, mimeType: image.mimeType || "image/webp" });
  return content;
}

async function callTool(name, args) {
  if (name === "computer_observe") return toContent(await callDaemon("observe", args));
  if (name === "computer_act") return toContent(await callDaemon("act", Object.assign({ actions: [] }, args)));
  if (name === "computer") {
    if (args.action === "screenshot" || !args.action) return toContent(await callDaemon("observe", {}));
    return toContent(await callDaemon("act", { actions: [args] }));
  }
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
