// Desktop broker (Astra Worker 04): the daemon-owned authority for verified
// computer-use in one workspace.
//
// VM runs and headless runners with explicitly enabled local attachment share
// this broker and the same semantic controller transport. The agent never gets
// Docker lifecycle authority and there is no unauthenticated desktop endpoint:
// callers reach the broker only through the daemon's authenticated routes or
// the in-VM shim's shared /run/winkit protocol.
//
// Guarantees:
// - One desktop-owning run per workspace; worktree lanes never inherit control.
// - Inputs are serialized; the host assigns actionId and journals intent
//   before dispatch; bounded receipts suppress duplicate execution.
// - Epoch, foreground, target, approval and the HITL lock are rechecked
//   immediately before dispatch. Takeover invalidates pending gestures and
//   scene refs; resume requires a fresh observation. Approval != takeover.
// - Results are verified / unverified / failed with evidence and stable
//   failure codes. Frame diffs never prove semantic success.
// - Recovery is bounded (<=2 observations, <=1 safe alternative) and a
//   mutation with unknown effect is reconciled, never blindly repeated.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const verified = require("../../vm/verified.cjs");

export const { validateVerifiedStep, evaluateExpectations, recoveryPlan, summarizeAction } = verified;

const RECEIPT_CAP = 256;
let actionCounter = 0;

export class DesktopBroker {
  /**
   * @param {object} opts
   * @param {string} opts.workspaceId
   * @param {{observe(args):Promise<object>, act(actions,args):Promise<object>, health():Promise<boolean>}} opts.transport
   *        Semantic controller transport. observe returns {scene, image?, dhash?, hitl?};
   *        act returns the legacy controller result {executed, outcomes?, full_diff_pct, ...}.
   * @param {(event:object)=>void} [opts.journal]  computer/hitl event sink (run journal).
   * @param {()=>boolean} [opts.hitlLocked]       Shared /run/winkit lock check.
   * @param {(summary:string, step:object)=>Promise<{approved:boolean,id?:string}>} [opts.approve]
   *        Approval gate for consequential actions; absent = no gate.
   * @param {import("./artifacts.mjs").FrameArtifactStore} [opts.artifacts]
   * @param {boolean} [opts.retainFrames]         Opt-in retained screenshots (default off).
   * @param {()=>number} [opts.now]
   */
  constructor({ workspaceId, transport, journal = () => {}, hitlLocked = () => false, approve = null, artifacts = null, retainFrames = false, now = Date.now } = {}) {
    if (!workspaceId || !transport) throw new Error("DesktopBroker needs workspaceId and transport");
    this.workspaceId = workspaceId;
    this.transport = transport;
    this.journal = journal;
    this.hitlLocked = hitlLocked;
    this.approve = approve;
    this.artifacts = artifacts;
    this.retainFrames = !!retainFrames;
    this.now = now;
    this.ownerRunId = null;
    this.epoch = 0; // broker epoch; bumped on takeover/resume/attachment loss
    this.receipts = new Map(); // clientRequestId -> settled result (dedupe)
    this.queue = Promise.resolve(); // serialized input chain
    this.pending = 0;
    this.healthy = null; // null = unprobed; computerUse only after health succeeds
  }

