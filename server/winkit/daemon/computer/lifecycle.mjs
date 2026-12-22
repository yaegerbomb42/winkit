// As-needed computer lifecycle: compute exists only while needed.
//
// ensure()  — on-demand start/resume. Idempotent and deduped per user:
//             concurrent ensures share one start, a live session is
//             returned as-is, a suspended one is recreated mounting the
//             same persistent per-user workspace.
// suspend() — checkpoint + journal, then stop+remove the container and
//             yield the slot. Zero compute/RAM while suspended; the
//             workspace, journal and Claude session persist on disk.
//             Desktop app state does NOT survive suspend (honest label:
//             this is workspace persistence, not a RAM snapshot).
// resume()  — paused: unpause. yielded/suspended: re-queue fairly, then
//             recreate the container on the same workspace.
// stop()    — DELETE: stop+remove the container, end the session.
//             Workspace persists; serialized + journaled like the rest.
// sweepIdle() — suspend (never stop) sessions idle past the threshold.
//
// Every effect is journaled intent-before / outcome-after (persistence.mjs).
// A crash between them reconciles as UNCERTAIN on the next ensure: an
// orphan container from a previous daemon life is stopped before a fresh
// start on the same workspace, and if its state cannot be determined the
// start is refused rather than risking two writers on one workspace.
import {
  UserJournal, deriveDurableState, writeUserCheckpoint, userWorkspaceDir,
} from "./persistence.mjs";

export const DEFAULT_IDLE_SUSPEND_MS = 5 * 60 * 1000;

export class VmLifecycle {
  constructor({ manager, executor, rootDir, idleSuspendMs = DEFAULT_IDLE_SUSPEND_MS, now = Date.now } = {}) {
    if (!manager || !executor || !rootDir) throw new Error("VmLifecycle needs manager, executor, rootDir");
    this.manager = manager;
    this.executor = executor;
    this.rootDir = rootDir;
    this.idleSuspendMs = idleSuspendMs;
    this.now = now;
    this.inflight = new Map(); // userId -> Promise (ensure dedupe)
    this.ops = new Map(); // userId -> Promise tail (lifecycle op serialization)
  }

