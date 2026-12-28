// Run registry + concurrency policy (extracted from public/winkit.mjs, Astra W02).
// Pure/state-machine module: no imports from the daemon entrypoint.
import crypto from "node:crypto";

export const RUN_CONCURRENCY_DEFAULT = 3;
export const RUN_CONCURRENCY_MAX = 8;

/** Concurrency cap per workspace: env override, clamped 1..8, default 3. */
export function normalizeRunConcurrency(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return RUN_CONCURRENCY_DEFAULT;
  return Math.min(RUN_CONCURRENCY_MAX, Math.max(1, Math.round(n)));
}

export const runConcurrencyCap = (env = process.env) => normalizeRunConcurrency(env && env.WINKIT_MAX_CONCURRENT_RUNS);

/**
 * Isolation scope for a run request. Default workspace (exclusive). Worktree
 * requires a cwd strictly under /workspace with no traversal; anything else
 * degrades to workspace scope rather than failing the run.
 */
export function normalizeRunIsolation(body = {}) {
  const iso = body && typeof body === "object" ? body.isolation : null;
  if (iso && iso.kind === "worktree" && typeof iso.cwd === "string") {
    const cwd = iso.cwd.replace(/\/+$/, "");
    const segments = cwd.split("/").slice(1);
    if (cwd.startsWith("/workspace/") && segments.length >= 2 && segments.every((seg) => /^[\w.\-]+$/.test(seg) && seg !== "." && seg !== "..")) {
      const label = typeof iso.label === "string" ? iso.label.replace(/[^\w .\-]/g, "").slice(0, 64) : "";
      return { kind: "worktree", cwd, label };
    }
  }
  return { kind: "workspace", cwd: "/workspace", label: "" };
}

/** Public per-run status shape (no proc/secrets). */
export function publicRunState(run) {
  if (!run) return null;
  return {
    runId: run.runId,
    turnId: run.turnId,
    startedAt: new Date(run.startedAt).toISOString(),
    detached: !!run.detached,
    stopRequested: !!run.stopRequested,
    isolation: run.isolation ? run.isolation.kind : "workspace",
    cwd: run.isolation ? run.isolation.cwd : "/workspace",
    label: run.isolation ? run.isolation.label || "" : "",
    sessionId: run.sessionId || null,
  };
}

/**
 * Keyed run registry for one workspace. reserve() is synchronous and atomic:
 * cap, exclusivity, cwd and session conflicts are decided and the run is
 * inserted in the same tick.
 */
export class RunRegistry {
  constructor(cap = RUN_CONCURRENCY_DEFAULT) {
    this.cap = normalizeRunConcurrency(cap);
    this.runs = new Map(); // runId -> run record, insertion order = start order
  }
  get size() { return this.runs.size; }
  get(runId) { return this.runs.get(runId) || null; }
  list() { return [...this.runs.values()]; }
  /** Earliest active run — the legacy w.run mirror. */
  primary() { return this.runs.values().next().value || null; }
  hasWorkspaceRun() { return this.list().some((r) => !r.isolation || r.isolation.kind === "workspace"); }
  reserve(run) {
    const iso = run.isolation || { kind: "workspace", cwd: "/workspace" };
    if (this.runs.has(run.runId)) return { ok: false, code: "duplicate-run", error: "run id already active" };
    if (iso.kind === "workspace" && this.size > 0) {
      return { ok: false, code: "workspace-busy", error: "an agent is already running" };
    }
    if (iso.kind !== "workspace" && this.hasWorkspaceRun()) {
      return { ok: false, code: "workspace-busy", error: "a workspace run is active; isolated runs cannot start beside it" };
    }
    if (this.size >= this.cap) {
      return { ok: false, code: "concurrency-cap", error: "concurrent run cap reached (" + this.cap + " per workspace)" };
    }
    if (iso.kind === "worktree" && this.list().some((r) => r.isolation && r.isolation.cwd === iso.cwd)) {
      return { ok: false, code: "cwd-conflict", error: "another run is already active in " + iso.cwd };
    }
    if (run.providerKey && this.list().some((r) => r.providerKey && r.providerKey !== run.providerKey)) {
      return { ok: false, code: "provider-conflict", error: "concurrent runs must share one provider/model config (gateway routes per workspace); this run's provider differs from an active run" };
    }
    if (run.sessionId && this.list().some((r) => r.sessionId && r.sessionId === run.sessionId)) {
      return { ok: false, code: "session-conflict", error: "another active run is using this session" };
    }
    this.runs.set(run.runId, run);
    return { ok: true };
  }
  release(runId) {
    const run = this.runs.get(runId) || null;
    this.runs.delete(runId);
    return run;
  }
}

/** Lazily attach the registry to a workspace record and mirror the primary run. */
export function runRegistryFor(w) {
  if (!w.runs || !(w.runs instanceof RunRegistry)) {
    w.runs = new RunRegistry(runConcurrencyCap());
    if (w.run && w.run.runId) w.runs.runs.set(w.run.runId, w.run); // adopt a pre-registry run
  }
  w.run = w.runs.primary();
  return w.runs;
}

export const activeRuns = (w) => (w && w.runs instanceof RunRegistry ? w.runs.list() : w && w.run ? [w.run] : []);

