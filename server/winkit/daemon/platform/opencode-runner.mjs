// OpenCode RunnerAdapter — second external worker behind the Step 99
// worker-adapter seam (Claude Code was first). OpenCode (anomalyco/
// opencode, MIT, verified 2026-12-22 at 46a94d48) runs as an
// unmodified subprocess: Winkit owns deadline, budget, approvals,
// checkpoints, verification and replay; OpenCode is compute.
//
// OpenCode has no built-in sandbox, so this adapter REFUSES to launch
// unless the caller attests a container/sandbox boundary
// (sandbox: "container"). Auth: provider keys are injected by the
// caller at spawn time via env values it resolved from the vault —
// this module only reports which key NAMES are present, never values,
// and launch plans carry vault refs only (worker-adapter-service).
import { spawn as nodeSpawn } from "node:child_process";
import {
  buildLaunchPlan, parseWorkerOutput, createWorkerSupervisor,
  getWorkerAdapter, checkAdapterConformance, WorkerAdapterError,
} from "./worker-adapter-service.mjs";

export const OPENCODE_ADAPTER_ID = "opencode";
const VERSION_RE = /(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/;
const AUTH_ENV_NAMES = Object.freeze([
  "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY", "OPENROUTER_API_KEY", "GROQ_API_KEY",
  "MISTRAL_API_KEY", "XAI_API_KEY", "DEEPSEEK_API_KEY",
]);

function fail(code, message) { throw new WorkerAdapterError(code, message); }

export function opencodeCapabilities() {
  const d = getWorkerAdapter(OPENCODE_ADAPTER_ID);
  return Object.freeze({
    adapterId: d.id, displayName: d.displayName, license: d.license,
    binary: d.binary, outputFormat: d.outputFormat,
    capabilities: d.capabilities, headless: true,
    sandbox: "external-required",
    conformance: checkAdapterConformance(d),
  });
}

// Auth status by key NAME only. Values are never read into output.
export function opencodeAuthStatus(env = process.env) {
  const present = AUTH_ENV_NAMES.filter(
    (name) => typeof env?.[name] === "string" && env[name].length > 0);
  return Object.freeze({
    authenticated: present.length > 0,
    providers: Object.freeze(present.map((n) => n.replace(/_API_KEY$/, "").toLowerCase())),
    keyNames: Object.freeze(present),
  });
}

// Retained child output is capped: stdout head (version probe) and
// stderr tail (diagnostics) only; the JSONL line buffer drops
// oversized newline-free lines whole and resyncs at the next newline,
// so a runaway child cannot OOM the daemon on a long run.
export const MAX_COLLECT_STDOUT_BYTES = 256 * 1024;
export const MAX_COLLECT_STDERR_BYTES = 64 * 1024;
export const MAX_COLLECT_LINE_BYTES = 8 * 1024 * 1024;

function collect(child, { timeoutMs, onLine } = {}) {
  return new Promise((resolve) => {
    let stdout = "", stderr = "", settled = false, buffer = "", droppingLine = false;
    const done = (result) => {
      if (settled) return; settled = true;
      clearTimeout(timer); resolve(result);
    };
    const timer = setTimeout(() => {
      try { child.kill("SIGTERM"); } catch { /* already gone */ }
      done({ exitCode: null, signal: "SIGTERM", stdout, stderr, timedOut: true });
    }, timeoutMs);
    child.stdout?.on("data", (chunk) => {
      let text = String(chunk);
      if (stdout.length < MAX_COLLECT_STDOUT_BYTES)
        stdout = (stdout + text).slice(0, MAX_COLLECT_STDOUT_BYTES);
      if (onLine) {
        if (droppingLine) {
          const nl = text.indexOf("\n");
          if (nl < 0) return;
          droppingLine = false; text = text.slice(nl + 1);
          if (!text) return;
        }
        buffer += text;
        if (buffer.length > MAX_COLLECT_LINE_BYTES && !buffer.includes("\n")) {
          droppingLine = true; buffer = ""; return;
        }
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) if (line.trim() && line.length <= MAX_COLLECT_LINE_BYTES) onLine(line);
      }
    });
    child.stderr?.on("data", (chunk) => { stderr = (stderr + String(chunk)).slice(-MAX_COLLECT_STDERR_BYTES); });
    child.on("error", (err) => done({
      exitCode: null, signal: null, stdout, stderr,
      spawnError: err?.code === "ENOENT" ? "ENOENT" : "SPAWN_ERROR",
    }));
    child.on("close", (exitCode, signal) => {
      if (onLine && buffer.trim()) onLine(buffer);
      done({ exitCode, signal, stdout, stderr, timedOut: false });
    });
  });
}

