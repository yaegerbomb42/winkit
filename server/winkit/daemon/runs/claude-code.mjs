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
import { ollamaClaudeEnv, preflightOllama, ollamaMode, probeOllama, resolveOllamaAuto, pullOllamaModel, claudeCapableCatalog } from "./local-first.mjs";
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
import { assembleClaudePrompt } from "./claude-context.mjs";
import { walkawayPlan, createWalkawayTracker, shouldNotify, deliveryReceipt } from "./walkaway.mjs";
export { walkawayPlan, createWalkawayTracker, shouldNotify, deliveryReceipt } from "./walkaway.mjs";
import { compileTrajectory, trajectoryPrompt, ResourceController, normalizeQuotas } from "./resource-controller.mjs";
export { compileTrajectory, ResourceController, normalizeQuotas } from "./resource-controller.mjs";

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
  if (usage.input_tokens || usage.output_tokens) out.push({ ...base, kind: "usage", model: str(ev.message.model, 128), inputTokens: usage.input_tokens || 0, outputTokens: usage.output_tokens || 0, cacheReadTokens: usage.cache_read_input_tokens || 0, cacheCreationTokens: usage.cache_creation_input_tokens || 0 });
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

// Child stdout is a JSONL stream; a single line is bounded so a
// runaway child emitting a huge newline-free stream cannot grow
// daemon memory until OOM on a 24/7 long run (stderr was already
// capped at 4k; stdout was not). Oversized lines are dropped whole
// and named in telemetry; parsing resyncs at the next newline.
export const MAX_STDOUT_LINE_BYTES = 8 * 1024 * 1024;

export function claudeBin(env = process.env) {
  return env.WINKIT_CLAUDE_BIN || "claude";
}

export function claudeAvailable(env = process.env, spawnFn = spawn) {
  return new Promise((resolve) => {
    try {
      const p = spawnFn(claudeBin(env), ["--version"], { stdio: ["ignore", "pipe", "ignore"] });
      let out = "";
      p.stdout?.on("data", (d) => { if (out.length < 4096) out = (out + d).slice(0, 4096); });
      p.on("error", () => resolve({ available: false, reason: "claude CLI not found on this machine" }));
      p.on("close", (code) => resolve(code === 0
        ? { available: true, version: out.trim().slice(0, 80) }
        : { available: false, reason: `claude --version exited ${code}` }));
    } catch (e) { resolve({ available: false, reason: String(e?.message || e) }); }
  });
}

/**
 * Run one Claude Code task in the user's workspace, streaming telemetry,
 * under a compiled trajectory envelope (resource-controller.mjs): hard
 * deadline, token/cost/tool quotas, protected verification reserve, and
 * stall recovery. Verify-window / stall transitions terminate the current
 * attempt and resume the same Claude session with a verify/recovery prompt
 * (the CLI cannot be steered mid-stream — resume is the honest mechanism).
 * Takeover: pause()/resume() SIGSTOP/SIGCONT (resource clock freezes too);
 * stop() terminates. SIGTERM escalates to SIGKILL after killGraceMs.
 * Outcome is honest: deadline/quota/stalled/stopped are never dressed as done.
 */
