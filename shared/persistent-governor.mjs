/**
 * Persistent Mode governor (focus plan 2026-12-18, lane 2).
 *
 * Owns the safety envelope for a long-horizon run so the engine loop can be
 * autonomous inside it:
 *  - budget enforcement: time / token / cost ceilings with an exact cutoff
 *    (elapsed >= ceiling), graceful checkpoint-then-stop, and a stop that is
 *    deferred until in-flight writes drain — never mid-write corruption;
 *  - progress heartbeat + stall detection: no progress inside the window
 *    emits a replan signal; repeated consecutive stalls escalate to a pause
 *    with a report instead of burning compute forever;
 *  - approval gates ONLY for destructive/external actions (reuses the
 *    shared tool-risk tiers); everything else passes through autonomously;
 *  - kill switch + pause/resume: immediate, journaled; paused time does not
 *    count against the budget or the stall window;
 *  - scope guard: an action whose path/origin is outside the territory
 *    declared at run start pauses the run and is flagged.
 *
 * Contract with the engine lane (shared/persistent-mode.mjs): the budget
 * spec is { durationMs | untilDone: true, tokenCeiling?, costCeiling? }.
 * The engine constructs one governor per run, calls tick() on its loop
 * cadence, recordProgress() on real progress, recordUsage() per model call,
 * checkAction() before executing a tool, and wraps file writes in
 * guardWrite(). Journal/checkpoint/signal are injected callbacks so this
 * module stays pure and clock-acceleratable in tests.
 */
import { classifyToolRisk, HIGH_STAKES_ACTION } from "./tool-risk.mjs";

export const MAX_DURATION_MS = 24 * 60 * 60 * 1000; // plan: 10m–24h or until-done
export const DEFAULT_STALL_WINDOW_MS = 5 * 60 * 1000;
export const DEFAULT_MAX_STALLS = 2; // replans allowed before escalation

const finitePositive = (v) => Number.isFinite(v) && v > 0;

/** Validate + normalize a budget spec; throws on anything ambiguous. */
export function normalizeBudget(spec = {}) {
  if (!spec || typeof spec !== "object") throw new Error("budget spec required");
  const untilDone = spec.untilDone === true;
  const hasDuration = spec.durationMs != null;
  if (untilDone === hasDuration) throw new Error("budget needs exactly one of durationMs or untilDone: true");
  let durationMs = null;
  if (hasDuration) {
    if (!finitePositive(spec.durationMs)) throw new Error("durationMs must be a positive number");
    if (spec.durationMs > MAX_DURATION_MS) throw new Error(`durationMs exceeds the 24h persistent-mode cap (${MAX_DURATION_MS}ms)`);
    durationMs = spec.durationMs;
  }
  const ceiling = (name) => {
    if (spec[name] == null) return null;
    if (!finitePositive(spec[name])) throw new Error(`${name} must be a positive number when set`);
    return spec[name];
  };
  // Canonical persistent budget spells it costCeilingUsd (persistent-mode);
  // the governor's own costCeiling is the legacy alias. Accepting only the
  // alias silently dropped the cost bound in production wiring, where the
  // normalized spec budget is passed straight through.
  const costCeiling = ceiling("costCeiling");
  const costCeilingUsd = ceiling("costCeilingUsd");
  if (costCeiling != null && costCeilingUsd != null && costCeiling !== costCeilingUsd) {
    throw new Error("costCeiling and costCeilingUsd disagree");
  }
  return { durationMs, untilDone, tokenCeiling: ceiling("tokenCeiling"), costCeiling: costCeiling ?? costCeilingUsd };
}

/** Lexical path normalization (no fs): resolves "." / "..", unifies slashes. */
export function normalizePath(p) {
  const raw = String(p ?? "").replace(/\\/g, "/");
  const absolute = raw.startsWith("/");
  const parts = [];
  for (const seg of raw.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") { if (parts.length && parts[parts.length - 1] !== "..") parts.pop(); else if (!absolute) parts.push(".."); }
    else parts.push(seg);
  }
  return (absolute ? "/" : "") + parts.join("/") || (absolute ? "/" : ".");
}

const underPath = (child, root) => child === root || child.startsWith(root.endsWith("/") ? root : root + "/");

function originOf(url) {
  try { return new URL(String(url)).origin; } catch { return null; }
}