// Detect + version-probe the real binary. Never throws on absence.
export async function detectOpencode({ spawnFn = nodeSpawn, binary = "opencode", env } = {}) {
  let child;
  try {
    child = spawnFn(binary, ["--version"], { shell: false, env: env ?? process.env });
  } catch {
    return Object.freeze({ installed: false, version: null, binary });
  }
  const r = await collect(child, { timeoutMs: 10_000 });
  if (r.spawnError === "ENOENT" || r.exitCode !== 0) {
    return Object.freeze({ installed: false, version: null, binary });
  }
  const version = VERSION_RE.exec(`${r.stdout}\n${r.stderr}`)?.[1] ?? null;
  return Object.freeze({ installed: true, version, binary });
}

// Headless run: plan -> supervisor session -> subprocess -> JSONL
// events into trajectory callback -> honest terminal state.
// Exit 0 is CompletedUnverified, never Verified.
export async function runOpencode({
  prompt, workspaceRoot, cwd, deadlineMs, model, keyRefs,
  sandbox, spawnFn = nodeSpawn, binary = "opencode",
  env, secretEnv, onEvent, supervisor = createWorkerSupervisor(),
} = {}) {
  if (sandbox !== "container") {
    fail("SANDBOX_REQUIRED",
      "OpenCode has no built-in sandbox; run it inside the Winkit container (sandbox: \"container\")");
  }
  const plan = buildLaunchPlan({
    adapterId: OPENCODE_ADAPTER_ID, prompt, workspaceRoot, cwd,
    deadlineMs, model, keyRefs,
  });
  const session = supervisor.startSession(plan);
  const argv = [binary, ...plan.argv.slice(1)];
  let child;
  try {
    child = spawnFn(argv[0], argv.slice(1), {
      shell: false, cwd: plan.cwd,
      env: { ...(env ?? process.env), ...(secretEnv ?? {}) },
    });
  } catch {
    const fin = supervisor.finish(session.id, { exitCode: 127 });
    return Object.freeze({ sessionId: session.id, ...fin, events: [], counts: null });
  }
  const seen = [];
  const r = await collect(child, {
    timeoutMs: deadlineMs,
    onLine: (line) => {
      const { events } = parseWorkerOutput(OPENCODE_ADAPTER_ID, line);
      supervisor.ingestEvents(session.id, events);
      for (const e of events) { seen.push(e); onEvent?.(e); }
    },
  });
  if (r.spawnError) {
    const fin = supervisor.finish(session.id, { exitCode: 127 });
    return Object.freeze({
      sessionId: session.id, ...fin, events: Object.freeze(seen),
      spawnError: r.spawnError,
    });
  }
  const fin = r.timedOut
    ? supervisor.tick().find((s) => s.id === session.id)
      ?? supervisor.finish(session.id, { signal: "SIGTERM" })
    : supervisor.finish(session.id, { exitCode: r.exitCode, signal: r.signal ?? undefined });
  const snap = supervisor.getSession(session.id);
  return Object.freeze({
    sessionId: session.id, state: fin.state, reason: fin.reason,
    events: Object.freeze(seen),
    totalEvents: snap.ok ? snap.session.totalEvents : seen.length,
    timedOut: r.timedOut === true,
  });
}