/** daemonState run fields: legacy running/activeRunId plus the full list. */
export function daemonRunState(w) {
  const runs = activeRuns(w);
  return {
    running: runs.length > 0,
    activeRunId: runs.length ? runs[0].runId : null,
    runCount: runs.length,
    runs: runs.map(publicRunState),
    maxConcurrentRuns: w && w.runs instanceof RunRegistry ? w.runs.cap : runConcurrencyCap(),
  };
}

/** Stamp run attribution onto an NDJSON frame (never overwrites an existing runId). */
export function attributeRunEvent(ev, runId) {
  if (ev && typeof ev === "object" && runId && !ev.runId) ev.runId = runId;
  return ev;
}

/**
 * Provider-routing fingerprint for concurrency compatibility. Hashes shape +
 * identity (never returns raw credentials): concurrent runs must match it
 * exactly because the gateway serves one routing config per workspace.
 */
export function providerFingerprint(secrets, plan) {
  const t = secrets && secrets.translator;
  const shape = t
    ? { kind: "translator", protocol: t.protocol || "", baseUrl: t.baseUrl || "", model: t.model || "", key: t.apiKey ? crypto.createHash("sha256").update(String(t.apiKey)).digest("hex").slice(0, 12) : "", routing: t.routing ? JSON.stringify(t.routing.candidates || t.routing) : "" }
    : { kind: "anthropic", key: secrets && secrets.anthropic ? crypto.createHash("sha256").update(String(secrets.anthropic)).digest("hex").slice(0, 12) : "" };
  shape.plan = plan ? plan.fingerprint || "" : "";
  return crypto.createHash("sha256").update(JSON.stringify(shape)).digest("hex").slice(0, 24);
}

/** Request-level provider identity for reservation-time conflict checks (key hashed, never stored raw). */
export function providerRequestKey(body = {}, plan = null) {
  const p = (body && body.provider) || {};
  const shape = {
    profileId: p.profileId || "", useActiveProfile: !!p.useActiveProfile, kind: p.kind || "", protocol: p.protocol || "",
    baseUrl: p.baseUrl || "", model: p.model || "", routing: p.routing ? JSON.stringify(p.routing) : "",
    key: p.apiKey ? crypto.createHash("sha256").update(String(p.apiKey)).digest("hex").slice(0, 12) : "",
    plan: plan ? plan.fingerprint || "" : "",
  };
  return crypto.createHash("sha256").update(JSON.stringify(shape)).digest("hex").slice(0, 24);
}

/**
 * Which runs a stop request targets, and whether the legacy in-VM pkill is
 * safe (only when every active run is being stopped — pkill matches all
 * claude processes in the VM).
 */
export function stopRunPlan(w, runId = null) {
  const runs = activeRuns(w);
  const targets = runId ? runs.filter((r) => r.runId === runId) : runs;
  return { targets, pkill: targets.length > 0 && targets.length === runs.length };
}

/**
 * Terminate a run proc that may be paused. A paused run is SIGSTOPped and
 * SIGTERM stays pending on a stopped proc until SIGCONT, so stop must
 * unfreeze first (SIGCONT is harmless on a running proc), then SIGTERM,
 * then SIGKILL after graceMs if it still has not exited (SIGKILL kills
 * even a stopped proc). The escalation timer is cancelled on close/exit
 * and unref'd so it never keeps the daemon alive. Returns the timer, or
 * null when there is no killable proc.
 */
export function terminateRunProc(proc, { graceMs = 5000 } = {}) {
  if (!proc || typeof proc.kill !== "function") return null;
  const grace = Number.isFinite(graceMs) ? Math.min(60000, Math.max(0, graceMs)) : 5000;
  const send = (signal) => { try { proc.kill(signal); } catch { /* already gone */ } };
  send("SIGCONT");
  send("SIGTERM");
  const timer = setTimeout(() => send("SIGKILL"), grace);
  timer.unref?.();
  if (typeof proc.once === "function") {
    const cancel = () => clearTimeout(timer);
    proc.once("close", cancel);
    proc.once("exit", cancel);
  }
  return timer;
}

/**
 * Nudges queued for gateway injection, tagged by run. The gateway cannot
 * attribute a Messages request to a run, so with several runs active the
 * queue is held (journal events already surfaced them) rather than injected
 * into whichever run happens to call next.
 */
/**
 * Messages the user sends while a run is working. They wait on the run itself and
 * go out with that run's next model request; a run that ends first hands them
 * back, so nothing the user typed is lost.
 */
export const MAX_WAITING_MESSAGES = 20;
export function queueUserMessage(run, text, id) {
  const waiting = (run.userMessages ||= []);
  if (waiting.length >= MAX_WAITING_MESSAGES) return false;
  waiting.push({ id, text });
  return true;
}
/** Empties the queue into one note for the model, or null when nothing waits. */
export function takeUserMessages(run) {
  const waiting = run?.userMessages || [];
  if (!waiting.length) return null;
  run.userMessages = [];
  return { ids: waiting.map((m) => m.id), note: "[New message from the user while you work. Take it into account from here on; it overrides earlier instructions where they conflict.]\n" + waiting.map((m) => m.text).join("\n\n") };
}

export function drainNudgesForGateway(w) {
  const queued = w && Array.isArray(w.pendingNudges) ? w.pendingNudges : [];
  if (!queued.length) return [];
  if (activeRuns(w).length > 1) { w.pendingNudges = []; return []; }
  w.pendingNudges = [];
  return queued.map((n) => (typeof n === "string" ? n : n && n.text ? String(n.text) : "")).filter(Boolean);
}
