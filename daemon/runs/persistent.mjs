// Persistent Mode run engine (daemon-owned long-running agent).
//
// One engine = one persistent run: chained trajectories (each chain is one
// detached run through the normal startRun machinery, injected here as
// executeChain) seeded by the previous chain's handoff, with no human
// oversight between chains. State is checkpointed into the Astra run
// journal (persistent.* frames, see shared/persistent-mode.mjs) at every
// chain boundary and state change, so tab close changes nothing and a
// daemon restart resumes from reducePersistentEvents(frames).
//
// Budget clock is ACTIVE time: user pause and machine sleep (heartbeat
// gap, or executor reporting heartbeat-lost) freeze it. Ceilings are
// enforced between chains; the governor lane may interrupt mid-chain.
//
// No imports from the daemon entrypoint; clock/timers/executor/journal are
// injected seams (accelerated-clock tests drive tick() by hand).
import {
  PERSISTENT_PHASES,
  buildPersistentChainPrompt,
  emptyHandoff,
  isPersistentTerminal,
  normalizeHandoff,
  normalizePersistentCheckpoint,
  parsePersistentOutcome,
  persistentBudgetStatus,
  persistentChainLinkEvent,
  persistentCheckpointEvent,
  persistentHeartbeatEvent,
  persistentStateEvent,
  persistentStatusView,
} from "../../shared/persistent-mode.mjs";

/** Persistent terminal state -> journal/queue terminal status. */
export const PERSISTENT_JOURNAL_STATUS = Object.freeze({
  done: "done",
  "budget-exhausted": "done", // completed its budget; reason carries the distinction
  stopped: "stopped",
  error: "error",
});

const SLEEP_KINDS = new Set(["sleep", "heartbeat-lost", "runner-offline", "vm-offline"]);
const isSleepError = (e) => !!e && (SLEEP_KINDS.has(e.kind) || e.code === "HEARTBEAT_LOST");

