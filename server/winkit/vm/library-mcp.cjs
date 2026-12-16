#!/usr/bin/env node
// winkit-library meta-MCP: lets Claude Code discover the workspace library of tools, connectors,
// MCP servers and skills, and activate skills/library items for the CURRENT TASK only.
//
// Files (under /workspace/.winkit/library, written by the host daemon):
//   catalog.json    full library snapshot: { generatedAt, items: [{ id, kind, name, description, tags, server?, skill? }] }
//   pinned.json     user's pinned workspace defaults: { pinned: [ids] }  (never modified here)
//   ephemeral.json  task-scoped activations: { taskId, activated: [{ id, at }] }  (reset by the host when the task ends)
// Activated skills are materialized as /workspace/.claude/skills/winkit-<slug>/SKILL.md so Claude Code can load them,
// and their instructions are also returned inline so they apply immediately.
"use strict";
const fs = require("fs");
const path = require("path");

const WORKSPACE = process.env.WINKIT_WORKSPACE || "/workspace";
const LIB_DIR = path.join(WORKSPACE, ".winkit", "library");
const SKILLS_DIR = path.join(WORKSPACE, ".claude", "skills");
const KINDS = ["tool", "connector", "mcp", "skill"];

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}
const slug = (id) => String(id).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "item";

function loadCatalog() {
  const c = readJson(path.join(LIB_DIR, "catalog.json"), null);
  return c && Array.isArray(c.items) ? c : { generatedAt: null, items: [] };
}
function pinnedIds() {
  const p = readJson(path.join(LIB_DIR, "pinned.json"), null);
  return new Set(p && Array.isArray(p.pinned) ? p.pinned.map(String) : []);
}
function loadEphemeral() {
  const e = readJson(path.join(LIB_DIR, "ephemeral.json"), null);
  return e && Array.isArray(e.activated) ? e : { taskId: null, activated: [] };
}

function skillFile(item) {
  return path.join(SKILLS_DIR, "winkit-" + slug(item.id), "SKILL.md");
}

function summarize(item, pinned, active) {
  return {
    id: item.id,
    kind: item.kind,
    name: item.name || item.id,
    description: String(item.description || "").slice(0, 240),
    pinned: pinned.has(item.id),
    activeForTask: active.has(item.id),
    ...(item.server ? { mcpServer: item.server } : {}),
  };
}

function searchLibrary(args = {}) {
  const cat = loadCatalog();
  const pinned = pinnedIds();
  const active = new Set(loadEphemeral().activated.map((a) => a.id));
  const q = String(args.query || "").trim().toLowerCase();
  const kind = KINDS.includes(args.kind) ? args.kind : null;
  const terms = q.split(/\s+/).filter(Boolean);
  const scored = [];
  for (const item of cat.items) {
    if (kind && item.kind !== kind) continue;
    const hay = [item.id, item.name, item.description, ...(item.tags || [])].join(" ").toLowerCase();
    const score = terms.reduce((n, t) => n + (hay.includes(t) ? 1 : 0), 0);
    if (terms.length && !score) continue;
    scored.push({ score, item });
  }
  scored.sort((a, b) => b.score - a.score || String(a.item.name).localeCompare(String(b.item.name)));
  const limit = Math.max(1, Math.min(50, Number(args.limit) || 15));
  return {
    catalogGeneratedAt: cat.generatedAt,
    total: scored.length,
    results: scored.slice(0, limit).map(({ item }) => summarize(item, pinned, active)),
    hint: "Call activate_library_item with an id to use a skill or library item for this task only. Activations reset automatically when the task finishes.",
  };
}

function findItem(id) {
  const key = String(id || "").trim();
  const items = loadCatalog().items;
  return items.find((i) => i.id === key) || items.find((i) => String(i.name || "").toLowerCase() === key.toLowerCase()) || null;
}

function activateLibraryItem(args = {}) {
  const item = findItem(args.id);
  if (!item) throw new Error("unknown library item " + JSON.stringify(args.id) + "; use search_library first");
  const pinned = pinnedIds();
  const eph = loadEphemeral();
  if (!pinned.has(item.id) && !eph.activated.some((a) => a.id === item.id)) {
    eph.activated.push({ id: item.id, kind: item.kind, at: new Date().toISOString() });
    writeJson(path.join(LIB_DIR, "ephemeral.json"), eph);
  }
  const out = { activated: item.id, kind: item.kind, scope: pinned.has(item.id) ? "pinned workspace default" : "this task only (reset when the task finishes)" };
  if (item.kind === "skill") {
    const body = String(item.skill || item.instructions || item.description || "");
    const file = skillFile(item);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "---\nname: winkit-" + slug(item.id) + "\ndescription: " + String(item.description || item.name || item.id).replace(/\n/g, " ").slice(0, 200) + "\n---\n\n" + body + "\n");
    out.skillFile = file;
    out.instructions = body;
  } else if (item.server) {
    out.mcpServer = item.server;
    out.hint = "Use ToolSearch to load tools from the '" + item.server + "' MCP server if they are not already listed.";
  }
  return out;
}

function listActiveLibrary() {
  const pinned = pinnedIds();
  const eph = loadEphemeral();
  return { pinned: [...pinned], activeForTask: eph.activated.map((a) => a.id), taskId: eph.taskId };
}

const TOOLS = [
  { name: "search_library", description: "Search the workspace library of tools, connectors, MCP servers and skills available to you. Returns ids, kinds, descriptions, and whether each is pinned or active for this task.", inputSchema: { type: "object", properties: { query: { type: "string" }, kind: { type: "string", enum: KINDS }, limit: { type: "integer", minimum: 1, maximum: 50 } }, additionalProperties: false } },
  { name: "activate_library_item", description: "Activate a library item (usually a skill) for the current task only. Skills are written for Claude Code and their instructions are returned. Task activations reset when the task finishes; pinned defaults are untouched.", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false } },
  { name: "list_active_library", description: "List pinned workspace defaults and items activated for the current task.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
];

const SUPPORTED = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
const out = (m) => process.stdout.write(JSON.stringify(Object.assign({ jsonrpc: "2.0" }, m)) + "\n");
function handle(msg) {
  if (msg.id === undefined || msg.id === null) return;
  const id = msg.id;
  if (msg.method === "initialize") return out({ id, result: { protocolVersion: SUPPORTED.includes(msg.params && msg.params.protocolVersion) ? msg.params.protocolVersion : SUPPORTED[SUPPORTED.length - 1], capabilities: { tools: {} }, serverInfo: { name: "winkit-library", version: "1.0.0" } } });
  if (msg.method === "tools/list") return out({ id, result: { tools: TOOLS } });
  if (msg.method === "ping") return out({ id, result: {} });
  if (msg.method === "tools/call") {
    const p = msg.params || {};
    const a = p.arguments && typeof p.arguments === "object" ? p.arguments : {};
    try {
      let r;
      if (p.name === "search_library") r = searchLibrary(a);
      else if (p.name === "activate_library_item") r = activateLibraryItem(a);
      else if (p.name === "list_active_library") r = listActiveLibrary();
      else throw new Error("unknown tool " + p.name);
      return out({ id, result: { content: [{ type: "text", text: JSON.stringify(r) }] } });
    } catch (e) {
      return out({ id, result: { isError: true, content: [{ type: "text", text: String((e && e.message) || e) }] } });
    }
  }
  out({ id, error: { code: -32601, message: "method not found" } });
}
let buf = "";
if (require.main === module) process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line) { try { handle(JSON.parse(line)); } catch (e) {} }
  }
});
module.exports = { searchLibrary, activateLibraryItem, listActiveLibrary, TOOLS };
