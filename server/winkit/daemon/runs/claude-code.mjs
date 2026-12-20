// Claude Code engine adapter — Winkit custom UI/telemetry, Claude Code does
// the work. Local-powered: the CLI runs on the user's own machine (paired
// daemon) inside that user's persistent workspace; the VPS only relays and
// persists session metadata + telemetry journal (no nested KVM on the VPS,
// so the "VM" is a local container/VM on user hardware — labeled honestly).
//
// Stream contract: `claude -p <prompt> --output-format stream-json --verbose`
// emits NDJSON: system/init (session_id), assistant (content blocks incl.
// tool_use), user (tool_result), result (usage, total_cost_usd, duration).
// Every event is normalized into a Winkit telemetry record so the custom
// trajectory UI renders tool calls, files, commands, tokens, time and cost
// without knowing Claude Code's wire format.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ollamaClaudeEnv, ollamaMode, probeOllama, resolveOllamaAuto, pullOllamaModel, claudeCapableCatalog } from "./local-first.mjs";
import { createClaudeEngineAdapter } from "./claude-engine-adapters.mjs";

/** Local-first: WINKIT_OLLAMA_MODEL set => Claude Code direct to Ollama
 * native /v1/messages (64K ctx). Else env as-is (claude-merc launcher etc). */
export function effectiveClaudeEnv(env = process.env) {
  if (!env.WINKIT_OLLAMA_MODEL) return env;
  if (env.WINKIT_OLLAMA_MODEL === "auto") {
    throw new Error("WINKIT_OLLAMA_MODEL=auto must be resolved via resolveOllamaAuto before spawn");
  }
  return { ...env, ...ollamaClaudeEnv({ model: env.WINKIT_OLLAMA_MODEL,
    host: env.WINKIT_OLLAMA_HOST || env.WINKIT_OLLAMA_URL || undefined, version: env.WINKIT_OLLAMA_VERSION }) };
}
import { normalizeRunConfig, runConfigPrompt, OVERSIGHT_MS } from "./run-config.mjs";

export const CLAUDE_TELEMETRY_CAP = 2000;

const FILE_TOOLS = new Set(["Read", "Write", "Edit", "MultiEdit", "NotebookEdit"]);
const COMMAND_TOOLS = new Set(["Bash", "BashOutput", "KillShell"]);

function str(v, cap = 400) {
  return typeof v === "string" ? v.slice(0, cap) : "";
}


function toolKind(name) {
  if (COMMAND_TOOLS.has(name)) return "command";
  if (FILE_TOOLS.has(name)) return "file";
  return "tool";
}
function blockTelemetry(block, base) {
  if (block?.type === "text" && block.text) return [{ ...base, kind: "message", text: str(block.text, 2000) }];
  if (block?.type === "thinking" && block.thinking) return [{ ...base, kind: "thinking", text: str(block.thinking, 1000) }];
  if (block?.type !== "tool_use") return [];
  const name = str(block.name, 64), input = block.input || {};
  return [{ ...base, kind: toolKind(name), tool: name, toolUseId: str(block.id, 128),
    file: str(input.file_path || input.notebook_path || "", 512) || undefined,
    command: str(input.command || "", 1000) || undefined,
    summary: str(input.description || input.pattern || input.query || input.url || "", 300) || undefined }];
}
function assistantTelemetry(ev, base) {
  const out = [];
  for (const block of ev.message.content || []) out.push(...blockTelemetry(block, base));
  const usage = ev.message.usage || {};
  if (usage.input_tokens || usage.output_tokens) out.push({ ...base, kind: "usage", inputTokens: usage.input_tokens || 0, outputTokens: usage.output_tokens || 0, cacheReadTokens: usage.cache_read_input_tokens || 0, cacheCreationTokens: usage.cache_creation_input_tokens || 0 });
  return out;
}
function userTelemetry(ev, base) {
  const out = [];
  for (const block of ev.message.content || []) {
    if (block?.type !== "tool_result") continue;
    const text = Array.isArray(block.content) ? block.content.map((c) => c?.text || "").join("") : str(block.content, 2000);
    out.push({ ...base, kind: "tool-result", toolUseId: str(block.tool_use_id, 128), ok: !block.is_error, text: str(text, 2000) });
  }
  return out;
}
function resultTelemetry(ev, base) {
  const usage = ev.usage || {};
  return [{ ...base, kind: "result", ok: ev.subtype === "success" && !ev.is_error,
    sessionId: str(ev.session_id, 128), text: str(ev.result, 4000),
    costUsd: typeof ev.total_cost_usd === "number" ? ev.total_cost_usd : null,
    durationMs: ev.duration_ms ?? null, numTurns: ev.num_turns ?? null,
    inputTokens: usage.input_tokens || 0, outputTokens: usage.output_tokens || 0 }];
}