export class PersistentRunEngine {
  /**
   * deps: {
   *   persistentId, workspaceId, spec (normalized), journal?,
   *   executeChain({prompt, chainIndex, handoff, contextRefs, signal, reportPhase})
   *     -> {runId, status, text, tokens, costUsd, artifacts?, nextStep?},
   *   restored? (reducePersistentEvents output to resume from),
   *   now?, setIntervalFn?, clearIntervalFn?, sleep?,
   *   onEvent?(frame), onCheckpoint?(checkpoint),
   *   maxConsecutiveFailures?, maxSleepRetries?,
   * }
   */
  constructor(deps = {}) {
    if (!deps.spec || !deps.spec.budget) throw new Error("persistent engine needs a normalized spec");
    if (typeof deps.executeChain !== "function") throw new Error("persistent engine needs executeChain");
    this.persistentId = deps.persistentId;
    this.workspaceId = deps.workspaceId || null;
    this.spec = deps.spec;
    this.journal = deps.journal || null;
    this.executeChain = deps.executeChain;
    this.now = deps.now || Date.now;
    this.setIntervalFn = deps.setIntervalFn || ((fn, ms) => { const t = setInterval(fn, ms); t.unref?.(); return t; });
    this.clearIntervalFn = deps.clearIntervalFn || clearInterval;
    this.sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.onEvent = deps.onEvent || null;
    this.governor = deps.governor || null; // PersistentGovernor (optional envelope)
    this.stallDetector = deps.stallDetector || null; // Pillar 1 multi-signal detector
    this.barrierGovernor = deps.barrierGovernor || null; // Pillar 1 output-reserve barrier
    this.onLearningOutcome = deps.onLearningOutcome || null; // learning loop sink
    this.activeClock = deps.activeClock || null; // Pillar 1 ActiveClock (optional)
    this._governorFinish = null;
    this.onCheckpoint = deps.onCheckpoint || null;
    this.maxConsecutiveFailures = deps.maxConsecutiveFailures ?? 3;
    this.maxSleepRetries = deps.maxSleepRetries ?? 1000;

    const r = deps.restored || null;
    this.state = r && !isPersistentTerminal(r.state) ? "paused" : "queued";
    this.phase = null;
    this.reason = r ? "resumed from checkpoint" : null;
    this.nextChain = r ? Math.max(r.chainIndex || 0, r.usage?.chains || 0) : 0;
    this.usage = r
      ? { elapsedMs: r.usage.elapsedMs || 0, tokens: r.usage.tokens || 0, costUsd: r.usage.costUsd || 0, chains: r.usage.chains || 0 }
      : { elapsedMs: 0, tokens: 0, costUsd: 0, chains: 0 };
    this.handoff = r ? normalizeHandoff(r.handoff) : emptyHandoff();
    this.lastRunId = r ? r.lastRunId : null;
    this.startedAt = r && r.startedAt ? r.startedAt : this.now();
    this.updatedAt = this.now();
    this.deadlineAt = null;

    if (this.activeClock) {
      if (this.activeClock.elapsedMs < this.usage.elapsedMs)
        this.activeClock.elapsedMs = this.usage.elapsedMs;
      try { this.activeClock.sleep(); } catch {}
    }
    this.pauseRequested = false;
    this.stopRequested = false;
    // Failure caps survive restart: restore the counters from the checkpoint
    // (clamped — restored state may not have passed through normalize).
    const clampCounter = (v) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.min(1_000_000, Math.max(0, Math.floor(n))) : 0;
    };
    this.consecutiveFailures = r ? clampCounter(r.consecutiveFailures) : 0;
    this.sleepRetries = r ? clampCounter(r.sleepRetries) : 0;
    this.loopPromise = null;
    this._waiters = [];
    this._abort = null;
    this._segmentStart = null;   // wall time current active segment began
    this._segmentSleepMs = 0;    // sleep excluded inside the segment
    this._lastTickAt = null;
    this._timer = null;
    this._journalFinished = false;
  }

  get active() { return !!this.loopPromise && !isPersistentTerminal(this.state); }

  /** Active elapsed including the in-flight segment (sleep excluded). */
  elapsedMs() {
    if (this.activeClock) {
      // ActiveClock discards suspend/sleep gaps > maxGapMs itself;
      // explicit sleep()/wake() covers pause/sleeping states.
      try { return Math.round(this.activeClock.tick()); } catch { /* fall through */ }
    }
    if (this._segmentStart == null) return this.usage.elapsedMs;
    return this.usage.elapsedMs + Math.max(0, this.now() - this._segmentStart - this._segmentSleepMs);
  }

  budgetStatus() {
    return persistentBudgetStatus(this.spec.budget, { ...this.usage, elapsedMs: this.elapsedMs() });
  }

  snapshot() {
    const elapsedMs = this.elapsedMs();
    const remaining = this.spec.budget.durationMs == null
      ? null
      : Math.max(0, this.spec.budget.durationMs - elapsedMs);
    const live = this._segmentStart != null;
    // Durable state reflects user intent, not just loop position: a pause/
    // stop requested mid-chain must checkpoint as paused/stopped at once,
    // or daemon death before the loop parks leaves "running" on disk and
    // boot auto-resumes a run the user parked. Resume from a parked loop
    // is likewise durable before the loop wakes.
    const durableState = isPersistentTerminal(this.state) ? this.state
      : this.stopRequested ? "stopped"
      : this.pauseRequested ? "paused"
      : this.state === "paused" && this.loopPromise ? "running"
      : this.state;
    const durableReason = durableState === "stopped" && this.stopReason ? this.stopReason
      : durableState === "paused" && this.pauseReason ? this.pauseReason
      : this.reason;
    return normalizePersistentCheckpoint({
      persistentId: this.persistentId,
      workspaceId: this.workspaceId,
      objective: this.spec.objective,
      state: durableState,
      phase: this.phase,
      chainIndex: this.nextChain,
      budget: this.spec.budget,
      contextRefs: this.spec.contextRefs,
      handoff: this.handoff,
      usage: { ...this.usage, elapsedMs },
      lastRunId: this.lastRunId,
      consecutiveFailures: this.consecutiveFailures,
      sleepRetries: this.sleepRetries,
      startedAt: this.startedAt,
      deadlineAt: remaining == null ? null : (live ? this.now() : this.updatedAt) + remaining,
      updatedAt: live ? this.now() : this.updatedAt,
      reason: durableReason,
    });
  }

  statusView() {
    return {
      ...persistentStatusView(this.snapshot(), this.now()),
      pauseRequested: this.pauseRequested,
      stopRequested: this.stopRequested,
      governor: this.governor ? this.governor.snapshot() : null,
    };
  }

  _emit(frame) {
    let out = frame;
    if (this.journal && !this._journalFinished) {
      try { out = this.journal.append(frame); } catch { /* journal finished/degraded: onEvent still fires */ }
    }
    if (this.onEvent) { try { this.onEvent(out); } catch {} }
    return out;
  }

  _checkpoint() {
    this.updatedAt = this.now();
    const cp = this.snapshot();
    this._emit(persistentCheckpointEvent(cp));
    if (this.onCheckpoint) { try { this.onCheckpoint(cp); } catch {} }
    return cp;
  }

  _setState(state, reason = null) {
    this.state = state;
    this.reason = reason;
    this._emit(persistentStateEvent({ persistentId: this.persistentId, chainIndex: this.nextChain, state, reason }));
    this._checkpoint();
  }

  _foldSegment() {
    if (this._segmentStart == null) return;
    this.usage.elapsedMs = this.elapsedMs();
    try { this.activeClock?.sleep(); } catch {}
    this._segmentStart = null;
    this._segmentSleepMs = 0;
  }

  _beginSegment() {
    try { this.activeClock?.wake(); } catch {}
    this._segmentStart = this.now();
    this._segmentSleepMs = 0;
    this._lastTickAt = this.now();
  }

  /**
   * Heartbeat tick (interval in production, manual in accelerated tests).
   * A gap >> heartbeatMs while running means the machine slept: the slept
   * span is excluded from the budget clock and a sleeping->running pair is
   * checkpointed so the timeline shows the pause honestly.
   */
  tick() {
    try { this.activeClock?.tick(); } catch {}
    const now = this.now();
    const gap = this._lastTickAt == null ? 0 : now - this._lastTickAt;
    this._lastTickAt = now;
    if (this.state !== "running" || this._segmentStart == null) return;
    const hb = this.spec.budget.heartbeatMs;
    if (gap > hb * 3) {
      const sleptMs = gap - hb;
      this._segmentSleepMs += sleptMs;
      const from = this.state;
      this.state = "sleeping";
      this._emit(persistentStateEvent({ persistentId: this.persistentId, chainIndex: this.nextChain, state: "sleeping", reason: `heartbeat lost for ${sleptMs}ms (machine sleep?)` }));
      this._checkpoint();
      this.state = from;
      this._emit(persistentStateEvent({ persistentId: this.persistentId, chainIndex: this.nextChain, state: "running", reason: "heartbeat restored; sleep excluded from budget" }));
      this._checkpoint();
      // Governor clock freezes across sleep too, then falls through so a
      // deadline genuinely crossed on wake is enforced this tick, not one
      // heartbeat later.
      try { this.governor?.excludeElapsed(sleptMs); } catch {}
    }
    if (this.governor) {
      try {
        const g = this.governor.tick();
        if (g.action === "stop") {
          // Exact ceiling cutoff mid-chain: abort the chain, finish as
          // budget-exhausted (not user-stopped) once it settles.
          this._governorFinish = { state: "budget-exhausted", reason: `governor budget cutoff (${g.reason})` };
          if (this._abort) { try { this._abort.abort(); } catch {} }
          this._wake();
        } else if (g.action === "escalate") {
          this.pause("governor stall escalation: no progress across repeated windows");
        }
      } catch {}
    }
    this._emit(persistentHeartbeatEvent({
      persistentId: this.persistentId,
      chainIndex: this.nextChain,
      phase: this.phase,
      elapsedMs: this.elapsedMs(),
      remainingMs: this.budgetStatus().remainingMs,
      lastRunId: this.lastRunId,
    }));
  }

  pause(reason = "paused by user") {
    if (isPersistentTerminal(this.state)) return this.statusView();
    try { this.governor?.pause(reason); } catch {}
    this.pauseRequested = true;
    this.pauseReason = reason;
    this._checkpoint(); // park intent durable now, not at next chain boundary
    return this.statusView();
  }

  resume() {
    try { if (this.governor?.state === "paused") this.governor.resume(); } catch {}
    this.pauseRequested = false;
    if (!isPersistentTerminal(this.state)) this._checkpoint();
    this._wake();
    return this.statusView();
  }

  /** Kill switch: aborts the in-flight chain signal, ends after it settles. */
  stop(reason = "stopped by user") {
    if (isPersistentTerminal(this.state)) return this.statusView();
    this.stopRequested = true;
    this.stopReason = reason;
    try { this.governor?.kill(reason); } catch {}
    this.pauseRequested = false;
    this._checkpoint(); // stop intent durable now; _finish re-checkpoints terminal
    if (this._abort) { try { this._abort.abort(); } catch {} }
    this._wake();
    return this.statusView();
  }

  _wake() {
    const waiters = this._waiters.splice(0);
    for (const resolve of waiters) resolve();
  }

  _wait() {
    return new Promise((resolve) => this._waiters.push(resolve));
  }

  start() {
    if (this.loopPromise) return this.loopPromise;
    try {
      if (this.governor?.state === "idle") {
        // Seed restored active time BEFORE start so the mid-chain deadline
        // is the remaining budget, not a fresh full budget per restart.
        // Clamp/isolate: a corrupt restored elapsed must not throw before
        // start() and silently leave the governor idle for the whole run.
        try { if (Number.isFinite(this.usage.elapsedMs) && this.usage.elapsedMs > 0) this.governor.seedElapsed(this.usage.elapsedMs); } catch {}
        this.governor.start();
        // Seed restored usage so ceilings survive daemon restart.
        if (this.usage.tokens || this.usage.costUsd) this.governor.recordUsage({ tokens: this.usage.tokens, cost: this.usage.costUsd });
      }
      else if (this.governor?.state === "paused") this.governor.resume();
    } catch {}
    this._timer = this.setIntervalFn(() => { try { this.tick(); } catch {} }, this.spec.budget.heartbeatMs);
    this.loopPromise = this._loop()
      .catch((e) => {
        if (!isPersistentTerminal(this.state)) this._finish("error", String(e && e.message ? e.message : e));
        return this.snapshot();
      })
      .finally(() => {
        if (this._timer) { this.clearIntervalFn(this._timer); this._timer = null; }
      });
    return this.loopPromise;
  }

  _finish(state, reason) {
    this._foldSegment();
    this.phase = null;
    this._setState(state, reason);
    if (this.journal && !this._journalFinished) {
      this._journalFinished = true;
      try {
        this.journal.finish(PERSISTENT_JOURNAL_STATUS[state] || "error", {
          persistent: true,
          persistentState: state,
          persistentReason: reason,
          chains: this.usage.chains,
        });
      } catch {}
    }
    return this.snapshot();
  }

  async _loop() {
    this._setState("running", this.reason);
    for (;;) {
      if (this._governorFinish) return this._finish(this._governorFinish.state, this._governorFinish.reason);
      if (this.stopRequested) return this._finish("stopped", this.stopReason || "stopped by user");
      if (this.pauseRequested) {
        this._foldSegment();
        this._setState("paused", this.pauseReason || "paused");
        await this._wait();
        if (this.stopRequested) return this._finish("stopped", this.stopReason || "stopped by user");
        this._setState("running", "resumed");
        continue;
      }
      const before = this.budgetStatus();
      if (this.barrierGovernor && before.remainingMs != null) {
        const act = this.barrierGovernor.step({ remainingMs: before.remainingMs });
        if (act === "OUTPUT_FINALIZE" || act === "VERIFY_AND_COMMIT_BEST") {
          return this._finish("budget-exhausted", `barrier governor ${act}: output reserve reached, delivering best verified handoff after ${this.usage.chains} chain(s)`);
        }
      }
      if (before.exhausted) {
        return this._finish("budget-exhausted", `budget exhausted (${before.exhaustedBy}) after ${this.usage.chains} chain(s)`);
      }

      const chainIndex = this.nextChain;
      const prompt = buildPersistentChainPrompt({
        objective: this.spec.objective,
        chainIndex,
        handoff: this.handoff,
        budget: this.spec.budget,
        remainingMs: before.remainingMs,
        alwaysOn: this.spec.alwaysOn === true,
      });
      this.phase = "plan";
      this._abort = new AbortController();
      const chainStartedAt = Date.now();
      this._beginSegment();
      let result;
      try {
        result = await this.executeChain({
          prompt,
          chainIndex,
          handoff: this.handoff,
          contextRefs: this.spec.contextRefs,
          signal: this._abort.signal,
          reportPhase: (phase) => {
            if (PERSISTENT_PHASES.includes(phase)) {
              this.phase = phase;
              try { this.governor?.recordProgress("phase", { phase, chainIndex }); } catch {}
              this.tick();
            }
          },
        });
      } catch (e) {
        this._foldSegment();
        this._abort = null;
        if (this.stopRequested) return this._finish("stopped", this.stopReason || "stopped by user");
        if (isSleepError(e)) {
          // Machine slept / runner went offline mid-chain: freeze the
          // budget clock, wait, retry the SAME chain (not counted).
          if (++this.sleepRetries > this.maxSleepRetries) {
            return this._finish("error", `heartbeat lost ${this.sleepRetries} times; giving up`);
          }
          this._setState("sleeping", `heartbeat lost (${e.kind || e.code}); budget clock frozen`);
          try { if (this.governor?.state === "running") this.governor.pause("heartbeat-lost"); } catch {}
          await Promise.race([this.sleep(this.spec.budget.heartbeatMs), this._wait()]);
          try {
            if (this.governor?.state === "paused" && this.governor.pauseReason === "heartbeat-lost" && !this.pauseRequested && !this.stopRequested) this.governor.resume();
          } catch {}
          if (this.stopRequested) return this._finish("stopped", this.stopReason || "stopped by user");
          this._setState("running", "heartbeat restored; retrying chain " + (chainIndex + 1));
          continue;
        }
        return this._finish("error", String(e && e.message ? e.message : e));
      }
      this._foldSegment();
      this._abort = null;
      this.sleepRetries = 0;
      result = result || {};
      // Non-finite executor usage must not poison the budget (Infinity
      // serializes to null in checkpoints and restores as 0).
      const finiteUsage = (v) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.max(0, n) : 0;
      };
      this.usage.tokens += Math.round(finiteUsage(result.tokens));
      this.usage.costUsd += finiteUsage(result.costUsd);
      this.usage.chains += 1;
      try {
        this.governor?.recordUsage({ tokens: Math.max(0, Math.round(Number(result.tokens) || 0)), cost: Math.max(0, Number(result.costUsd) || 0) });
        if (result.status !== "error" && result.status !== "failed") this.governor?.recordProgress("chain", { chainIndex, runId: result.runId || null });
        if (this.governor && (this.governor.state === "stopping" || this.governor.state === "stopped") && !this._governorFinish) {
          this._governorFinish = { state: "budget-exhausted", reason: `governor budget cutoff (${this.governor.stopReason || "ceiling"})` };
        }
      } catch {}
      this.nextChain = chainIndex + 1;
      if (result.runId) this.lastRunId = String(result.runId);
      this.phase = "verify";

      const failed = result.status === "error" || result.status === "failed";
      const outcome = parsePersistentOutcome(result.text || "");
      this.handoff = normalizeHandoff({
        summary: outcome.summary || this.handoff.summary,
        nextStep: outcome.nextStep || result.nextStep || "",
        // Union, never replace: earlier artifacts/memory stay reachable.
        artifacts: [...this.handoff.artifacts, ...(Array.isArray(result.artifacts) ? result.artifacts : [])],
        memory: [...this.handoff.memory, ...(outcome.memory || [])],
        contextRefs: this.spec.contextRefs,
      });
      // Learning loop: chain duration calibrates governor jump reserve.
      try {
        const chainMs = Date.now() - chainStartedAt;
        this.barrierGovernor?.recordStepCost(chainMs);
        this.onLearningOutcome?.({ chainMs });
      } catch {}
      this._checkpoint(); // chain-boundary checkpoint: exact resume point
      if (this.stallDetector) {
        try {
          const rho = this.spec.budget.durationMs ? Math.max(0, 1 - this.elapsedMs() / this.spec.budget.durationMs) : 1;
          const sig = this.stallDetector.observe({
            action: failed ? "chain-failed" : outcome.outcome,
            stateHash: `${this.handoff.summary}|${this.handoff.nextStep}`,
            progress: this.usage.chains + (outcome.outcome === "done" ? 1 : 0),
            rho,
          });
          if (sig.trigger) {
            this.handoff = normalizeHandoff({ ...this.handoff,
              nextStep: "Stall detected: abandon the current approach, backtrack to the last verified checkpoint, and replan with a different strategy. " + (this.handoff.nextStep || "") });
            try { this.onLearningOutcome?.({ stall: { trigger: true } }); } catch {}
            this._emit({ type: "winkit", event: "persistent:stall-replan", persistentId: this.persistentId, chainIndex, llr: sig.llr, thresh: sig.thresh });
            this._checkpoint();
          }
        } catch {}
      }

      if (this._governorFinish) return this._finish(this._governorFinish.state, this._governorFinish.reason);
      if (this.stopRequested || result.status === "stopped") {
        return this._finish("stopped", this.stopReason || "stopped by user");
      }
      if (failed) {
        if (++this.consecutiveFailures >= this.maxConsecutiveFailures) {
          return this._finish("error", `${this.consecutiveFailures} consecutive chain failures; last: ${String(result.errorText || result.text || "run error").slice(0, 256)}`);
        }
        // Backtrack: next chain is seeded with the failure handoff.
        this.handoff = normalizeHandoff({
          ...this.handoff,
          nextStep: this.handoff.nextStep || "Inspect the previous chain's failure, backtrack, and take a different approach.",
        });
        // Persist the incremented counter now: the chain-boundary checkpoint
        // above predates it, so a crash before the chain-link checkpoint
        // would otherwise restore the pre-failure count.
        this._checkpoint();
      } else {
        this.consecutiveFailures = 0;
      }
      if (!failed && outcome.outcome === "done" && this.spec.alwaysOn === true) {
        // Always-on: DONE is a self-prompt trigger, not an ending. Guard
        // against idle burn: repeated DONE with identical summary+memory
        // (no new value) pauses for a human instead of looping forever.
        const valueKey = `${this.handoff.summary}|${this.handoff.memory.join("|")}|${this.handoff.artifacts.join("|")}`;
        this._idleDoneCount = valueKey === this._lastDoneValueKey ? (this._idleDoneCount || 0) + 1 : 0;
        this._lastDoneValueKey = valueKey;
        if (this._idleDoneCount >= 2) {
          this.pauseRequested = true;
          this.pauseReason = "always-on idle: repeated DONE with no new value; human direction needed";
          continue;
        }
        this.handoff = normalizeHandoff({
          ...this.handoff,
          nextStep: "Always-on improvement: the objective is verified complete. Write yourself the next highest-value prompt — the single change most likely to make this work better for a real user — and execute it verified. If truly nothing valuable remains, say so in the summary.",
        });
        this._emit({ type: "winkit", event: "persistent:always-on-self-prompt", persistentId: this.persistentId, chainIndex });
        this._checkpoint();
        // fall through to chain-link + next chain
      } else if (!failed && outcome.outcome === "done") {
        return this._finish("done", `verified complete after ${this.usage.chains} chain(s)`);
      }
      if (!failed && outcome.outcome === "blocked") {
        this.pauseRequested = true;
        this.pauseReason = "blocked: " + (outcome.nextStep || outcome.summary.slice(0, 256) || "human decision required");
        continue; // loop top parks in paused until resume()/stop()
      }
      const after = this.budgetStatus();
      if (after.exhausted) {
        return this._finish("budget-exhausted", `budget exhausted (${after.exhaustedBy}) after ${this.usage.chains} chain(s)`);
      }
      // Connected trajectory: this chain's output seeds the next, no human between.
      this._emit(persistentChainLinkEvent({
        persistentId: this.persistentId,
        fromChain: chainIndex,
        toChain: this.nextChain,
        fromRunId: result.runId || null,
        toRunId: null,
        reason: failed ? "backtrack after chain failure" : (!failed && outcome.outcome === "done" && this.spec.alwaysOn === true) ? "always-on: self-prompted improvement" : "continue",
        handoff: this.handoff,
        createdAt: this.now(),
      }));
      this._checkpoint();
    }
  }
}