export function runClaudeTask({ prompt, workspaceDir, sessionId = null, env = process.env, spawnFn = spawn, fetchFn = fetch, onTelemetry = () => {}, timeoutMs = 0, extraArgs = [], adapter = createClaudeEngineAdapter(env), resourcePlan = null, quotas = null, effort = "balanced", tickMs = null, killGraceMs = 5000, now = () => Date.now(), maxStdoutLineBytes = MAX_STDOUT_LINE_BYTES } = {}) {
  if (!prompt || !workspaceDir) throw new Error("prompt and workspaceDir required");
  fs.mkdirSync(workspaceDir, { recursive: true });
  const started = now();
  const plan = resourcePlan || compileTrajectory({ deadlineMs: timeoutMs > 0 ? timeoutMs : null, effort, quotas: quotas || {} });
  const controller = new ResourceController(plan, { startedAt: started });
  const records = [];
  let child = null, buf = "", stderr = "", settled = false, attempt = 0;
  let droppingLineBytes = 0; // >0 while discarding an oversized stdout line
  let currentSessionId = sessionId, pendingTransition = null, stopReason = null, manualStop = false;
  let runState = "running"; // running | paused | stopped | done
  let sessionReset = false;
  let tick = null, killTimer = null;
  const emit = (rec) => { records.push(rec); onTelemetry(rec); };
  emit({ at: started, elapsedMs: 0, engine: adapter.id, kind: "resource-plan", plan });
  let resolvePromise;
  const promise = new Promise((resolve) => { resolvePromise = resolve; });
  const finish = (result) => {
    if (settled) return;
    settled = true;
    if (runState !== "stopped") runState = "done";
    if (tick) clearInterval(tick);
    if (killTimer) clearTimeout(killTimer);
    resolvePromise({ ...result, plan, resource: controller.snapshot(now()), decisions: controller.decisions });
  };
  const terminate = () => {
    if (!child) return;
    // A paused child is SIGSTOPped: SIGTERM would stay pending until
    // SIGCONT. Unfreeze first (harmless when running); the kill timer
    // below still escalates to SIGKILL, which kills even a stopped proc.
    signalTask(child, "SIGCONT");
    signalTask(child, "SIGTERM");
    if (killTimer) clearTimeout(killTimer);
    killTimer = setTimeout(() => { if (!settled && child) signalTask(child, "SIGKILL"); }, killGraceMs);
    killTimer.unref?.();
  };
  const enforce = () => {
    if (settled || !child || pendingTransition || stopReason) return;
    const d = controller.check(now());
    if (d.action === "continue") return;
    emit({ at: now(), elapsedMs: now() - started, engine: adapter.id, kind: "resource-decision", action: d.action, reason: d.reason, phase: d.phase, tokensUsed: d.tokensUsed, toolCalls: d.toolCalls, recoveries: d.recoveries });
    if (d.action === "stop") { stopReason = d.reason; terminate(); }
    else { pendingTransition = d; terminate(); }
  };
  const spawnAttempt = (promptText, resumeId) => {
    attempt += 1; buf = ""; stderr = ""; droppingLineBytes = 0;
    let invocation;
    try {
      invocation = adapter.buildInvocation({ prompt: promptText, sessionId: resumeId, extraArgs, env });
      child = spawnFn(invocation.command, invocation.args, {
        cwd: workspaceDir, env: effectiveClaudeEnv(invocation.env), stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
    } catch (e) {
      finish({ ok: false, outcome: "unavailable", error: String(e?.message || e), records, summary: summarizeTelemetry(records), sessionId: currentSessionId, attempts: attempt });
      return;
    }
    const thisChild = child;
    if (runState === "paused") signalTask(thisChild, "SIGSTOP");
    thisChild.stdout?.on("data", (chunk) => {
      let text = String(chunk);
      if (droppingLineBytes > 0) {
        const nl = text.indexOf("\n");
        if (nl < 0) { droppingLineBytes += text.length; return; }
        droppingLineBytes += nl;
        emit({ at: now(), elapsedMs: now() - started, engine: adapter.id, kind: "stdout-line-dropped", bytes: droppingLineBytes, capBytes: maxStdoutLineBytes });
        droppingLineBytes = 0;
        text = text.slice(nl + 1);
        if (!text) return;
      }
      buf += text;
      if (buf.length > maxStdoutLineBytes && !buf.includes("\n")) {
        droppingLineBytes = buf.length; buf = ""; return;
      }
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        if (i > maxStdoutLineBytes) {
          emit({ at: now(), elapsedMs: now() - started, engine: adapter.id, kind: "stdout-line-dropped", bytes: i, capBytes: maxStdoutLineBytes });
          buf = buf.slice(i + 1); continue;
        }
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        let ev; try { ev = JSON.parse(line); } catch { continue; }
        for (const rec of telemetryFromClaudeEvent(ev, { elapsedMs: now() - started, engine: adapter.id })) {
          if (rec.sessionId) currentSessionId = rec.sessionId;
          controller.observe(rec, now());
          emit(rec);
        }
        enforce(); // quota breaches stop immediately, not at next tick
      }
    });
    thisChild.stderr?.on("data", (d) => { stderr = (stderr + d).slice(-4000); });
    thisChild.on("error", (e) => {
      if (thisChild !== child) return;
      finish({ ok: false, outcome: "unavailable", error: String(e?.message || e), records, summary: summarizeTelemetry(records), sessionId: currentSessionId, attempts: attempt });
    });
    thisChild.on("close", (code) => {
      if (thisChild !== child || settled) return;
      if (killTimer) clearTimeout(killTimer);
      child = null;
      // Stale --resume id (session pruned locally): retry once fresh
      // instead of failing every future run; the retry is journaled.
      const staleSession = sessionId && attempt === 1 && !sessionReset && !manualStop && !stopReason && !pendingTransition
        && ![...records].reverse().find((r) => r.kind === "result")
        && /no conversation|conversation.*not found|session[^\n]*(not found|invalid|expired|does not exist)|--resume[^\n]*(invalid|not found|requires a valid)|is not a UUID/i.test(stderr);
      if (staleSession) {
        sessionReset = true;
        currentSessionId = null;
        emit({ at: now(), elapsedMs: now() - started, engine: adapter.id, kind: "session-reset", reason: "stored Claude session no longer exists locally; starting fresh" });
        spawnAttempt(firstPrompt, null);
        return;
      }
      if (pendingTransition && !manualStop) {
        const d = pendingTransition; pendingTransition = null;
        const text = d.action === "verify-now"
          ? "Winkit: verification reserve reached. Stop implementing. Verify what exists (run the relevant tests/checks), fix only verification-blocking defects, then report what is verified, what is partial, and what remains — honestly."
          : `Winkit: stall recovery ${controller.recoveries}/${plan.maxRecoveries}. You made no progress for ${Math.round(plan.stallMs / 1000)}s. State where you are stuck in one line, pick a different concrete next step, and continue the original task within the remaining envelope.`;
        spawnAttempt(text, currentSessionId);
        return;
      }
      const result = [...records].reverse().find((r) => r.kind === "result");
      let outcome = "uncertain";
      if (stopReason) outcome = stopReason === "deadline" ? "deadline" : stopReason === "stalled" ? "stalled"
        : stopReason.startsWith("quota-cost") ? "uncertain" : "quota";
      else if (manualStop) outcome = "stopped";
      else if (result) outcome = result.ok ? "done" : "failed";
      finish({
        ok: !stopReason && !manualStop && code === 0 && !!result?.ok,
        outcome, exitCode: code,
        error: stopReason?.startsWith("quota-cost")
          ? `USD cost cap reached (${stopReason === "quota-cost-ceiling" ? "absolute 2x ceiling" : "pause-and-ask"}): run stopped, outcome UNCERTAIN — raise the cap and resume to continue`
          : stopReason ? `resource controller stopped run: ${stopReason}`
          : code === 0 ? null : (stderr.trim().slice(-500) || `claude exited ${code}`),
        sessionId: result?.sessionId || currentSessionId, records,
        summary: summarizeTelemetry(records), attempts: attempt,
        ...(sessionReset ? { sessionReset: true } : {}),
      });
    });
  };
  const firstPrompt = `${trajectoryPrompt(plan)}\n\n${prompt}`;
  if (env.WINKIT_OLLAMA_MODEL && env.WINKIT_OLLAMA_MODEL !== "auto") {
    preflightOllama({ host: env.WINKIT_OLLAMA_HOST || env.WINKIT_OLLAMA_URL || undefined, model: env.WINKIT_OLLAMA_MODEL, fetchFn })
      .then((r) => {
        if (settled) return;
        if (!r.ok) { emit({ at: now(), elapsedMs: now() - started, engine: adapter.id, kind: "preflight-failed", code: r.code, error: r.error });
          finish({ ok: false, outcome: "unavailable", error: r.error, records, summary: summarizeTelemetry(records), sessionId: currentSessionId, attempts: 0 }); return; }
        spawnAttempt(firstPrompt, sessionId);
      })
      .catch((e) => finish({ ok: false, outcome: "unavailable", error: String(e?.message || e), records, summary: summarizeTelemetry(records), sessionId: currentSessionId, attempts: 0 }));
  } else spawnAttempt(firstPrompt, sessionId);
  if (!settled) {
    const every = tickMs ?? Math.min(1000, Math.max(25, Math.floor(plan.stallMs / 4)));
    tick = setInterval(enforce, every);
    tick.unref?.();
  }
  return {
    promise, plan, controller,
    getState: () => runState,
    pause() {
      if (runState !== "running") return runState;
      runState = "paused"; controller.pause(now()); if (child) signalTask(child, "SIGSTOP");
      return runState;
    },
    resume() {
      if (runState !== "paused") return runState;
      runState = "running"; controller.resume(now()); if (child) signalTask(child, "SIGCONT");
      return runState;
    },
    stop() {
      if (runState === "done" || runState === "stopped") return runState;
      runState = "stopped"; manualStop = true; pendingTransition = null; terminate();
      return runState;
    },
  };
}

/**
 * HTTP routes (mounted after auth; userId from session, never body):
 * GET /claude/state, POST /claude/run {prompt}, POST /claude/takeover
 * {action:pause|resume|stop}, GET /claude/replay (persisted journal).
 */
export function createClaudeRoutes({ store, workspaceFor, env = process.env, spawnFn = spawn, adapter = createClaudeEngineAdapter(env), onRecord = null, onNotification = null, now = () => Date.now(), fetchFn = fetch } = {}) {
  if (!store || !workspaceFor) return null;
  const live = new Map(); // userId -> run handle
  const starting = new Set(); // userIds resolving Ollama before spawn (race guard)
  const pulls = new Map(); // model -> {state, error?} one-click Ollama pulls
  const record = (userId, rec) => {
    if (typeof onRecord !== "function") return;
    try { onRecord({ userId, record: rec }); } catch { /* telemetry sink is best-effort */ }
  };
  // Walk-away notifications: only what the run's config allows pinging for.
  const notify = (userId, config, event, note) => {
    if (typeof onNotification !== "function" || !shouldNotify(config, event)) return;
    try { onNotification({ userId, event, ...note }); } catch { /* notification sink is best-effort */ }
  };
  // Journal persistence is best-effort, never load-bearing for control flow:
  // appends throw exactly when the disk fills — mid-run, after spawn.
  // Letting that propagate orphaned a detached agent (config append before
  // live.set), crashed the daemon (telemetry append inside the child stdout
  // handler), or swallowed the finish notification (receipt append). The
  // in-memory `seen` journal + notification still carry the outcome; drops
  // are counted and named on the receipt instead of hidden.
  const persist = (userId, records, patch, drops) => {
    try { return store.append(userId, records, patch); }
    catch { if (drops) drops.count += 1; return null; }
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
      return { status: 200, body: { ok: true, costCap: true, engine: adapter.id, localPowered: true, isolation: session.isolation, relay: session.relay, claude: probe, ollama, running: live.has(userId), runState: live.get(userId)?.getState?.() || null, resource: live.get(userId)?.controller?.snapshot() || null, session: store.snapshot(userId) } };
    }
    if (pathname === "/claude/ollama/pull" && method === "POST") {
      const model = String(body.model || "").trim().toLowerCase();
      if (!model) return { status: 400, body: { error: "model_required" } };
      if (!claudeCapableCatalog().some((e) => e.id === model)) return { status: 400, body: { error: "model must be a catalog id with native tools + 64K context" } };
      if (pulls.get(model)?.state === "pulling") return { status: 202, body: { ok: true, model, state: "pulling" } };
      pulls.set(model, { state: "pulling" });
      pullOllamaModel({ host: env.WINKIT_OLLAMA_HOST || env.WINKIT_OLLAMA_URL, model, fetchFn })
        .then((r) => { pulls.set(model, { state: "done" }); persist(userId, [{ at: now(), elapsedMs: 0, engine: adapter.id, kind: "ollama-pull", model: r.model, ok: true }]); })
        .catch((e) => { pulls.set(model, { state: "failed", error: String(e?.message || e) }); });
      return { status: 202, body: { ok: true, model, state: "pulling", nextStep: "Poll GET /claude/state until ollama.pulls shows done, then run." } };
    }
    if (pathname === "/claude/run" && method === "POST") {
      if (live.has(userId) || starting.has(userId)) return { status: 409, body: { error: "already_running" } };
      const prompt = String(body.prompt || "").trim();
      if (!prompt) return { status: 400, body: { error: "prompt_required" } };
      const config = normalizeRunConfig(body.config);
      const oversightMs = OVERSIGHT_MS[config.oversight];
      const quotas = normalizeQuotas(body.quotas);
      // UI USD cap (maxBudgetUsd) wires into the same quota the controller
      // enforces; an invalid cap is refused, never silently dropped.
      if (body.maxBudgetUsd != null) {
        const cap = Number(body.maxBudgetUsd);
        if (!Number.isFinite(cap) || cap < 0.01 || cap > 10_000)
          return { status: 400, body: { error: "maxBudgetUsd must be between 0.01 and 10000" } };
        if (quotas.costUsd == null) quotas.costUsd = cap;
      }
      const deadlineMs = Math.min(Math.max(Number(body.timeoutMs) || oversightMs || 0, 0), 86_400_000);
      const resourcePlan = compileTrajectory({ deadlineMs: deadlineMs || null, effort: config.effort, quotas });
      const runId = "claude-" + crypto.randomUUID();
      const plan = walkawayPlan(config);
      const tracker = createWalkawayTracker(config, { startedAt: now(), now, runId });
      const seen = [];
      const drops = { count: 0 };
      const emitDerived = (derived) => {
        for (const d of derived) {
          const rec = { engine: adapter.id, ...d };
          seen.push(rec);
          persist(userId, [rec], undefined, drops); record(userId, rec);
          if (d.kind === "checkin") notify(userId, config, "checkin", { kind: "run-checkin", notificationId: `${runId}:checkin:${d.checkinSeq}`, title: "Winkit check-in — still working without you", body: d.summary });
          else if (d.kind === "approval-needed") notify(userId, config, "approval", { kind: "approval-pending", approvalId: `${runId}:approval:${d.approvalSeq}`, notificationId: `${runId}:approval:${d.approvalSeq}`, title: "Approval needed — consequential action", body: d.summary });
          else if (d.kind === "recovery") notify(userId, config, "recovery", { kind: "run-resumed", notificationId: `${runId}:recovery:${d.recoveries}`, title: "Winkit recovered on its own", body: d.summary });
        }
      };
      // Context economy: resumed sessions already hold the boilerplate in
      // CLI history — resend only when the config digest changed.
      const assembled = assembleClaudePrompt({
        configPrompt: runConfigPrompt(config), task: prompt,
        resumed: !!session.claudeSessionId, priorDigest: session.boilerplateDigest || null,
      });
      // Ollama lane (auto/explicit): resolve + 64K-derive before spawn so a
      // down/too-old/unpulled Ollama fails honestly here, not mid-run.
      let runEnv = env;
      let ollama = null;
      if (ollamaMode(env) !== "off" && adapter.id === "claude-code") {
        starting.add(userId);
        try {
          const resolved = await resolveOllamaAuto({ env, fetchFn });
          if (!resolved.ok) return { status: 503, body: { error: resolved.error, nextStep: resolved.nextStep, needsPull: resolved.needsPull || null, downloadGB: resolved.downloadGB ?? null } };
          ollama = { mode: resolved.mode, baseModel: resolved.baseModel, model: resolved.model, contextTokens: resolved.contextTokens, contextVerified: resolved.contextVerified, warnings: resolved.warnings };
          runEnv = { ...env, WINKIT_OLLAMA_MODEL: resolved.model, WINKIT_OLLAMA_HOST: resolved.host, WINKIT_OLLAMA_VERSION: resolved.version };
        } finally { starting.delete(userId); }
        if (live.has(userId)) return { status: 409, body: { error: "already_running" } };
      }
      let handleRun;
      try {
        handleRun = runClaudeTask({
          prompt: assembled.prompt,
          workspaceDir, sessionId: session.claudeSessionId, env: runEnv, spawnFn, fetchFn, adapter, resourcePlan,
          onTelemetry: (rec) => { seen.push(rec); persist(userId, [rec], undefined, drops); record(userId, rec); emitDerived(tracker.observe(rec)); },
        });
      } catch (e) {
        // Setup failed before/without a tracked spawn: honest 500, no slot
        // held, nothing running that the daemon cannot see or stop.
        return { status: 500, body: { error: "run_start_failed", detail: String(e?.message || e).slice(0, 300) } };
      }
      // Reserve before any further persistence: from here the agent exists,
      // so a retry must 409 against this run, never double-start beside it.
      live.set(userId, handleRun);
      persist(userId, [
        { at: now(), elapsedMs: 0, engine: adapter.id, kind: "config", config, ...(ollama ? { ollama } : {}) },
        { at: now(), elapsedMs: 0, engine: adapter.id, kind: "walkaway-plan", runId, plan },
      ], { runConfig: config, walkawayPlan: plan, lastRunId: runId }, drops);
      const release = () => { if (live.get(userId) === handleRun) live.delete(userId); };
      handleRun.promise.then((r) => {
        release();
        emitDerived(tracker.finish());
        const receipt = { at: now(), elapsedMs: r.summary?.elapsedMs || 0, engine: adapter.id, runId, ...(drops.count ? { journalDrops: drops.count } : {}), ...deliveryReceipt(r, seen, tracker.stats) };
        persist(userId, [receipt], { boilerplateDigest: assembled.digest, claudeSessionId: r.sessionReset ? (r.sessionId || null) : (r.sessionId || session.claudeSessionId), runs: (store.load(userId)?.runs || 0) + 1, lastOutcome: r.outcome, lastDelivery: receipt, lastResource: r.resource || null, lastPlan: r.plan || null }, drops);
        record(userId, receipt);
        notify(userId, config, receipt.delivery === "uncertain" ? "uncertain" : "finish", {
          kind: "run-finished", notificationId: `${runId}:finish`, status: r.outcome,
          title: receipt.delivery === "verified" ? "Winkit delivered — verified"
            : receipt.delivery === "unverified" ? "Winkit delivered — unverified"
            : receipt.delivery === "uncertain" ? "Winkit outcome uncertain" : "Winkit run did not deliver",
          body: receipt.summary,
        });
      }, (e) => {
        // Lost outcome is UNCERTAIN, never silently dropped: the agent may
        // have acted. Release the slot and say so.
        release();
        notify(userId, config, "uncertain", {
          kind: "run-finished", notificationId: `${runId}:finish`, status: "uncertain",
          title: "Winkit outcome uncertain",
          body: "The run ended without a recorded outcome (" + String(e?.message || e).slice(0, 200) + "). Check the workspace before retrying — do not assume nothing happened.",
        });
      });
      return { status: 202, body: { ok: true, running: true, runId, resumed: !!session.claudeSessionId, config, plan: resourcePlan, walkaway: plan, ...(ollama ? { ollama } : {}) } };
    }
    if (pathname === "/claude/takeover" && method === "POST") {
      const run = live.get(userId);
      if (!run) return { status: 409, body: { error: "not_running" } };
      const actions = { pause: () => run.pause(), resume: () => run.resume(), stop: () => run.stop() };
      if (!actions[body.action]) return { status: 400, body: { error: "action must be pause|resume|stop" } };
      const runState = actions[body.action]();
      persist(userId, [{ at: Date.now(), elapsedMs: 0, engine: adapter.id, kind: "takeover", action: body.action, runState }]);
      return { status: 200, body: { ok: true, action: body.action, runState } };
    }
    if (pathname === "/claude/replay" && method === "GET") {
      return { status: 200, body: { ok: true, session: store.snapshot(userId) } };
    }
    return { status: 404, body: { error: "not_found" } };
  }
  return { handle, live };
}