  // Serialize ensure/suspend/resume/pause/stop per user. Unserialized, a resume awaiting
  // docker unpause still reads "paused", so a racing suspend (idle
  // sweep, second tab) also proceeds: both journal intents/outcomes
  // interleave, both report ok, and the session ends in whichever
  // state transitioned last — not the one either caller was told.
  #serialized(userId, fn) {
    const prev = this.ops.get(userId) || Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(() => {}, () => {});
    this.ops.set(userId, tail);
    tail.then(() => { if (this.ops.get(userId) === tail) this.ops.delete(userId); });
    return run;
  }

  #journal(userId) { return new UserJournal(this.rootDir, userId, { now: this.now }); }

  // Intent append, coded refusal on failure (corrupt durable journal):
  // never an uncaught throw through ensure()/resume()/routes.
  #intent(userId, fields) {
    const journal = this.#journal(userId);
    try {
      return { journal, intent: journal.append("lifecycle.intent", fields) };
    } catch (e) {
      return { journal, error: { ok: false, code: e.code || "JOURNAL_APPEND_FAILED",
        corruptAt: e.corruptAt ?? null, error: String(e?.message || e) } };
    }
  }

  // Outcome append AFTER an effect has landed: best-effort, never throws.
  // The intent record is already durable, so a lost outcome reconciles as
  // UNCERTAIN on restart (safe) — but letting it throw here misreports a
  // landed effect as failed and, for start, marked the session failed /
  // durable phase absent while its container kept running, so the next
  // ensure skipped orphan reconcile and started a SECOND writer on the
  // same workspace. Returns the error string, or null when recorded.
  #outcome(journal, fields) {
    try { journal.append("lifecycle.outcome", fields); return null; }
    catch (e) { return String(e?.message || e); }
  }

  #liveSession(userId) {
    for (const s of this.manager.sessions.values()) {
      if (s.userId === userId && !["stopped", "failed"].includes(s.state)) return this.manager.view(s);
    }
    return null;
  }

  state(userId) {
    return { durable: deriveDurableState(this.rootDir, userId), session: this.#liveSession(userId) };
  }

  /** On-demand start/resume; concurrent calls for one user share one start. */
  ensure(userId, { tier = "free" } = {}) {
    if (!userId) return Promise.resolve({ ok: false, code: "USER_REQUIRED" });
    const pending = this.inflight.get(userId);
    if (pending) return pending;
    // Serialized with suspend/resume/pause: an ensure that lands while a
    // suspend is snapshotting (container stop in flight) must wait for
    // the yield, then recreate — reporting ok/already on the dying
    // container sent callers to a VM that vanished under them.
    const p = this.#serialized(userId, () => this.#ensure(userId, tier)).finally(() => {
      if (this.inflight.get(userId) === p) this.inflight.delete(userId);
    });
    this.inflight.set(userId, p);
    return p;
  }

  async #ensure(userId, tier) {
    const existing = this.#liveSession(userId);
    if (existing) {
      if (existing.state === "paused" || existing.state === "yielded") return this.#resume(existing.id);
      // Admitted from the queue by a freed slot but container not started
      // yet (nobody drove it): ensure is the driver.
      if (existing.state === "starting") return this.#startContainer(userId, existing);
      if (existing.state === "queued") return { ok: true, session: existing, queued: true };
      if (existing.state === "running") return { ok: true, session: existing, already: true };
      // snapshotting/uncertain (only reachable if transitioned outside
      // the serialized ops): not ready, and "already" would be a lie.
      return { ok: false, code: existing.state === "uncertain" ? "UNCERTAIN" : "SNAPSHOTTING", session: existing };
    }
    const durable = deriveDurableState(this.rootDir, userId);
    if (durable.journalCorruptAt != null) {
      return { ok: false, code: "JOURNAL_CORRUPT", corruptAt: durable.journalCorruptAt,
        error: "durable journal failed verification; refusing to start on unverified state" };
    }
    const reconciled = await this.#reconcileOrphan(userId, durable);
    if (!reconciled.ok) return reconciled;

    const req = this.manager.request({ userId, tier });
    if (!req.ok) return req;
    if (req.session.state !== "starting") return { ok: true, session: req.session, queued: true };
    return this.#startContainer(userId, req.session);
  }

  // Previous daemon life may have left a container on this workspace.
  // Stop it before a fresh start; unknown state => refuse (UNCERTAIN).
  async #reconcileOrphan(userId, durable) {
    if (!durable.containerName || durable.phase === "absent" || durable.phase === "suspended") {
      if (durable.phase !== "uncertain") return { ok: true };
    }
    const name = durable.containerName;
    if (!name) return { ok: true };
    const seen = await this.executor.inspectName(name);
    if (seen.status === "uncertain") {
      return { ok: false, code: "UNCERTAIN", containerName: name,
        error: "previous computer container state is unknown; not starting a second writer on the same workspace" };
    }
    if (!seen.exists) return { ok: true, reconciled: "absent" };
    const { journal, intent, error } = this.#intent(userId,
      { action: "reconcile-stop-orphan", containerName: name });
    if (error) return error;
    try {
      await this.executor.stopName(name);
    } catch (e) {
      this.#outcome(journal, { intentSeq: intent.seq, action: "reconcile-stop-orphan", phase: "uncertain", containerName: name, error: String(e?.message || e) });
      return { ok: false, code: "UNCERTAIN", containerName: name, error: String(e?.message || e) };
    }
    const recordingError = this.#outcome(journal, { intentSeq: intent.seq, action: "reconcile-stop-orphan", phase: "suspended", containerName: name });
    return { ok: true, reconciled: "stopped-orphan",
      ...(recordingError ? { recordingDegraded: true, recordingError } : {}) };
  }

  async #startContainer(userId, session) {
    // Every fresh container start passes the same gate ensure() applies
    // before requesting: corrupt durable journal refuses, and a
    // previous-life orphan on this workspace is stopped (or unknown
    // state refuses) before a second writer starts. POST /sessions,
    // sweep admit, resume-from-yielded and ensure-driving-`starting`
    // all land here; only ensure's no-session path checked before, so
    // the others started beside a live orphan. Refusal leaves the
    // session `starting`: sweep/ensure re-drive admit once docker or
    // the journal is repaired, and idle expiry is the backstop —
    // `uncertain` would wedge the slot forever (it never expires).
    // One live session per user (manager.request) means a durable
    // container name here is never another live session's container.
    const durable = deriveDurableState(this.rootDir, userId);
    if (durable.journalCorruptAt != null) {
      return { ok: false, code: "JOURNAL_CORRUPT", corruptAt: durable.journalCorruptAt,
        error: "durable journal failed verification; refusing to start on unverified state",
        session: this.manager.get(session.id) };
    }
    const reconciled = await this.#reconcileOrphan(userId, durable);
    if (!reconciled.ok) return { ...reconciled, session: this.manager.get(session.id) };
    const containerName = `winkit-computer-${session.id}`;
    const { journal, intent, error } = this.#intent(userId,
      { action: "start", sessionId: session.id, containerName });
    if (error) return { ...error, session: this.manager.get(session.id) };
    let live;
    try {
      live = await this.executor.start(this.manager.get(session.id));
    } catch (e) {
      const uncertain = e.code === "DOCKER_UNCERTAIN";
      try { this.manager.transition(session.id, uncertain ? "uncertain" : "failed", { endReason: e.code || "start_failed" }); } catch {}
      this.#outcome(journal, { intentSeq: intent.seq, action: "start", phase: uncertain ? "uncertain" : "absent", sessionId: session.id, containerName, error: String(e?.message || e) });
      return { ok: false, code: uncertain ? "UNCERTAIN" : (e.code || "START_FAILED"), error: String(e?.message || e), session: this.manager.get(session.id) };
    }
    // The container IS running from here: recording failures (outcome
    // append, checkpoint write) degrade recording, never the reported
    // state. Marking failed/absent here orphaned a live container and
    // the next ensure started a second writer on the same workspace.
    try { this.manager.transition(session.id, "running"); } catch (e) {
      // Session was moved out from under us (e.g. unserialized DELETE):
      // container state vs session state disagree — say UNCERTAIN.
      this.#outcome(journal, { intentSeq: intent.seq, action: "start", phase: "uncertain", sessionId: session.id, containerName, error: String(e?.message || e) });
      return { ok: false, code: "UNCERTAIN", error: String(e?.message || e), session: this.manager.get(session.id) };
    }
    const recordingError = this.#outcome(journal, { intentSeq: intent.seq, action: "start", phase: "running", sessionId: session.id, containerName });
    let checkpointError = null;
    try {
      writeUserCheckpoint(this.rootDir, userId, {
        status: "active", journal,
        state: { phase: "running", sessionId: session.id, containerName, workspace: "work" },
      });
    } catch (e) { checkpointError = String(e?.message || e); }
    return { ok: true, session: this.manager.get(session.id), live, workspaceDir: userWorkspaceDir(this.rootDir, userId),
      ...(recordingError || checkpointError ? { recordingDegraded: true } : {}),
      ...(recordingError ? { recordingError } : {}),
      ...(checkpointError ? { checkpointError } : {}) };
  }

  /** Checkpoint, stop+remove container, yield slot. Workspace persists. */
  suspend(sessionId, reason = "idle") {
    const s = this.manager.get(sessionId);
    if (!s) return Promise.resolve({ ok: false, code: "SESSION_UNKNOWN" });
    return this.#serialized(s.userId, () => this.#suspend(sessionId, reason));
  }

  async #suspend(sessionId, reason) {
    const s = this.manager.get(sessionId);
    if (!s) return { ok: false, code: "SESSION_UNKNOWN" };
    if (s.state === "yielded") return { ok: true, already: true, session: s };
    if (!["running", "paused"].includes(s.state)) return { ok: false, code: "NOT_SUSPENDABLE", state: s.state };
    const wasPaused = s.state === "paused";
    const journal = this.#journal(s.userId);
    const containerName = `winkit-computer-${sessionId}`;
    this.manager.transition(sessionId, "snapshotting");
    let intent;
    try {
      // Checkpoint BEFORE the effect: if this throws, the container keeps
      // running — never suspend into an unrestorable state.
      intent = journal.append("lifecycle.intent", { action: "suspend", sessionId, containerName, reason });
      writeUserCheckpoint(this.rootDir, s.userId, {
        status: "paused", journal,
        state: { phase: "suspended", sessionId, containerName, workspace: "work", reason },
      });
      await this.executor.stop(this.manager.get(sessionId));
    } catch (e) {
      try { this.manager.transition(sessionId, wasPaused ? "paused" : "running"); } catch {}
      if (intent) {
        try { journal.append("lifecycle.outcome", { intentSeq: intent.seq, action: "suspend", phase: wasPaused ? "paused" : "running", sessionId, containerName, error: String(e?.message || e) }); } catch {}
      }
      return { ok: false, code: e.code === "DOCKER_UNCERTAIN" ? "UNCERTAIN" : (e.code || "SUSPEND_FAILED"), error: String(e?.message || e), session: this.manager.get(sessionId) };
    }
    this.manager.transition(sessionId, "yielded", { lastActivityAt: this.now() });
    // Container is stopped and the slot yielded: recording failures
    // degrade recording only, they must not reject a landed suspend.
    let recordingError = null;
    try { this.manager.recordSnapshot(sessionId, { snapshotId: `ckpt-${journal.head().seq}`, location: "state/checkpoints" }); }
    catch (e) { recordingError = String(e?.message || e); }
    recordingError = this.#outcome(journal, { intentSeq: intent.seq, action: "suspend", phase: "suspended", sessionId, containerName, reason }) || recordingError;
    return { ok: true, session: this.manager.get(sessionId), suspended: true,
      ...(recordingError ? { recordingDegraded: true, recordingError } : {}) };
  }

  /** Pause a running session (docker pause; slot + container kept). */
  pause(sessionId) {
    const s = this.manager.get(sessionId);
    if (!s) return Promise.resolve({ ok: false, code: "SESSION_UNKNOWN" });
    return this.#serialized(s.userId, () => this.#pause(sessionId));
  }

  async #pause(sessionId) {
    const s = this.manager.get(sessionId);
    if (!s) return { ok: false, code: "SESSION_UNKNOWN" };
    if (s.state === "paused") return { ok: true, already: true, session: s };
    if (s.state !== "running") return { ok: false, code: "NOT_PAUSABLE", state: s.state, session: s };
    const { journal, intent, error } = this.#intent(s.userId, { action: "pause", sessionId });
    if (error) return { ...error, session: this.manager.get(sessionId) };
    try {
      await this.executor.pause(this.manager.get(sessionId));
    } catch (e) {
      this.#outcome(journal, { intentSeq: intent.seq, action: "pause", phase: "running", sessionId, error: String(e?.message || e) });
      return { ok: false, code: e.code || "PAUSE_FAILED", error: String(e?.message || e), session: this.manager.get(sessionId) };
    }
    this.manager.transition(sessionId, "paused", { lastActivityAt: this.now() });
    const recordingError = this.#outcome(journal, { intentSeq: intent.seq, action: "pause", phase: "paused", sessionId });
    return { ok: true, session: this.manager.get(sessionId),
      ...(recordingError ? { recordingDegraded: true, recordingError } : {}) };
  }

  /** Resume a paused (unpause) or suspended/yielded (recreate) session. */
  resume(sessionId) {
    const s = this.manager.get(sessionId);
    if (!s) return Promise.resolve({ ok: false, code: "SESSION_UNKNOWN" });
    return this.#serialized(s.userId, () => this.#resume(sessionId));
  }

  async #resume(sessionId) {
    const s = this.manager.get(sessionId);
    if (!s) return { ok: false, code: "SESSION_UNKNOWN" };
    if (s.state === "running" || s.state === "starting") return { ok: true, session: s, already: true };
    if (s.state === "queued") return { ok: true, session: s, queued: true };
    if (s.state === "paused") {
      const { journal, intent, error } = this.#intent(s.userId, { action: "unpause", sessionId });
      if (error) return { ...error, session: this.manager.get(sessionId) };
      try {
        await this.executor.resume(this.manager.get(sessionId));
      } catch (e) {
        this.#outcome(journal, { intentSeq: intent.seq, action: "unpause", phase: "paused", sessionId, error: String(e?.message || e) });
        return { ok: false, code: e.code || "RESUME_FAILED", error: String(e?.message || e), session: this.manager.get(sessionId) };
      }
      this.manager.transition(sessionId, "running", { lastActivityAt: this.now() });
      const recordingError = this.#outcome(journal, { intentSeq: intent.seq, action: "unpause", phase: "running", sessionId });
      return { ok: true, session: this.manager.get(sessionId),
        ...(recordingError ? { recordingDegraded: true, recordingError } : {}) };
    }
    if (s.state === "yielded") {
      this.manager.requeueYielded(sessionId);
      const after = this.manager.get(sessionId);
      if (after.state !== "starting") return { ok: true, session: after, queued: true };
      return this.#startContainer(s.userId, after);
    }
    return { ok: false, code: "NOT_RESUMABLE", state: s.state };
  }

  /**
   * Stop+remove the container and end the session (DELETE). Serialized
   * with every other lifecycle op and journaled intent-before /
   * outcome-after: the bare route handler raced an in-flight start
   * (stop ran before the container existed, session marked stopped,
   * then the start landed a running container behind it — orphaned,
   * slot freed for another writer) and an in-flight suspend (session
   * moved to stopped mid-snapshotting, suspend's yielded transition
   * then threw after its container was removed). It also journaled
   * nothing, so durable phase kept claiming "running" for a deleted
   * session. Workspace persists; only compute ends.
   */
  stop(sessionId, reason = "user") {
    const s = this.manager.get(sessionId);
    if (!s) return Promise.resolve({ ok: false, code: "SESSION_UNKNOWN" });
    return this.#serialized(s.userId, () => this.#stop(sessionId, reason));
  }

  async #stop(sessionId, reason) {
    const s = this.manager.get(sessionId);
    if (!s) return { ok: false, code: "SESSION_UNKNOWN" };
    const containerName = `winkit-computer-${sessionId}`;
    // Intent failure (corrupt journal) does not block the stop: ending
    // compute is the safe direction and cannot create a second writer,
    // unlike a start. The lost recording is surfaced, never silent.
    const { journal, intent, error: intentError } = this.#intent(s.userId,
      { action: "stop", sessionId, containerName, reason });
    try {
      // Always attempt the stop, even for a terminal session: it is the
      // cleanup retry for a container an earlier stop failed to remove.
      await this.executor.stop(this.manager.get(sessionId));
    } catch (e) {
      const uncertain = e.code === "DOCKER_UNCERTAIN";
      if (intent) {
        this.#outcome(journal, { intentSeq: intent.seq, action: "stop",
          phase: uncertain ? "uncertain"
            : s.state === "yielded" ? "suspended"
            : ["running", "paused"].includes(s.state) ? s.state : "uncertain",
          sessionId, containerName, reason, error: String(e?.message || e) });
      }
      return { ok: false, code: uncertain ? "UNCERTAIN" : (e.code || "STOP_FAILED"),
        error: String(e?.message || e), session: this.manager.get(sessionId) };
    }
    if (!["stopped", "failed"].includes(s.state)) {
      this.manager.transition(sessionId, "stopped", { endReason: reason });
    }
    // Container is gone and the session ended: recording failures
    // degrade recording only, they must not misreport a landed stop.
    const recordingError = intent
      ? this.#outcome(journal, { intentSeq: intent.seq, action: "stop", phase: "absent", sessionId, containerName, reason })
      : intentError.error;
    return { ok: true, session: this.manager.get(sessionId),
      ...(recordingError ? { recordingDegraded: true, recordingError } : {}) };
  }

  /**
   * Drive a queue-admitted (`starting`) session's container start.
   * Serialized + journaled like ensure's start: the routes admit path
   * used to start unserialized and unjournaled, so a racing ensure
   * (which also drives `starting`) started a SECOND container on the
   * same workspace, and the loser's transition then marked the winner
   * failed/uncertain — orphaned container, slot freed, durable phase
   * stale. Concurrent admits/ensures now share one start; the second
   * caller observes `running` and reports already.
   */
  admit(sessionId) {
    const s = this.manager.get(sessionId);
    if (!s) return Promise.resolve({ ok: false, code: "SESSION_UNKNOWN" });
    return this.#serialized(s.userId, async () => {
      const cur = this.manager.get(sessionId);
      if (!cur) return { ok: false, code: "SESSION_UNKNOWN" };
      if (cur.state === "running") return { ok: true, already: true, session: cur };
      if (cur.state === "queued") return { ok: true, queued: true, session: cur };
      if (cur.state !== "starting") return { ok: false, code: "NOT_ADMITTABLE", state: cur.state, session: cur };
      return this.#startContainer(cur.userId, cur);
    });
  }

  /**
   * Expire one session if it is STILL expiry-eligible under the lock.
   * The routes sweep used to transition expired sessions to `stopped`
   * synchronously (manager.sweep) and stop containers unserialized:
   * expiring a `snapshotting` session under an in-flight suspend made
   * suspend's yielded transition throw after its container was removed,
   * and nothing was journaled. Rechecking inside the serialization
   * means a suspend/resume that landed first (resetting the idle
   * clock) wins and the expiry is skipped, never forced.
   */
  expire(sessionId) {
    const s = this.manager.get(sessionId);
    if (!s) return Promise.resolve({ ok: false, code: "SESSION_UNKNOWN" });
    return this.#serialized(s.userId, async () => {
      const reason = this.manager.expiryReason(sessionId, this.now());
      if (!reason) return { ok: true, skipped: true, session: this.manager.get(sessionId) };
      const r = await this.#stop(sessionId, reason);
      return { ...r, stopped: r.ok };
    });
  }

  /**
   * Disk-quota stop, serialized + journaled, quota rechecked under the
   * lock. Unserialized, the sweep's stop raced suspend: suspend
   * snapshotted and yielded under it, then the sweep transitioned
   * yielded->stopped while durable phase still claimed suspended.
   */
  stopForQuota(sessionId) {
    const s = this.manager.get(sessionId);
    if (!s) return Promise.resolve({ ok: false, code: "SESSION_UNKNOWN" });
    return this.#serialized(s.userId, async () => {
      const cur = this.manager.get(sessionId);
      if (!cur || !["running", "paused"].includes(cur.state)) {
        return { ok: true, skipped: true, session: cur };
      }
      let over = false;
      try { over = !!this.executor.quota(cur).over; } catch { over = false; }
      if (!over) return { ok: true, skipped: true, session: cur };
      const r = await this.#stop(sessionId, "disk_quota");
      return { ...r, stopped: r.ok };
    });
  }

  /** Suspend idle running/paused sessions; yielded already costs nothing. */
  async sweepIdle(at = this.now()) {
    const suspended = [];
    for (const s of [...this.manager.sessions.values()]) {
      if (!["running", "paused"].includes(s.state)) continue;
      if (at - s.lastActivityAt <= this.idleSuspendMs) continue;
      const r = await this.suspend(s.id, "idle");
      if (r.ok) suspended.push(s.id);
    }
    return suspended;
  }
}
