// Computer-use loop: screenshot → ground → act → verify.
// Slot is held only around screenshot/act (via optional scheduler).
// Ambiguous grounding refuses to act. Verify is a state diff, never
// "clicked, assume worked". Recovery is bounded. Human takeover and
// destructive/external gates stop the loop. Every step is replayable.
import { groundElement, planComputerAction, verifyComputerAction } from "./computer.mjs";
import { mergeGrounding } from "../computer/adapters.mjs";

export const DESTRUCTIVE_KINDS = Object.freeze(["delete", "destroy", "format", "wipe", "drop"]);
export const EXTERNAL_KINDS = Object.freeze(["send", "upload", "pay", "purchase", "email", "publish"]);

export function classifyComputerRisk(action = {}) {
  const kind = String(action.kind || action.type || action.action || "").toLowerCase();
  const label = String(action.label || action.target?.text || action.text || "").toLowerCase();
  const destructive = action.destructive === true
    || DESTRUCTIVE_KINDS.includes(kind)
    || /\b(delete|destroy|wipe|format|drop table|rm -rf)\b/.test(label);
  const external = action.external === true
    || EXTERNAL_KINDS.includes(kind)
    || /\b(send|upload|pay|purchase|publish|email)\b/.test(label)
    || (typeof action.url === "string" && /^https?:\/\//i.test(action.url) && action.external !== false && action.sameOrigin === false);
  return {
    destructive, external,
    gated: destructive || external,
    reason: destructive ? "destructive" : external ? "external" : null,
  };
}

export function createReplayLog() {
  const events = [];
  return {
    events,
    append(entry) {
      const rec = { i: events.length, at: entry.at ?? Date.now(), ...entry };
      events.push(rec);
      return rec;
    },
    replay() { return events.map((e) => ({ ...e })); },
  };
}

const MAX_RECOVERIES = 2;

/**
 * Run one or more grounded computer steps.
 *
 * desktop: { screenshot(): Promise<{hash, elements, url?, value?}>, act(plan): Promise<void> }
 * scheduler: optional ComputerScheduler — reserve screenshot/act, release on verify/llm
 * takeover: { active(): boolean } or () => boolean
 * approve: async (risk, step) => { approved }
 */
export async function runComputerLoop({
  steps = [],
  desktop,
  scheduler = null,
  taskId = null,
  takeover = null,
  approve = null,
  replay = createReplayLog(),
  now = Date.now,
  maxRecoveries = MAX_RECOVERIES,
} = {}) {
  if (!desktop?.screenshot || !desktop?.act) {
    return { ok: false, code: "DESKTOP_REQUIRED", replay: replay.replay() };
  }

  const takenOver = () => {
    if (!takeover) return false;
    if (typeof takeover === "function") return !!takeover();
    if (typeof takeover.active === "function") return !!takeover.active();
    return !!takeover.active;
  };

  const hold = async (op, fn, wait) => {
    if (!scheduler || !taskId) return fn();
    const reserved = await scheduler.reserve(taskId, op);
    if (!reserved.ok) return reserved;
    try { return await fn(); }
    finally { await scheduler.release(taskId, wait); }
  };

  const results = [];
  for (const step of steps) {
    if (takenOver()) {
      replay.append({ at: now(), phase: "takeover", code: "HUMAN_CONTROL" });
      if (scheduler && taskId) {
        try { await scheduler.release(taskId, "user"); } catch {}
      }
      return { ok: false, code: "HUMAN_CONTROL", results, replay: replay.replay() };
    }

    let recoveries = 0;
    let settled = null;
    while (!settled) {
      if (takenOver()) {
        replay.append({ at: now(), phase: "takeover", code: "HUMAN_CONTROL" });
        if (scheduler && taskId) {
          try { await scheduler.release(taskId, "user"); } catch {}
        }
        return { ok: false, code: "HUMAN_CONTROL", results, replay: replay.replay() };
      }

      let before;
      try { before = await hold("screenshot", () => desktop.screenshot(), "llm"); }
      catch (e) {
        replay.append({ at: now(), phase: "error", code: "SCREENSHOT_FAILED", reason: String(e?.message || e).slice(0, 256) });
        return { ok: false, code: "SCREENSHOT_FAILED", results, replay: replay.replay() };
      }
      if (before && before.ok === false && before.code) {
        return { ok: false, code: before.code, results, replay: replay.replay() };
      }
      replay.append({ at: now(), phase: "screenshot", hash: before.screenshotHash || before.hash || null });

      if (takenOver()) {
        replay.append({ at: now(), phase: "takeover", code: "HUMAN_CONTROL" });
        if (scheduler && taskId) {
          try { await scheduler.release(taskId, "user"); } catch {}
        }
        return { ok: false, code: "HUMAN_CONTROL", results, replay: replay.replay() };
      }

      // AX > DOM > CDP > screenshot-vision, merged: a target only one
      // source can see still grounds; duplicates keep the top source.
      const obs = before.observation || before;
      const merged = mergeGrounding({
        ax: obs.ax, dom: obs.dom, cdp: obs.cdp, vision: obs.vision,
        screenshot: obs.screenshot || before.screenshotHash || before.hash,
      });
      const elements = merged.elements.length ? merged.elements : (before.elements || []);
      const grounding = groundElement(elements, step.target || {});
      replay.append({ at: now(), phase: "ground", verdict: grounding.verdict, ambiguous: grounding.ambiguous, source: merged.source, sourcesPresent: merged.sourcesPresent });
      if (grounding.verdict === "AMBIGUOUS" || grounding.ambiguous) {
        settled = { ok: false, code: "AMBIGUOUS", grounding };
        break;
      }
      const plan = planComputerAction(grounding, step.action || "click", { minScore: merged.minActScore });
      if (!plan.ok) {
        if (recoveries < maxRecoveries) {
          recoveries++;
          replay.append({ at: now(), phase: "recovery", reason: plan.reason, recoveries });
          continue;
        }
        settled = { ok: false, code: grounding.verdict || "NOT_FOUND", grounding, reason: plan.reason };
        break;
      }

      if (grounding.best?.element?.sensitive && (step.action || "click") === "type") {
        replay.append({ at: now(), phase: "gate", reason: "sensitive-target", approved: false });
        settled = { ok: false, code: "SENSITIVE_TARGET", grounding, reason: "typing into a sensitive field needs human takeover, not agent input" };
        break;
      }
      const risk = classifyComputerRisk({ ...step, ...(step.action && typeof step.action === "object" ? step.action : {}), label: step.target?.text });
      if (risk.gated) {
        let decision = { approved: false };
        if (typeof approve === "function") {
          try { decision = await approve(risk, step) || decision; } catch { decision = { approved: false }; }
        }
        replay.append({ at: now(), phase: "gate", reason: risk.reason, approved: !!decision.approved });
        if (!decision.approved) {
          settled = { ok: false, code: "APPROVAL_REQUIRED", risk };
          break;
        }
      }

      if (takenOver()) {
        replay.append({ at: now(), phase: "takeover", code: "HUMAN_CONTROL" });
        return { ok: false, code: "HUMAN_CONTROL", results, replay: replay.replay() };
      }

      try { await hold("act", () => desktop.act(plan.action, step), "verify"); }
      catch (e) {
        // The act may have landed before the driver died: UNCERTAIN,
        // never retry (exactly-once), re-observe on resume.
        replay.append({ at: now(), phase: "error", code: "UNCERTAIN", reason: String(e?.message || e).slice(0, 256) });
        results.push({ ok: false, code: "UNCERTAIN", grounding });
        return { ok: false, code: "UNCERTAIN", results, replay: replay.replay() };
      }
      replay.append({ at: now(), phase: "act", point: plan.action.point, elementId: plan.action.elementId, source: grounding.best?.element?.source || merged.source });
      if (takenOver()) {
        // The act may have landed, but a human now owns the desktop:
        // effect is UNCERTAIN and resume must re-observe, never VERIFIED.
        replay.append({ at: now(), phase: "takeover", code: "HUMAN_CONTROL", afterAct: true });
        return { ok: false, code: "HUMAN_CONTROL", results, replay: replay.replay() };
      }

      // Verify is a wait: slot already released. Diff uses a fresh screenshot
      // only if the desktop requires it; hash/url/elements from `after`.
      let after;
      try {
        after = typeof desktop.after === "function"
          ? await desktop.after()
          : await hold("screenshot", () => desktop.screenshot(), "verify");
      } catch (e) {
        replay.append({ at: now(), phase: "error", code: "UNCERTAIN", reason: String(e?.message || e).slice(0, 256) });
        results.push({ ok: false, code: "UNCERTAIN", grounding });
        return { ok: false, code: "UNCERTAIN", results, replay: replay.replay() };
      }
      if (after && after.ok === false && after.code) {
        return { ok: false, code: after.code, results, replay: replay.replay() };
      }
      const verdict = verifyComputerAction(
        { screenshotHash: before.screenshotHash || before.hash, url: before.url, elements, value: before.value },
        { screenshotHash: after.screenshotHash || after.hash, url: after.url, elements: after.elements, value: after.value },
        step.expect || {},
      );
      replay.append({ at: now(), phase: "verify", verdict: verdict.verdict, checks: verdict.checks });

      if (verdict.verdict === "VERIFIED") {
        settled = { ok: true, code: "VERIFIED", verdict, grounding };
        break;
      }

      if (risk.gated) {
        // Destructive/external act already happened; a non-verified diff
        // is UNCERTAIN, and re-acting could double-send/double-delete.
        settled = { ok: false, code: "UNCERTAIN", verdict, risk };
        break;
      }
      if (recoveries < maxRecoveries) {
        recoveries++;
        replay.append({ at: now(), phase: "recovery", reason: verdict.verdict, recoveries });
        continue;
      }
      settled = { ok: false, code: verdict.verdict === "UNCERTAIN" ? "UNCERTAIN" : "VERIFY_FAILED", verdict };
    }
    results.push(settled);
    if (!settled.ok) return { ok: false, code: settled.code, results, replay: replay.replay() };
  }

  return { ok: true, code: "VERIFIED", results, replay: replay.replay() };
}

export function computerLoopTools() {
  return [
    {
      id: "computer.loop", category: "computer", status: "implemented", version: "1.0.0",
      description: "Run screenshot→ground→act→verify with ambiguity refusal, bounded recovery, takeover, and destructive/external gates.",
      permissions: ["computer"], costCredits: 0, latencyP50Ms: 200, latencyP95Ms: 5000, reliability: 0.9,
      verification: "state-diff verify; replay log of every phase",
      input: { type: "object", required: ["steps"], properties: { steps: { type: "array" } } },
      output: { type: "object", required: ["ok", "code"] },
      handler: async (input) => runComputerLoop(input),
    },
  ];
}
