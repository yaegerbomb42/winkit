#!/usr/bin/env node
// winkit-models meta-MCP: lets Claude Code inspect the live provider/model pool and switch models
// or add a provider key mid-trajectory when routing runs in "auto" (agent-managed) mode.
//
// Files (under /workspace/.winkit, written by the host daemon):
//   models.json         secret-free snapshot: { strategy, agentManaged, agentOverride, activeRoute,
//                       providers: [{ profileId, label, providerId, protocol, enabled, models: [{ id, active, status, latencyMs, cooldownUntil }] }] }
//   model-command.json  one-shot command queue consumed by the host gateway on the next request:
//                       { action: "switch", profileId, model } or
//                       { action: "set_key", profileId?, providerId?, baseUrl?, protocol?, authScheme?, model?, label?, apiKey }
"use strict";
const fs = require("fs");
const path = require("path");

const WORKSPACE = process.env.WINKIT_WORKSPACE || "/workspace";
const RUNTIME_DIR = path.join(WORKSPACE, ".winkit");
const MODELS_FILE = path.join(RUNTIME_DIR, "models.json");
const COMMAND_FILE = path.join(RUNTIME_DIR, "model-command.json");

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function loadState() {
  const s = readJson(MODELS_FILE, null);
  return s && typeof s === "object" ? s : { version: 1, providers: [], strategy: null, agentManaged: false };
}

function listModels(args = {}) {
  const state = loadState();
  const profileId = args.profileId ? String(args.profileId) : null;
  const onlyActive = args.onlyActive === true;
  const providers = (state.providers || [])
    .filter((p) => !profileId || p.profileId === profileId)
    .map((p) => ({
      profileId: p.profileId,
      label: p.label,
      providerId: p.providerId,
      protocol: p.protocol,
      enabled: p.enabled !== false,
      models: (p.models || [])
        .filter((m) => !onlyActive || m.active !== false)
        .map((m) => ({ id: m.id, active: m.active !== false, status: m.status || "unknown", latencyMs: m.latencyMs || null, cooldownUntil: m.cooldownUntil || 0 })),
    }));
  return {
    strategy: state.strategy,
    agentManaged: !!state.agentManaged,
    agentOverride: state.agentOverride || null,
    activeRoute: state.activeRoute || null,
    providers,
    hint: state.agentManaged
      ? "You may call switch_model to change the model for the next turn, or set_provider_key to add/update a provider credential in the host vault."
      : "Routing is user-managed in this run; model switching is disabled.",
  };
}

function assertAgentManaged() {
  const state = loadState();
  if (!state.agentManaged) throw new Error("routing is not agent-managed (strategy is " + (state.strategy || "unset") + "); ask the user to select Auto / Agent-managed");
  return state;
}

function switchModel(args = {}) {
  assertAgentManaged();
  const state = loadState();
  const profileId = String(args.profileId || "").trim();
  if (!profileId) throw new Error("profileId is required; call list_models to see provider profile ids");
  const provider = (state.providers || []).find((p) => p.profileId === profileId);
  if (!provider) throw new Error("unknown profileId " + profileId + "; call list_models first");
  const model = String(args.model || provider.models[0]?.id || "").trim();
  if (!model) throw new Error("model is required");
  writeJson(COMMAND_FILE, { action: "switch", profileId, model, reason: String(args.reason || "").slice(0, 500), at: new Date().toISOString() });
  return { queued: true, profileId, model, appliesTo: "the next model request", note: "The host gateway applies this command and refreshes models.json." };
}

function setProviderKey(args = {}) {
  assertAgentManaged();
  const apiKey = String(args.apiKey || "").trim();
  if (apiKey.length < 8) throw new Error("apiKey looks too short");
  if (apiKey.length > 4000) throw new Error("apiKey is too long");
  const cmd = {
    action: "set_key",
    apiKey,
    profileId: args.profileId ? String(args.profileId) : undefined,
    providerId: args.providerId ? String(args.providerId).slice(0, 40) : undefined,
    baseUrl: args.baseUrl ? String(args.baseUrl).slice(0, 500) : undefined,
    protocol: args.protocol ? String(args.protocol) : undefined,
    authScheme: args.authScheme ? String(args.authScheme) : undefined,
    model: args.model ? String(args.model).slice(0, 200) : undefined,
    label: args.label ? String(args.label).slice(0, 80) : undefined,
    at: new Date().toISOString(),
  };
  writeJson(COMMAND_FILE, cmd);
  return { queued: true, profileId: cmd.profileId || "(new profile)", providerId: cmd.providerId || "(existing)", appliesTo: "the next model request", note: "The key was queued for the host vault; it is consumed and deleted by the gateway. Never echo it back." };
}

const TOOLS = [
  {
    name: "list_models",
    description: "List configured providers and their models with live status, latency and cooldown, plus the current routing strategy and active route. Use this before switching models.",
    inputSchema: { type: "object", properties: { profileId: { type: "string" }, onlyActive: { type: "boolean" } }, additionalProperties: false },
  },
  {
    name: "switch_model",
    description: "Switch the model for the next turn (agent-managed routing only). Pick a profileId/model from list_models. Takes effect on the next model request; the current response finishes normally.",
    inputSchema: { type: "object", properties: { profileId: { type: "string" }, model: { type: "string" }, reason: { type: "string" } }, required: ["profileId"], additionalProperties: false },
  },
  {
    name: "set_provider_key",
    description: "Add or update a provider API key in the host SecretVault (agent-managed routing only, and only when the user gave you the key). Pass an existing profileId or a baseUrl+providerId for a new provider. Never repeat the key in your reply.",
    inputSchema: {
      type: "object",
      properties: {
        profileId: { type: "string" },
        providerId: { type: "string" },
        baseUrl: { type: "string" },
        protocol: { type: "string", enum: ["anthropic", "openai-chat", "openai-responses", "gemini-native"] },
        authScheme: { type: "string", enum: ["bearer", "header", "query", "none"] },
        model: { type: "string" },
        label: { type: "string" },
        apiKey: { type: "string" },
      },
      required: ["apiKey"],
      additionalProperties: false,
    },
  },
];

const SUPPORTED = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
const out = (m) => process.stdout.write(JSON.stringify(Object.assign({ jsonrpc: "2.0" }, m)) + "\n");
function handle(msg) {
  if (msg.id === undefined || msg.id === null) return;
  const id = msg.id;
  if (msg.method === "initialize") return out({ id, result: { protocolVersion: SUPPORTED.includes(msg.params && msg.params.protocolVersion) ? msg.params.protocolVersion : SUPPORTED[SUPPORTED.length - 1], capabilities: { tools: {} }, serverInfo: { name: "winkit-models", version: "1.0.0" } } });
  if (msg.method === "tools/list") return out({ id, result: { tools: TOOLS } });
  if (msg.method === "ping") return out({ id, result: {} });
  if (msg.method === "tools/call") {
    const p = msg.params || {};
    const a = p.arguments && typeof p.arguments === "object" ? p.arguments : {};
    try {
      let r;
      if (p.name === "list_models") r = listModels(a);
      else if (p.name === "switch_model") r = switchModel(a);
      else if (p.name === "set_provider_key") r = setProviderKey(a);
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

module.exports = { listModels, switchModel, setProviderKey, handle, TOOLS, MODELS_FILE, COMMAND_FILE };