export class PersistentGovernor {
  /**
   * @param {object} opts
   * @param {object} opts.budget { durationMs|untilDone, tokenCeiling?, costCeiling? }
   * @param {{paths?: string[], origins?: string[]}} [opts.territory] declared at run start
   * @param {{windowMs?: number, maxStalls?: number}} [opts.stall]
   * @param {string} [opts.cwd] base for resolving relative action paths
   * @param {() => number} [opts.now] injectable clock (accelerated in tests)
   * @param {(event: object) => void} [opts.journal] e.g. RunJournal append
   * @param {(reason: string) => Promise<void>|void} [opts.onCheckpoint]
   * @param {(signal: object) => void} [opts.onSignal] replan/escalate/etc.
   */
  constructor({ budget, territory = {}, stall = {}, cwd = null, now = Date.now, journal = null, onCheckpoint = null, onSignal = null, initialElapsedMs = 0 } = {}) {
    this.budget = normalizeBudget(budget);
    this.territory = {
      paths: (territory.paths ?? []).map((p) => normalizePath(p)),
      origins: (territory.origins ?? []).map((o) => originOf(o) ?? String(o)).filter(Boolean),
    };
    this.stallWindowMs = finitePositive(stall.windowMs) ? stall.windowMs : DEFAULT_STALL_WINDOW_MS;
    this.maxStalls = Number.isInteger(stall.maxStalls) && stall.maxStalls >= 0 ? stall.maxStalls : DEFAULT_MAX_STALLS;
    this.cwd = cwd ? normalizePath(cwd) : null;
    this.now = now;
    this.journal = journal;
    this.onCheckpoint = onCheckpoint;
    this.onSignal = onSignal;

    this.state = "idle"; // idle|running|paused|stopping|stopped|killed
    this.pauseReason = null;
    this.stopReason = null;
    this.startedAt = null;
    this.pausedTotalMs = 0;
    // Active time already consumed before this governor existed (daemon
    // restart / checkpoint restore). Without it the mid-chain deadline
    // reset to the full budget on every restart: 59m into a 60m run, a
    // fresh governor granted another 60m before its cutoff could fire.
    this.seedElapsedMs = 0;
    if (initialElapsedMs != null && initialElapsedMs !== 0) this.seedElapsed(initialElapsedMs);
    this.pausedAt = null;
    this.lastProgressAt = null;
    this.lastProgress = null;
    this.consecutiveStalls = 0;
    this.totalStalls = 0;
    this.tokensUsed = 0;
    this.costUsed = 0;
    this.writesInFlight = 0;
    this.events = [];
    this._warned = new Set();
    this._stopPromise = null;
    this._drainWaiters = [];
  }

  _emit(type, detail = {}) {
    const event = { type: `governor.${type}`, at: this.now(), state: this.state, ...detail };
    this.events.push(event);
    try { this.journal?.(event); } catch { /* journaling must never break the run */ }
    try { this.onSignal?.(event); } catch { /* same */ }
    return event;
  }

  start() {
    if (this.state !== "idle") throw new Error(`governor already started (state: ${this.state})`);
    this.state = "running";
    this.startedAt = this.now();
    this.lastProgressAt = this.startedAt;
    this._emit("started", { budget: this.budget, territory: this.territory });
    return this.snapshot();
  }

  /**
   * Restore already-consumed active time (replaces any prior seed). Pre-start only: seeding a live
   * governor would be a silent clock reset, so it throws instead.
   */
  seedElapsed(ms) {
    if (this.state !== "idle") throw new Error("seedElapsed must be called before start");
    if (!Number.isFinite(ms) || ms < 0) throw new Error("seedElapsed requires a finite non-negative ms");
    this.seedElapsedMs = ms;
    return this.seedElapsedMs;
  }

  /**
   * Exclude a slept/offline span the engine detected via heartbeat gap:
   * the budget clock and stall window both freeze across it, matching the
   * engine's active-time accounting (sleep never consumes the deadline).
   */
  excludeElapsed(ms) {
    if (!Number.isFinite(ms) || ms < 0) throw new Error("excludeElapsed requires a finite non-negative ms");
    // Only a running clock can have counted the slept span. A paused
    // governor is already frozen at pausedAt and resume() accounts the
    // whole paused span — excluding here too would double-count the sleep
    // and refund active budget (deadline reset). Idle/stopped likewise.
    if (this.state !== "running") return this.elapsedMs();
    // Never exclude more than has elapsed: over-exclusion would clamp
    // elapsed at 0 and silently extend the deadline into the future.
    const applied = Math.min(ms, this.elapsedMs());
    this.pausedTotalMs += applied;
    if (this.lastProgressAt != null) this.lastProgressAt += applied;
    return this.elapsedMs();
  }