  #emit(event, fields = {}) {
    try { this.journal({ type: "winkit", event, workspaceId: this.workspaceId, brokerEpoch: this.epoch, ...fields }); } catch {}
  }

  /** Probe the transport; computerUse is advertised only after this succeeds. */
  async health() {
    try { this.healthy = !!(await this.transport.health()); }
    catch { this.healthy = false; }
    return this.healthy;
  }

  capabilities() {
    return { computerUse: this.healthy === true, desktopOwner: this.ownerRunId, brokerEpoch: this.epoch, pending: this.pending };
  }

  /** Claim desktop ownership for a run. Lanes (isolated worktrees) never inherit. */
  acquire(runId, { lane = false } = {}) {
    if (lane) return { ok: false, code: "DESKTOP_BUSY", message: "worktree lanes do not inherit desktop control" };
    if (this.ownerRunId && this.ownerRunId !== runId) {
      return { ok: false, code: "DESKTOP_BUSY", message: "desktop owned by run " + this.ownerRunId, owner: this.ownerRunId };
    }
    this.ownerRunId = runId;
    return { ok: true, owner: runId };
  }

  release(runId) {
    if (this.ownerRunId === runId) this.ownerRunId = null;
    return { ok: true };
  }

  /**
   * Human takeover: idempotent. Suspends input, invalidates scene refs and
   * queued gestures. The shared hitl.lock remains the cross-process truth;
   * this is the broker-side invalidation. Approval state is untouched.
   */
  takeover(by = "user") {
    this.epoch++;
    this.#emit("hitl:acquired", { by });
    return { ok: true, brokerEpoch: this.epoch };
  }

  /** Resume: epoch advances again; the next action must re-observe. Note goes to the live owner. */
  resume(note = "") {
    this.epoch++;
    const deliveredTo = this.ownerRunId;
    this.#emit("hitl:resumed", { deliveredTo, note: String(note || "").slice(0, 2000) });
    return { ok: true, brokerEpoch: this.epoch, deliveredTo };
  }

  /** Attachment lost: pause desktop work honestly; never migrate the agent. */
  attachmentLost() {
    this.epoch++;
    this.healthy = false;
    this.#emit("computer:blocked", { code: "TRANSPORT_LOST" });
    return { ok: true, brokerEpoch: this.epoch };
  }

  #retain(runId, observation) {
    if (!this.retainFrames || !this.artifacts || !observation || !observation.image || !observation.image.data) return null;
    if (observation.hitl) return null; // never record human-control intervals
    const scene = observation.scene;
    if (scene && (scene.elements || []).some((e) => e.sensitive)) return null;
    const put = this.artifacts.put(this.workspaceId, runId, observation.image.data, { mimeType: observation.image.mimeType });
    return put.artifactId || null;
  }

  /**
   * Execute one VerifiedStep for the owning run.
   * opts: {runId, toolUseId, clientRequestId (dedupe), consequential (approval gate)}
   * Resolves to {status, code?, actionId, executed, beforeSceneId, afterSceneId, evidence, recovery}.
   */
  execute(step, opts = {}) {
    const run = () => this.#execute(step, opts);
    this.pending++;
    const result = this.queue.then(run, run);
    this.queue = result.then(() => {}, () => {});
    return result.finally(() => { this.pending--; });
  }

  async #execute(step, { runId = null, toolUseId = null, clientRequestId = null, consequential = false } = {}) {
    const actionId = "act-" + (++actionCounter).toString(36) + "-" + this.now().toString(36);
    const base = { actionId, runId, toolUseId, executed: 0 };
    const fail = (status, code, extra = {}) => {
      this.#emit(status === "failed" ? "computer:recovery" : "computer:blocked", { ...base, code, summary: step && step.action ? summarizeAction(step.action) : null });
      return { ...base, status, code, evidence: [], recovery: recoveryPlan(code, extra.recoveryOpts || {}), ...extra.public };
    };

    if (clientRequestId && this.receipts.has(clientRequestId)) {
      return { ...this.receipts.get(clientRequestId), deduplicated: true };
    }
    const settle = (result) => {
      if (clientRequestId) {
        this.receipts.set(clientRequestId, result);
        if (this.receipts.size > RECEIPT_CAP) this.receipts.delete(this.receipts.keys().next().value);
      }
      return result;
    };

    const validation = validateVerifiedStep(step);
    if (!validation.ok) return settle(fail("failed", "INVALID_STEP", { public: { errors: validation.errors } }));
    if (runId && this.ownerRunId && this.ownerRunId !== runId) return settle(fail("failed", "DESKTOP_BUSY"));
    if (this.hitlLocked()) return settle(fail("failed", "HUMAN_CONTROL"));
    if (this.healthy === false) return settle(fail("failed", "TRANSPORT_LOST"));

    const summary = summarizeAction(step.action);
    this.#emit("computer:proposed", { ...base, summary, sceneId: step.sceneId, desktopEpoch: step.desktopEpoch });

    if (consequential && this.approve) {
      let decision;
      try { decision = await this.approve(summary, step); } catch { decision = { approved: false }; }
      this.#emit("computer:authorized", { ...base, summary, approved: !!decision.approved, approvalId: decision.id || null });
      if (!decision.approved) return settle(fail("failed", "APPROVAL_REQUIRED"));
      if (this.hitlLocked()) return settle(fail("failed", "HUMAN_CONTROL")); // takeover during approval wins
    }

    // Pre-dispatch recheck against a fresh observation: epoch, foreground,
    // target identity. The model's scene refs are never silently re-grounded.
    let before;
    try {
      before = await this.transport.observe({ scene: true, include_image: this.retainFrames });
    } catch {
      return settle(fail("failed", "TRANSPORT_LOST"));
    }
    if (!before || before.scene_blocked || before.hitl || this.hitlLocked()) return settle(fail("failed", "HUMAN_CONTROL"));
    const beforeScene = before.scene || null;
    if (!beforeScene) return settle(fail("unverified", "PERCEPTION_UNAVAILABLE"));
    this.#emit("computer:observed", { ...base, sceneId: beforeScene.sceneId, desktopEpoch: beforeScene.desktopEpoch });
    if (beforeScene.desktopEpoch !== step.desktopEpoch) {
      return settle(fail("failed", "STALE_SCENE", { public: { beforeSceneId: beforeScene.sceneId } }));
    }
    const targetOf = (t) => verified.resolveTarget(beforeScene, { sceneId: beforeScene.sceneId, desktopEpoch: beforeScene.desktopEpoch }, t);
    const points = {};
    const a = step.action;
    const targets = a.kind === "drag" ? [["from", a.from], ["to", a.to]] : a.target ? [["target", a.target]] : [];
    for (const [name, target] of targets) {
      // Ref must have existed in the model's scene AND still resolve now to
      // the same element identity (label/role); a moved window re-grounds by
      // ref only when identity matches, otherwise the scene is stale.
      const resolved = targetOf(target);
      if (!resolved.ok) return settle(fail("failed", resolved.code, { public: { alternatives: resolved.alternatives || undefined, beforeSceneId: beforeScene.sceneId } }));
      points[name] = resolved.point;
    }
    const beforeArtifact = this.#retain(runId || "unknown", before);

    // Journal intent before dispatch; from here the effect may be unknown.
    this.#emit("computer:dispatched", { ...base, summary, beforeSceneId: beforeScene.sceneId });
    let legacy;
    try {
      legacy = await this.transport.act(verified.toLegacyActions(a, points), { verify: true });
    } catch (e) {
      const code = e && e.code === "human_control" ? "HUMAN_CONTROL" : "EFFECT_UNKNOWN";
      return settle(fail("unverified", code, { public: { executed: 1, beforeSceneId: beforeScene.sceneId } }));
    }
    const executed = Array.isArray(legacy && legacy.outcomes)
      ? legacy.outcomes.filter((o) => o && o.executed).length
      : Array.isArray(legacy && legacy.executed) ? legacy.executed.length : 1;
    if (legacy && legacy.interrupted === "human_control") {
      return settle(fail("unverified", "HUMAN_CONTROL", { public: { executed, beforeSceneId: beforeScene.sceneId, outcomes: legacy.outcomes } }));
    }

    // Verify against a fresh observation; frame diff is evidence, not proof.
    let after = null;
    let observationsUsed = 0;
    while (observationsUsed < 2) {
      observationsUsed++;
      try { after = await this.transport.observe({ scene: true, include_image: this.retainFrames }); }
      catch { after = null; break; }
      if (after && after.scene) break;
    }
    const afterScene = after && after.scene || null;
    const verdict = evaluateExpectations({
      before: beforeScene, after: afterScene, action: a,
      expect: step.expect || [], frameDiffPct: legacy && typeof legacy.full_diff_pct === "number" ? legacy.full_diff_pct : null,
    });
    const afterArtifact = this.#retain(runId || "unknown", after);
    const result = {
      ...base,
      status: verdict.status,
      code: verdict.code || null,
      executed,
      beforeSceneId: beforeScene.sceneId,
      afterSceneId: afterScene ? afterScene.sceneId : null,
      desktopEpoch: afterScene ? afterScene.desktopEpoch : beforeScene.desktopEpoch,
      evidence: verdict.evidence,
      outcomes: legacy && legacy.outcomes || undefined,
      artifacts: { before: beforeArtifact, after: afterArtifact },
      recovery: verdict.status === "verified" ? null : recoveryPlan(verdict.code || "POSTCONDITION_FAILED", {
        observationsUsed, idempotent: verified.isIdempotent(a),
      }),
    };
    this.#emit(verdict.status === "verified" ? "computer:verified" : "computer:recovery", {
      ...base, summary, status: verdict.status, code: result.code,
      beforeSceneId: result.beforeSceneId, afterSceneId: result.afterSceneId,
    });
    return settle(result);
  }

  /**
   * Legacy batch passthrough with per-action outcomes and partial execution.
   * Serialized through the same queue; takeover mid-batch stops input and is
   * reported, never hidden inside a generic success.
   */
  executeLegacy(actions, { runId = null } = {}) {
    const run = async () => {
      if (runId && this.ownerRunId && this.ownerRunId !== runId) {
        return { status: "failed", code: "DESKTOP_BUSY", executed: 0, outcomes: [] };
      }
      if (this.hitlLocked()) return { status: "failed", code: "HUMAN_CONTROL", executed: 0, outcomes: [] };
      try {
        const legacy = await this.transport.act(actions, { verify: true });
        return {
          status: legacy && legacy.interrupted ? "unverified" : "unverified",
          code: legacy && legacy.interrupted === "human_control" ? "HUMAN_CONTROL" : null,
          executed: Array.isArray(legacy && legacy.outcomes) ? legacy.outcomes.filter((o) => o.executed).length : (legacy && legacy.executed || []).length,
          outcomes: legacy && legacy.outcomes || [],
          legacy,
        };
      } catch (e) {
        return { status: "unverified", code: e && e.code === "human_control" ? "HUMAN_CONTROL" : "EFFECT_UNKNOWN", executed: 0, outcomes: [] };
      }
    };
    this.pending++;
    const result = this.queue.then(run, run);
    this.queue = result.then(() => {}, () => {});
    return result.finally(() => { this.pending--; });
  }
}