function signalTask(child, signal) {
  try {
    if (process.platform !== "win32" && child.pid) {
      process.kill(-child.pid, signal);
      return;
    }
  } catch {}
  try { child.kill(signal); } catch {}
}

/** Normalize one Claude Code stream-json event into telemetry records. */
export function telemetryFromClaudeEvent(ev, { at = Date.now(), elapsedMs = 0, engine = "claude-code" } = {}) {
  if (!ev || typeof ev !== "object") return [];
  const base = { at, elapsedMs, engine };
  if (ev.type === "system" && ev.subtype === "init") {
    return [{ ...base, kind: "session", sessionId: str(ev.session_id, 128), model: str(ev.model, 128), cwd: str(ev.cwd, 512), tools: Array.isArray(ev.tools) ? ev.tools.length : 0 }];
  }
  if (ev.type === "assistant" && ev.message) return assistantTelemetry(ev, base);
  if (ev.type === "user" && ev.message) return userTelemetry(ev, base);
  if (ev.type === "result") return resultTelemetry(ev, base);
  return [];
}

/** Roll telemetry records into the HUD totals the custom UI displays. */
export function summarizeTelemetry(records) {
  const s = { toolCalls: 0, commands: 0, filesTouched: new Set(), inputTokens: 0, outputTokens: 0, costUsd: null, elapsedMs: 0, outcome: null };
  for (const r of records) {
    if (r.kind === "tool" || r.kind === "command" || r.kind === "file") s.toolCalls += 1;
    if (r.kind === "command") s.commands += 1;
    if (r.file) s.filesTouched.add(r.file);
    if (r.kind === "result") {
      s.inputTokens = r.inputTokens || s.inputTokens;
      s.outputTokens = r.outputTokens || s.outputTokens;
      s.costUsd = r.costUsd;
      s.outcome = r.ok ? "done" : "failed";
    }
    s.elapsedMs = Math.max(s.elapsedMs, r.elapsedMs || 0);
  }
  return { ...s, filesTouched: [...s.filesTouched] };
}

/**
 * Per-user persistent session: workspace + Claude session id + telemetry
 * journal on disk (atomic write). This is what "persists through the VPS"
 * means: the relay stores this record + journal so any paired machine can
 * resume the same session; execution itself is local-powered.
 */
export class UserSessionStore {
  constructor(dir) { this.dir = dir; }
  fileFor(userId) {
    const key = crypto.createHash("sha256").update(String(userId)).digest("hex").slice(0, 32);
    return path.join(this.dir, `${key}.json`);
  }
  load(userId) {
    try {
      const raw = JSON.parse(fs.readFileSync(this.fileFor(userId), "utf8"));
      return raw?.userId === String(userId) ? raw : null;
    } catch { return null; }
  }
  save(session) {
    fs.mkdirSync(this.dir, { recursive: true });
    const file = this.fileFor(session.userId);
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(session), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return session;
  }
  ensure(userId, workspaceDir) {
    return this.load(userId) || this.save({
      userId: String(userId), workspaceDir, claudeSessionId: null,
      createdAt: Date.now(), updatedAt: Date.now(), journal: [], runs: 0,
      isolation: "local-container-or-vm", relay: "vps-metadata-journal-only",
    });
  }
  append(userId, records, patch = {}) {
    const s = this.load(userId);
    if (!s) return null;
    s.journal = [...s.journal, ...records].slice(-CLAUDE_TELEMETRY_CAP);
    Object.assign(s, patch, { updatedAt: Date.now() });
    return this.save(s);
  }
  /** Relay-safe snapshot: metadata + journal, never credentials/env. */
  snapshot(userId) {
    const s = this.load(userId);
    if (!s) return null;
    const { userId: _u, workspaceDir: _w, ...rest } = s;
    return { ...rest, summary: summarizeTelemetry(s.journal) };
  }
}