  /** Active (non-paused) elapsed time. Paused/killed/stopped time is frozen. */
  elapsedMs(at = this.now()) {
    if (this.startedAt == null) return this.seedElapsedMs;
    const end = this.pausedAt ?? at;
    return Math.max(0, this.seedElapsedMs + end - this.startedAt - this.pausedTotalMs);
  }

  remaining() {
    const elapsedMs = this.elapsedMs();
    return {
      elapsedMs,
      durationMs: this.budget.durationMs,
      timeRemainingMs: this.budget.durationMs == null ? null : Math.max(0, this.budget.durationMs - elapsedMs),
      tokensUsed: this.tokensUsed,
      tokenCeiling: this.budget.tokenCeiling,
      tokensRemaining: this.budget.tokenCeiling == null ? null : Math.max(0, this.budget.tokenCeiling - this.tokensUsed),
      costUsed: this.costUsed,
      costCeiling: this.budget.costCeiling,
      costRemaining: this.budget.costCeiling == null ? null : Math.max(0, this.budget.costCeiling - this.costUsed),
    };
  }

  _exhaustedCeiling() {
    const r = this.remaining();
    if (r.durationMs != null && r.elapsedMs >= r.durationMs) return "time";
    if (r.tokenCeiling != null && r.tokensUsed >= r.tokenCeiling) return "tokens";
    // Cost accumulates in binary floating point: ten $0.10 increments sum to
    // 0.9999999999999999, so a strict >= overshoots a $1.00 ceiling by a
    // whole increment. A relative epsilon far below one cent restores the
    // exact cutoff without ever stopping measurably early.
    if (r.costCeiling != null && r.costUsed >= r.costCeiling - 1e-9 * Math.max(1, r.costCeiling)) return "cost";
    return null;
  }

  _warnIfNearCeiling() {
    const r = this.remaining();
    const checks = [
      ["time", r.durationMs, r.elapsedMs],
      ["tokens", r.tokenCeiling, r.tokensUsed],
      ["cost", r.costCeiling, r.costUsed],
    ];
    for (const [name, ceiling, used] of checks) {
      if (ceiling != null && used >= ceiling * 0.8 && used < ceiling && !this._warned.has(name)) {
        this._warned.add(name);
        this._emit("budget-warning", { ceiling: name, used, limit: ceiling });
      }
    }
  }

  /**
   * Graceful stop: checkpoint, then stop. If writes are in flight the stop
   * is deferred until they drain — the cutoff decision is immediate (no new
   * actions pass checkAction), the state lands in "stopped" only after the
   * checkpoint completes. Idempotent; returns the shared stop promise.
   */
  requestStop(reason = "budget-exhausted") {
    if (this._stopPromise) return this._stopPromise;
    if (this.state === "killed" || this.state === "stopped") return Promise.resolve(this.snapshot());
    this.stopReason = reason;
    this.state = "stopping";
    this._emit("stopping", { reason, writesInFlight: this.writesInFlight });
    this._stopPromise = (async () => {
      while (this.writesInFlight > 0) await new Promise((res) => this._drainWaiters.push(res));
      let checkpointError = null;
      try { await this.onCheckpoint?.(reason); } catch (e) { checkpointError = String(e?.message ?? e); }
      if (this.state === "stopping") this.state = "stopped";
      this._emit("stopped", { reason, checkpointError, usage: this.remaining() });
      return this.snapshot();
    })();
    return this._stopPromise;
  }

  /** Resolves when a requested stop has fully landed (checkpoint included). */
  settled() { return this._stopPromise ?? Promise.resolve(this.snapshot()); }

  /** Record model usage; crossing a ceiling triggers the exact cutoff. */
  recordUsage({ tokens = 0, cost = 0 } = {}) {
    if (!Number.isFinite(tokens) || tokens < 0 || !Number.isFinite(cost) || cost < 0) throw new Error("usage tokens/cost must be non-negative numbers");
    this.tokensUsed += tokens;
    this.costUsed += cost;
    this._warnIfNearCeiling();
    const ceiling = this.state === "running" ? this._exhaustedCeiling() : null;
    if (ceiling) {
      this._emit("budget-exhausted", { ceiling, usage: this.remaining() });
      this.requestStop(`budget-${ceiling}`);
    }
    return this.remaining();
  }

