// Local-first agent runtime v1 (Gemini architecture, audited/adopted).
// Host control plane binds 127.0.0.1 only; sandbox runs Claude Code
// directly against Ollama's native Anthropic API (v0.14+ /v1/messages).
// NOTE: user's own claude-merc (PR #341, Anthropic<->OpenAI bridge) is a
// distinct optional path for non-Ollama models; krystianslowik/merc is a
// different opencode-dispatch plugin and is NOT assumed here.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const CONTROL_PLANE = { host: "127.0.0.1", port: 43110,
  routes: ["POST /v1/bootstrap", "POST /v1/runs", "POST /v1/runs/:id/resume",
    "POST /v1/approvals/:id", "GET /v1/runs/:id/events"] };
export const MIN_CONTEXT_TOKENS = 65536;
export const MCP_VERSIONS = ["2026-07-28", "2025-11-25"];

export const MODEL_TIERS = [
  { minGiB: 64, model: "qwen3-coder-next", fallback: "qwen3.6:35b-coding" },
  { minGiB: 32, model: "qwen3.6:35b-coding", fallback: "qwen3.8:27b" },
  { minGiB: 24, model: "qwen3.8:27b", fallback: "qwen3.5:9b" },
  { minGiB: 12, model: "qwen3.5:9b", fallback: "qwen3.5:4b" },
  { minGiB: 0, model: "qwen3.5:4b", fallback: null },
];
export function pickModelTier({ vramGiB = 0, ramGiB = 0 } = {}) {
  const gib = Math.max(Number(vramGiB) || 0, (Number(ramGiB) || 0) * 0.75);
  const tier = MODEL_TIERS.find((t) => gib >= t.minGiB);
  return { ...tier, usableGiB: gib, contextTokens: MIN_CONTEXT_TOKENS,
    warn: gib < 8 ? "low memory: pause and prompt before pull" : null };
}
export function ollamaVersionOk(version) {
  const m = String(version || "").match(/(\d+)\.(\d+)\.(\d+)/);
  if (!m) return false;
  const [maj, min] = [Number(m[1]), Number(m[2])];
  return maj > 0 || min >= 14;
}
/** Env for Claude Code -> Ollama direct (no bridge needed for Ollama). */
export function ollamaClaudeEnv({ host = "http://127.0.0.1:11434", model, version } = {}) {
  if (!model) throw new Error("model required");
  if (version && !ollamaVersionOk(version)) throw new Error(`Ollama ${version} < 0.14: no native /v1/messages`);
  return { ANTHROPIC_BASE_URL: host, ANTHROPIC_AUTH_TOKEN: "ollama",
    ANTHROPIC_MODEL: model, OLLAMA_CONTEXT_LENGTH: String(MIN_CONTEXT_TOKENS),
    OLLAMA_NO_CLOUD: "1" };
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
  const base = String(host).replace(/\/+$/, "");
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