export function claudeBin(env = process.env) {
  return env.WINKIT_CLAUDE_BIN || "claude";
}

export function claudeAvailable(env = process.env, spawnFn = spawn) {
  return new Promise((resolve) => {
    try {
      const p = spawnFn(claudeBin(env), ["--version"], { stdio: ["ignore", "pipe", "ignore"] });
      let out = "";
      p.stdout?.on("data", (d) => { out += d; });
      p.on("error", () => resolve({ available: false, reason: "claude CLI not found on this machine" }));
      p.on("close", (code) => resolve(code === 0
        ? { available: true, version: out.trim().slice(0, 80) }
        : { available: false, reason: `claude --version exited ${code}` }));
    } catch (e) { resolve({ available: false, reason: String(e?.message || e) }); }
  });
}

/**
 * Run one Claude Code task in the user's workspace, streaming telemetry.
 * Takeover: pause()/resume() SIGSTOP/SIGCONT the child (local power),
 * stop() terminates — all idempotent, state via getState(). A stale
 * --resume id (session pruned on the local machine) retries once fresh
 * instead of failing every future run; the retry is journaled.
 * Outcome is honest: spawn failure or nonzero exit is never fake success.
 */
const STALE_SESSION = /no conversation|conversation.*not found|session[^\n]*(not found|invalid|expired|does not exist)|--resume[^\n]*(invalid|not found)/i;
export function runClaudeTask({ prompt, workspaceDir, sessionId = null, env = process.env, spawnFn = spawn, onTelemetry = () => {}, timeoutMs = 0, extraArgs = [], adapter = createClaudeEngineAdapter(env) } = {}) {
  if (!prompt || !workspaceDir) throw new Error("prompt and workspaceDir required");
  fs.mkdirSync(workspaceDir, { recursive: true });
  const started = Date.now();
  const records = [];
  let child = null;
  let state = "running"; // running | paused | stopped | done
  const emit = (rec) => { records.push(rec); onTelemetry(rec); };

  function attempt(resumeId) {
    return new Promise((resolve) => {
      let proc;
      try {
        const invocation = adapter.buildInvocation({ prompt, sessionId: resumeId, extraArgs, env });
        proc = spawnFn(invocation.command, invocation.args, {
          cwd: workspaceDir, env: effectiveClaudeEnv(invocation.env), stdio: ["ignore", "pipe", "pipe"],
          detached: process.platform !== "win32",
        });
      } catch (e) {
        resolve({ ok: false, outcome: "unavailable", error: String(e?.message || e), exitCode: null, sessionId: resumeId, stderr: "" });
        return;
      }
      child = proc;
      if (state === "paused") signalTask(proc, "SIGSTOP");
      let buf = "", stderr = "", settled = false;
      const timer = timeoutMs > 0 ? setTimeout(() => signalTask(proc, "SIGTERM"), timeoutMs) : null;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve({ ...result, stderr });
      };
      proc.stdout?.on("data", (chunk) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line) continue;
          let ev; try { ev = JSON.parse(line); } catch { continue; }
          for (const rec of telemetryFromClaudeEvent(ev, { elapsedMs: Date.now() - started, engine: adapter.id })) emit(rec);
        }
      });
      proc.stderr?.on("data", (d) => { stderr = (stderr + d).slice(-4000); });
      proc.on("error", (e) => finish({ ok: false, outcome: "unavailable", error: String(e?.message || e), exitCode: null, sessionId: resumeId }));
      proc.on("close", (code) => {
        const result = [...records].reverse().find((r) => r.kind === "result");
        finish({
          ok: code === 0 && !!result?.ok,
          outcome: result ? (result.ok ? "done" : "failed") : "uncertain",
          exitCode: code,
          error: code === 0 ? null : (stderr.trim().slice(-500) || `claude exited ${code}`),
          sessionId: result?.sessionId || records.find((r) => r.kind === "session")?.sessionId || resumeId,
          hasResult: !!result,
        });
      });
    });
  }

  const promise = (async () => {
    let result = await attempt(sessionId);
    const stale = sessionId && !result.ok && !result.hasResult && STALE_SESSION.test(`${result.stderr || ""} ${result.error || ""}`);
    if (stale && state !== "stopped") {
      emit({ at: Date.now(), elapsedMs: Date.now() - started, engine: adapter.id, kind: "session-reset", reason: "stored Claude session no longer exists locally; starting fresh" });
      result = await attempt(null);
      result = { ...result, sessionReset: true };
    }
    state = state === "stopped" ? "stopped" : "done";
    const { stderr: _stderr, hasResult: _hasResult, ...rest } = result;
    return { ...rest, records, summary: summarizeTelemetry(records) };
  })();

  return {
    promise,
    getState: () => state,
    pause() { if (state !== "running") return state; state = "paused"; if (child) signalTask(child, "SIGSTOP"); return state; },
    resume() { if (state !== "paused") return state; state = "running"; if (child) signalTask(child, "SIGCONT"); return state; },
    stop() { if (state === "done" || state === "stopped") return state; state = "stopped"; if (child) signalTask(child, "SIGTERM"); return state; },
  };
}

