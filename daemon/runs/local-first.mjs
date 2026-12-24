// Local-first agent runtime v1 (Gemini architecture, audited/adopted).
// Host control plane binds 127.0.0.1 only; sandbox runs Claude Code
// directly against Ollama's native Anthropic API (v0.14+ /v1/messages).
// NOTE: user's own claude-merc (PR #341, Anthropic<->OpenAI bridge) is a
// distinct optional path for non-Ollama models; krystianslowik/merc is a
// different opencode-dispatch plugin and is NOT assumed here.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { OLLAMA_CATALOG, catalogEntry, fitLevel } from "../../shared/ollama-catalog.mjs";

export const CONTROL_PLANE = { host: "127.0.0.1", port: 43110,
  routes: ["POST /v1/bootstrap", "POST /v1/runs", "POST /v1/runs/:id/resume",
    "POST /v1/approvals/:id", "GET /v1/runs/:id/events"] };
export const MIN_CONTEXT_TOKENS = 65536;
export const MCP_VERSIONS = ["2026-07-28", "2025-11-25"];

/**
 * Claude Code needs native tool calling and a >=64K window, so the auto
 * pick is drawn only from real catalog entries meeting both (the previous
 * hand-written tiers named models that do not exist in the catalog).
 * Largest fitting model wins; an installed model always beats a download.
 */