  /** Real progress heartbeat: resets the stall window and the stall streak. */
  recordProgress(kind = "progress", detail = null) {
    this.lastProgressAt = this.now();
    this.lastProgress = { kind, detail, at: this.lastProgressAt };
    this.consecutiveStalls = 0;
    return this.lastProgress;
  }

  /**
   * Engine-loop cadence check. Budget cutoff is exact: at elapsed ==
   * durationMs the run stops, one ms before it does not. Stall: a full
   * window with no progress emits one replan signal and opens a fresh
   * window; stalls beyond maxStalls escalate to pause + report.
   */
  tick() {
    if (this.state !== "running") return { state: this.state, action: "none" };
    this._warnIfNearCeiling();
    const ceiling = this._exhaustedCeiling();
    if (ceiling) {
      this._emit("budget-exhausted", { ceiling, usage: this.remaining() });
      this.requestStop(`budget-${ceiling}`);
      return { state: this.state, action: "stop", reason: `budget-${ceiling}` };
    }
    const stalledMs = this.now() - this.lastProgressAt;
    if (stalledMs >= this.stallWindowMs) {
      // Count every full window that elapsed, not one per tick: with a
      // sparse engine cadence (tick every 35s, window 10s) one-per-tick
      // counting delayed escalation from 30s to 105s of zero progress.
      // Advancing by whole windows preserves the window phase, so a replan
      // still gets its full next window.
      const windows = Math.floor(stalledMs / this.stallWindowMs);
      this.consecutiveStalls += windows;
      this.totalStalls += windows;
      this.lastProgressAt += windows * this.stallWindowMs;
      if (this.consecutiveStalls > this.maxStalls) {
        const report = this.report(`stalled ${this.consecutiveStalls} consecutive windows (${this.stallWindowMs}ms each) with no progress`);
        this._emit("escalated", { stalls: this.consecutiveStalls, report });
        this.pause("stall-escalation");
        return { state: this.state, action: "escalate", report };
      }
      this._emit("stall-replan", { stall: this.consecutiveStalls, maxStalls: this.maxStalls, lastProgress: this.lastProgress });
      return { state: this.state, action: "replan", stall: this.consecutiveStalls };
    }
    return { state: this.state, action: "continue", remaining: this.remaining() };
  }

  pause(reason = "user") {
    if (this.state !== "running") return this.snapshot();
    this.state = "paused";
    this.pauseReason = reason;
    this.pausedAt = this.now();
    this._emit("paused", { reason });
    return this.snapshot();
  }

  resume() {
    if (this.state !== "paused") return this.snapshot();
    const pausedFor = this.now() - this.pausedAt;
    this.pausedTotalMs += pausedFor;
    this.pausedAt = null;
    this.pauseReason = null;
    this.state = "running";
    this.lastProgressAt = this.now(); // stall window restarts on resume
    this._emit("resumed", { pausedForMs: pausedFor });
    return this.snapshot();
  }

  /**
   * Kill switch: immediate and journaled. State flips synchronously so no
   * further action passes; an in-flight write is never interrupted, the
   * checkpoint runs once writes drain.
   */
  kill(reason = "user") {
    if (this.state === "killed" || this.state === "stopped") return this.snapshot();
    this.state = "killed";
    this.stopReason = `killed:${reason}`;
    this._emit("killed", { reason, writesInFlight: this.writesInFlight, usage: this.remaining() });
    if (!this._stopPromise) {
      this._stopPromise = (async () => {
        while (this.writesInFlight > 0) await new Promise((res) => this._drainWaiters.push(res));
        try { await this.onCheckpoint?.(this.stopReason); } catch { /* kill never blocks on checkpoint */ }
        this._emit("checkpoint-after-kill", { reason });
        return this.snapshot();
      })();
    }
    return this.snapshot();
  }

  /** Wrap a file write so budget/kill stops drain it instead of corrupting it. */
  async guardWrite(fn) {
    this.writesInFlight += 1;
    try { return await fn(); }
    finally {
      this.writesInFlight -= 1;
      if (this.writesInFlight === 0) this._drainWaiters.splice(0).forEach((res) => res());
    }
  }