/**
 * HTTP routes (mounted after auth; userId from session, never body):
 * GET /claude/state, POST /claude/run {prompt}, POST /claude/takeover
 * {action:pause|resume|stop}, GET /claude/replay (persisted journal).
 */
export function createClaudeRoutes({ store, workspaceFor, env = process.env, spawnFn = spawn, adapter = createClaudeEngineAdapter(env), onRecord = null, fetchFn = fetch } = {}) {
  if (!store || !workspaceFor) return null;
  const live = new Map(); // userId -> run handle
  const pulls = new Map(); // model -> {state, error?} one-click Ollama pulls
  const record = (userId, rec) => {
    if (typeof onRecord !== "function") return;
    try { onRecord({ userId, record: rec }); } catch { /* telemetry sink is best-effort */ }
  };
  async function handle({ method, pathname, userId, body = {} }) {
    if (!pathname.startsWith("/claude/") && pathname !== "/claude") return null;
    if (!userId) return { status: 401, body: { error: "unauthorized" } };
    const workspaceDir = workspaceFor(userId);
    const session = store.ensure(userId, workspaceDir);
    if (pathname === "/claude/state" && method === "GET") {
      const probe = adapter.status ? await adapter.status({ env, spawnFn }) : await claudeAvailable(env, spawnFn);
      const mode = ollamaMode(env);
      const ollama = mode === "off" ? { mode } : { mode, ...(await probeOllama({ host: env.WINKIT_OLLAMA_HOST || env.WINKIT_OLLAMA_URL, fetchFn })), pulls: Object.fromEntries(pulls) };
      return { status: 200, body: { ok: true, engine: adapter.id, localPowered: true, isolation: session.isolation, relay: session.relay, claude: probe, ollama, running: live.has(userId), runState: live.get(userId)?.getState?.() || null, session: store.snapshot(userId) } };
    }
    if (pathname === "/claude/ollama/pull" && method === "POST") {
      const model = String(body.model || "").trim().toLowerCase();
      if (!model) return { status: 400, body: { error: "model_required" } };
      if (!claudeCapableCatalog().some((e) => e.id === model)) return { status: 400, body: { error: "model must be a catalog id with native tools + 64K context" } };
      if (pulls.get(model)?.state === "pulling") return { status: 202, body: { ok: true, model, state: "pulling" } };
      pulls.set(model, { state: "pulling" });
      pullOllamaModel({ host: env.WINKIT_OLLAMA_HOST || env.WINKIT_OLLAMA_URL, model, fetchFn })
        .then((r) => { pulls.set(model, { state: "done" }); store.append(userId, [{ at: Date.now(), elapsedMs: 0, engine: adapter.id, kind: "ollama-pull", model: r.model, ok: true }]); })
        .catch((e) => { pulls.set(model, { state: "failed", error: String(e?.message || e) }); });
      return { status: 202, body: { ok: true, model, state: "pulling", nextStep: "Poll GET /claude/state until ollama.pulls shows done, then run." } };
    }
    if (pathname === "/claude/run" && method === "POST") {
      if (live.has(userId)) return { status: 409, body: { error: "already_running" } };
      const prompt = String(body.prompt || "").trim();
      if (!prompt) return { status: 400, body: { error: "prompt_required" } };
      const config = normalizeRunConfig(body.config);
      const oversightMs = OVERSIGHT_MS[config.oversight];
      // Ollama lane (auto/explicit): resolve + 64K-derive before spawn so a
      // down/too-old/unpulled Ollama fails honestly here, not mid-run.
      let runEnv = env;
      let ollama = null;
      if (ollamaMode(env) !== "off" && adapter.id === "claude-code") {
        const resolved = await resolveOllamaAuto({ env, fetchFn });
        if (!resolved.ok) return { status: 503, body: { error: resolved.error, nextStep: resolved.nextStep, needsPull: resolved.needsPull || null, downloadGB: resolved.downloadGB ?? null } };
        ollama = { mode: resolved.mode, baseModel: resolved.baseModel, model: resolved.model, contextTokens: resolved.contextTokens, contextVerified: resolved.contextVerified, warnings: resolved.warnings };
        runEnv = { ...env, WINKIT_OLLAMA_MODEL: resolved.model, WINKIT_OLLAMA_HOST: resolved.host, WINKIT_OLLAMA_VERSION: resolved.version };
      }
      const handleRun = runClaudeTask({
        prompt: runConfigPrompt(config) + "\n\nTask: " + prompt,
        workspaceDir, sessionId: session.claudeSessionId, env: runEnv, spawnFn, adapter,
        timeoutMs: Math.min(Math.max(Number(body.timeoutMs) || oversightMs || 0, 0), 86_400_000),
        onTelemetry: (rec) => { store.append(userId, [rec]); record(userId, rec); },
      });
      store.append(userId, [{ at: Date.now(), elapsedMs: 0, engine: adapter.id, kind: "config", config, ...(ollama ? { ollama } : {}) }], { runConfig: config });
      live.set(userId, handleRun);
      handleRun.promise.then((r) => {
        live.delete(userId);
        store.append(userId, [], { claudeSessionId: r.sessionReset ? (r.sessionId || null) : (r.sessionId || session.claudeSessionId), runs: (store.load(userId)?.runs || 0) + 1, lastOutcome: r.outcome });
      }).catch(() => live.delete(userId));
      return { status: 202, body: { ok: true, running: true, resumed: !!session.claudeSessionId, config, ...(ollama ? { ollama } : {}) } };
    }
    if (pathname === "/claude/takeover" && method === "POST") {
      const run = live.get(userId);
      if (!run) return { status: 409, body: { error: "not_running" } };
      const actions = { pause: () => run.pause(), resume: () => run.resume(), stop: () => run.stop() };
      if (!actions[body.action]) return { status: 400, body: { error: "action must be pause|resume|stop" } };
      const runState = actions[body.action]();
      store.append(userId, [{ at: Date.now(), elapsedMs: 0, engine: adapter.id, kind: "takeover", action: body.action, runState }]);
      return { status: 200, body: { ok: true, action: body.action, runState } };
    }
    if (pathname === "/claude/replay" && method === "GET") {
      return { status: 200, body: { ok: true, session: store.snapshot(userId) } };
    }
    return { status: 404, body: { error: "not_found" } };
  }
  return { handle, live };
}