export function claudeCapableCatalog() {
  return OLLAMA_CATALOG.filter((e) => e.toolCalling === "native" && e.contextWindow >= MIN_CONTEXT_TOKENS);
}
export function pickModelTier({ vramGiB = 0, ramGiB = 0, unifiedMemory = false, installed = null } = {}) {
  const hardware = { ramGB: Number(ramGiB) || 0, vramGB: Number(vramGiB) || 0, unifiedMemory };
  const fitted = claudeCapableCatalog()
    .map((entry) => ({ entry, fit: fitLevel(entry, hardware) }))
    .filter((f) => f.fit !== "too-big")
    .sort((a, b) => (b.entry.paramsB * (/coder/.test(b.entry.family) ? 1.15 : 1)) - (a.entry.paramsB * (/coder/.test(a.entry.family) ? 1.15 : 1))); // coder-tuned wins ties for Claude Code
  const have = Array.isArray(installed) ? new Set(installed.map((m) => String(m).toLowerCase())) : null;
  // An already-downloaded model is the user's choice: use the largest
  // installed capable one even if it eats into the reserve (warned below),
  // rather than demanding a second multi-GB download.
  const installedAny = have
    ? claudeCapableCatalog().filter((e) => have.has(e.id)).sort((a, b) => b.paramsB - a.paramsB)[0]
    : null;
  const installedFit = installedAny ? { entry: installedAny, fit: fitLevel(installedAny, hardware) } : null;
  const top = installedFit || fitted[0] || null;
  const next = fitted.find((f) => f.entry.id !== top?.entry.id) || null;
  return {
    model: top?.entry.id || null,
    fallback: next?.entry.id || null,
    fit: top?.fit || "too-big",
    installed: top ? Boolean(have?.has(top.entry.id)) : false,
    downloadGB: top && !have?.has(top.entry.id) ? top.entry.sizeGB : 0,
    usableGiB: Math.max(hardware.vramGB, hardware.ramGB * 0.75),
    contextTokens: MIN_CONTEXT_TOKENS,
    warn: !top
      ? "no catalog model with native tools + 64K context fits this machine"
      : top.fit === "too-big"
        ? `${top.entry.id} is installed but tight for this machine's memory; expect swapping/slowness`
      : top.entry.paramsB < 6
        ? "small model: pause and prompt before pull"
        : null,
  };
}
export function ollamaVersionOk(version) {
  const m = String(version || "").match(/(\d+)\.(\d+)\.(\d+)/);
  if (!m) return false;
  const [maj, min] = [Number(m[1]), Number(m[2])];
  return maj > 0 || min >= 14;
}
const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|::1|\[::1\]|host\.docker\.internal)$/i;
/** Canonical Ollama host: https anywhere, http only on loopback (no creds/query). */
export function normalizeOllamaHost(host = "http://127.0.0.1:11434") {
  let url;
  try { url = new URL(String(host || "http://127.0.0.1:11434")); } catch { throw new Error("invalid Ollama host URL"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("Ollama host must be an http(s) origin without credentials, query, or fragment");
  }
  if (url.protocol === "http:" && !LOOPBACK.test(url.hostname)) {
    throw new Error("Ollama host must use https unless it is loopback");
  }
  return url.origin;
}
/**
 * Env for Claude Code -> Ollama direct (no bridge needed for Ollama).
 * OLLAMA_CONTEXT_LENGTH is only a server-start hint; the 64K window is
 * actually enforced by the derived num_ctx model from ensureContextModel().
 */
export function ollamaClaudeEnv({ host = "http://127.0.0.1:11434", model, version } = {}) {
  if (!model || model === "auto") throw new Error("resolved Ollama model required (auto must be resolved first)");
  if (version && !ollamaVersionOk(version)) throw new Error(`Ollama ${version} < 0.14: no native /v1/messages`);
  return { ANTHROPIC_BASE_URL: normalizeOllamaHost(host), ANTHROPIC_AUTH_TOKEN: "ollama",
    ANTHROPIC_MODEL: model, OLLAMA_CONTEXT_LENGTH: String(MIN_CONTEXT_TOKENS),
    OLLAMA_NO_CLOUD: "1" };
}
export function ollamaMode(env = process.env) {
  const model = String(env.WINKIT_OLLAMA_MODEL || "").trim();
  if (model === "auto" || env.WINKIT_OLLAMA_AUTO === "1") return "auto";
  return model ? "explicit" : "off";
}
async function ollamaJson(fetchFn, url, { method = "GET", body = null, timeoutMs = 4000 } = {}) {
  const res = await fetchFn(url, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON error body */ }
  if (!res.ok) throw new Error(json?.error || `Ollama ${method} ${new URL(url).pathname} -> ${res.status}`);
  return json;
}
/** Probe a local Ollama: version + installed model ids. Never throws. */
export async function probeOllama({ host, fetchFn = fetch } = {}) {
  let origin;
  try { origin = normalizeOllamaHost(host || "http://127.0.0.1:11434"); }
  catch (e) { return { online: false, host: null, error: String(e.message || e), models: [] }; }
  try {
    const [version, tags] = await Promise.all([
      ollamaJson(fetchFn, `${origin}/api/version`),
      ollamaJson(fetchFn, `${origin}/api/tags`),
    ]);
    const models = (tags?.models || []).map((m) => String(m?.name || m?.model || "")).filter(Boolean);
    return { online: true, host: origin, version: String(version?.version || ""), versionOk: ollamaVersionOk(version?.version), models };
  } catch (e) {
    return { online: false, host: origin, error: String(e?.message || e), models: [] };
  }
}
export function contextModelName(baseModel) {
  return `${String(baseModel).replace(/[^A-Za-z0-9._-]+/g, "-")}-winkit64k`;
}
/**
 * Enforce 64K server-side: derive `<base>-winkit64k` with num_ctx=65536 via
 * /api/create (idempotent; no weights copied). Falls back honestly to the
 * base model with contextVerified=false if creation is refused.
 */
export async function ensureContextModel({ host, baseModel, installed = [], fetchFn = fetch } = {}) {
  const origin = normalizeOllamaHost(host || "http://127.0.0.1:11434");
  const derived = contextModelName(baseModel);
  if (installed.some((m) => String(m).toLowerCase() === derived.toLowerCase())) {
    return { model: derived, contextVerified: true, created: false };
  }
  try {
    await ollamaJson(fetchFn, `${origin}/api/create`, {
      method: "POST", timeoutMs: 120_000,
      body: { model: derived, from: baseModel, parameters: { num_ctx: MIN_CONTEXT_TOKENS }, stream: false },
    });
    return { model: derived, contextVerified: true, created: true };
  } catch (e) {
    return { model: baseModel, contextVerified: false, created: false, warning: `64K derived model failed (${String(e?.message || e)}); using base model context` };
  }
}
/**
 * Resolve the Ollama lane for one Claude run. Auto = largest installed
 * catalog model that fits + native tools + 64K; if none is installed the
 * result names the one-click pull candidate instead of downloading GBs
 * silently. Explicit = the configured model, still 64K-derived.
 */
export async function resolveOllamaAuto({ env = process.env, fetchFn = fetch, ramGiB, vramGiB = 0, unifiedMemory = process.platform === "darwin" } = {}) {
  const mode = ollamaMode(env);
  if (mode === "off") return { ok: false, mode, error: "Ollama lane is off", nextStep: "Set WINKIT_OLLAMA_AUTO=1 (or WINKIT_OLLAMA_MODEL=auto / a model id) on the daemon." };
  const host = env.WINKIT_OLLAMA_HOST || env.WINKIT_OLLAMA_URL || "http://127.0.0.1:11434";
  const probe = await probeOllama({ host, fetchFn });
  if (!probe.online) return { ok: false, mode, error: `Ollama unreachable at ${probe.host || host}: ${probe.error}`, nextStep: "Install/start Ollama (ollama serve), then retry — or unset WINKIT_OLLAMA_AUTO to use your Claude subscription/key." };
  if (!probe.versionOk) return { ok: false, mode, error: `Ollama ${probe.version || "?"} < 0.14: no native /v1/messages`, nextStep: "Update Ollama to 0.14 or newer, then retry." };
  const ram = Number(ramGiB) || os.totalmem() / 1024 ** 3;
  let baseModel = mode === "explicit" ? String(env.WINKIT_OLLAMA_MODEL).trim() : null;
  let pick = null;
  if (!baseModel) {
    pick = pickModelTier({ ramGiB: ram, vramGiB, unifiedMemory, installed: probe.models });
    if (!pick.model) return { ok: false, mode, error: pick.warn, nextStep: "Use a free cloud key or a bigger machine; no 64K tool-capable local model fits." };
    if (!pick.installed) {
      return { ok: false, mode, needsPull: pick.model, downloadGB: pick.downloadGB, error: `${pick.model} fits this machine but is not downloaded yet (~${pick.downloadGB}GB)`, nextStep: `One-click pull: POST /claude/ollama/pull {"model":"${pick.model}"} (or ollama pull ${pick.model}), then retry.` };
    }
    baseModel = pick.model;
  } else if (!probe.models.some((m) => m.toLowerCase() === baseModel.toLowerCase())) {
    const entry = catalogEntry(baseModel);
    return { ok: false, mode, needsPull: baseModel, downloadGB: entry?.sizeGB || null, error: `${baseModel} is configured but not downloaded`, nextStep: `ollama pull ${baseModel}, then retry.` };
  }
  const ensured = await ensureContextModel({ host: probe.host, baseModel, installed: probe.models, fetchFn });
  return {
    ok: true, mode, host: probe.host, version: probe.version,
    baseModel, model: ensured.model, contextTokens: MIN_CONTEXT_TOKENS,
    contextVerified: ensured.contextVerified,
    warnings: [pick?.warn, ensured.warning].filter(Boolean),
    env: ollamaClaudeEnv({ host: probe.host, model: ensured.model, version: probe.version }),
  };
}
/** One-click pull, catalog ids only (never an arbitrary registry string). */
export async function pullOllamaModel({ host, model, fetchFn = fetch } = {}) {
  const entry = catalogEntry(model);
  if (!entry || entry.id !== String(model).toLowerCase() || entry.contextWindow < MIN_CONTEXT_TOKENS || entry.toolCalling !== "native") {
    throw new Error("model must be a catalog id with native tools + 64K context");
  }
  const origin = normalizeOllamaHost(host || "http://127.0.0.1:11434");
  await ollamaJson(fetchFn, `${origin}/api/pull`, { method: "POST", timeoutMs: 3_600_000, body: { model: entry.id, stream: false } });
  return { model: entry.id, downloadGB: entry.sizeGB };
}
/** Container/VM bootstrap plan; never auto-install license-trapped tools. */
export function containerPlan({ platform = process.platform, available = [], commercial = true } = {}) {
  const has = new Set(available);
  const plans = {
    linux: [["podman", "rootless Podman"], ["docker", "docker-ce"]],
    darwin: [["container", "apple/container microVM"], ["colima", "Colima vz+virtiofs"], ["podman", "Podman Desktop"]],
    win32: [["podman", "Podman Desktop/WSL2"], ["docker-wsl2", "Docker Engine in WSL2"]],
  };
  const warnings = [];
  if (has.has("orbstack")) warnings.push("OrbStack personal-only free: detect, never auto-install commercial");
  if (commercial && has.has("docker-desktop")) warnings.push("Docker Desktop free only <250 employees/$10M revenue");
  const pick = (plans[platform] || plans.linux).find(([k]) => has.has(k));
  return pick
    ? { runtime: pick[0], label: pick[1], isolation: "container-or-microvm", warnings }
    : { runtime: "native-sandbox", label: "OS sandbox fallback (bwrap/sandbox-exec/Job Objects)",
        isolation: "process-sandbox", warnings: [...warnings, "no container runtime found"] };
}
/** Which container runtimes exist on this machine (whichFn injected in tests). */
export function detectContainerRuntimes({ whichFn = () => null, platform = process.platform } = {}) {
  const bins = ["docker", "podman", "colima", "container", "orbstack"];
  const available = bins.filter((b) => whichFn(b));
  return { available, plan: containerPlan({ platform, available }) };
}
const T2 = /(delete|destroy|send|email|post|pay|purchase|transfer|deploy|publish|external|sudo|format)/i;
const T1 = /(write|edit|create|move|install|run|exec|commit)/i;
export function classifyRisk(action = {}) {
  const text = `${action.kind || ""} ${action.summary || ""}`;
  if (action.external || action.destructive || action.spend || T2.test(text)) return "T2";
  if (action.writesWorkspace || T1.test(text)) return "T1";
  return "T0"; // read-only: auto-allow
}
export function signApproval({ scope, expiresAt }, privateKey) {
  const payload = Buffer.from(JSON.stringify({ scope, expiresAt })).toString("base64url");
  const sig = crypto.sign(null, Buffer.from(payload), privateKey).toString("base64url");
  return `${payload}.${sig}`;
}
export function verifyApproval(token, publicKey, { scope, now = Date.now() } = {}) {
  try {
    const [payload, sig] = String(token).split(".");
    if (!crypto.verify(null, Buffer.from(payload), publicKey, Buffer.from(sig, "base64url"))) return false;
    const body = JSON.parse(Buffer.from(payload, "base64url").toString());
    return body.scope === scope && body.expiresAt > now;
  } catch { return false; }
}
/** Egress default-deny: only explicit allowlist hosts, never private. */
export function egressAllowed(url, allowlist = []) {
  let u; try { u = new URL(url); } catch { return false; }
  if (!/^https?:$/.test(u.protocol)) return false;
  const host = u.hostname.toLowerCase();
  if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|::1)/.test(host)) return false;
  return allowlist.some((h) => host === h || host.endsWith(`.${h}`));
}
export function mcpNegotiate(clientVersions = []) {
  return MCP_VERSIONS.find((v) => clientVersions.includes(v)) || null;
}
export function originAllowed(origin, allowed = []) {
  return !origin || allowed.includes(origin); // DNS-rebinding guard: else 403
}
/** SQLite/WAL checkpoint log: seq + idempotent keys, crash resume. */
export class CheckpointStore {
  constructor(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS checkpoints(run_id TEXT, seq INTEGER, idem TEXT UNIQUE, payload TEXT, PRIMARY KEY(run_id, seq))");
  }
  append(runId, idem, payload) {
    const row = this.db.prepare("SELECT COALESCE(MAX(seq),0)+1 AS seq FROM checkpoints WHERE run_id=?").get(runId);
    try {
      this.db.prepare("INSERT INTO checkpoints VALUES (?,?,?,?)").run(runId, row.seq, idem, JSON.stringify(payload));
      return { seq: row.seq, duplicate: false };
    } catch { return { seq: null, duplicate: true }; }
  }
  resume(runId, fromSeq = 0) {
    return this.db.prepare("SELECT seq,idem,payload FROM checkpoints WHERE run_id=? AND seq>? ORDER BY seq")
      .all(runId, fromSeq).map((r) => ({ seq: r.seq, idem: r.idem, payload: JSON.parse(r.payload) }));
  }
  close() { this.db.close(); }
}
export const CDP_PLAN = { browser: "cdp-use direct CDP + AX tree",
  rule: "untrusted DOM/AX text never enters host tool plane; privileged actions cross HITL gate" };