  _resolveActionPath(p) {
    const norm = normalizePath(p);
    if (norm.startsWith("/")) return norm;
    if (this.cwd) return normalizePath(`${this.cwd}/${norm}`);
    return norm;
  }

  _scopeViolation(action) {
    const rawPath = action.path ?? action.input?.path ?? action.input?.file_path ?? null;
    if (rawPath != null && this.territory.paths.length) {
      const resolved = this._resolveActionPath(rawPath);
      if (!this.territory.paths.some((root) => underPath(resolved, root))) {
        return { kind: "path", value: String(rawPath), resolved, territory: this.territory.paths };
      }
    }
    const rawUrl = action.url ?? action.input?.url ?? null;
    if (rawUrl != null && this.territory.origins.length) {
      const origin = originOf(rawUrl);
      if (!origin || !this.territory.origins.includes(origin)) {
        return { kind: "origin", value: String(rawUrl), resolved: origin, territory: this.territory.origins };
      }
    }
    return null;
  }

  /**
   * Gate one proposed action. Returns { decision, risk, reasons } where
   * decision is "allow" | "approval-required" | "paused-scope" | "blocked".
   * Only destructive/external actions need approval; read/write/execute
   * inside the declared territory pass autonomously. Pass { approved: true }
   * after the user approves a previously gated action.
   */
  checkAction(action = {}, { approved = false } = {}) {
    const name = String(action.name ?? "");
    const input = action.input ?? {};
    const risk = classifyToolRisk(name, input);
    if (this.state !== "running") {
      return { decision: "blocked", risk, reasons: [`governor state is ${this.state}`] };
    }
    const ceiling = this._exhaustedCeiling();
    if (ceiling) {
      this._emit("budget-exhausted", { ceiling, usage: this.remaining() });
      this.requestStop(`budget-${ceiling}`);
      return { decision: "blocked", risk, reasons: [`budget ceiling reached: ${ceiling}`] };
    }
    const violation = this._scopeViolation(action);
    if (violation) {
      this._emit("scope-violation", { action: name, violation });
      this.pause("scope-violation");
      return { decision: "paused-scope", risk, reasons: [`${violation.kind} ${violation.value} is outside the declared territory`], violation };
    }
    const descriptive = [name, input.command, input.description, action.description].filter((v) => typeof v === "string").join(" ");
    const highStakes = HIGH_STAKES_ACTION.test(descriptive);
    if ((risk === "destructive_or_external" || highStakes) && !approved) {
      const reasons = [risk === "destructive_or_external" ? "destructive/external tool risk" : "high-stakes action"];
      this._emit("approval-required", { action: name, risk, reasons });
      return { decision: "approval-required", risk, reasons };
    }
    return { decision: "allow", risk, reasons: approved ? ["user approved"] : ["autonomous: inside territory, not destructive/external"] };
  }

  snapshot() {
    return {
      state: this.state,
      pauseReason: this.pauseReason,
      stopReason: this.stopReason,
      budget: this.budget,
      territory: this.territory,
      remaining: this.remaining(),
      consecutiveStalls: this.consecutiveStalls,
      totalStalls: this.totalStalls,
      lastProgress: this.lastProgress,
      writesInFlight: this.writesInFlight,
    };
  }

  /** Human/verified-final-report summary of where the run stands and why. */
  report(headline = null) {
    const r = this.remaining();
    const lines = [
      headline ?? `Persistent run ${this.state}${this.stopReason ? ` (${this.stopReason})` : ""}${this.pauseReason ? ` (${this.pauseReason})` : ""}`,
      `  elapsed ${(r.elapsedMs / 1000).toFixed(1)}s${r.durationMs != null ? ` / ${(r.durationMs / 1000).toFixed(1)}s budget` : " (until-done)"}`,
      `  tokens ${r.tokensUsed}${r.tokenCeiling != null ? ` / ${r.tokenCeiling}` : ""} · cost ${r.costUsed}${r.costCeiling != null ? ` / ${r.costCeiling}` : ""}`,
      `  stalls ${this.totalStalls} total, ${this.consecutiveStalls} consecutive · last progress ${this.lastProgress ? `${this.lastProgress.kind} @${this.lastProgress.at}` : "none recorded"}`,
    ];
    return lines.join("\n");
  }
}