/** Fail-fast model preflight: never burn minutes on ECONNREFUSED. */
export async function preflightOllama({ host = "http://127.0.0.1:11434", model, fetchFn = fetch, timeoutMs = 3000 } = {}) {
  let base;
  try { base = normalizeOllamaHost(host); }
  catch (e) { return { ok: false, code: "OLLAMA_HOST_INVALID", error: String(e?.message || e) }; }
  let res;
  try {
    res = await fetchFn(`${base}/api/tags`, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    return { ok: false, code: "OLLAMA_UNREACHABLE", error: `Ollama unreachable at ${base} (${e?.cause?.code || e?.message || e}). Start it: OLLAMA_ORIGINS=https://winkit.live ollama serve — then retry.` };
  }
  if (!res.ok) return { ok: false, code: "OLLAMA_HTTP", error: `Ollama at ${base} answered HTTP ${res.status} on /api/tags` };
  let names = [];
  try { const j = await res.json(); names = (j.models || []).map((m) => m.name || m.model).filter(Boolean); } catch {}
  if (model && names.length && !names.some((n) => n === model || n.startsWith(model + ":"))) {
    return { ok: false, code: "OLLAMA_MODEL_MISSING", error: `Ollama model "${model}" not pulled. Available: ${names.slice(0, 8).join(", ")}. Pull it: ollama pull ${model}`, models: names };
  }
  return { ok: true, models: names };
}
