// GET /dashboard/state contract (lane G): one owner-scoped payload for the
// dashboard center/rail — grouped trajectory, needsYou, routing reason,
// receipt marks and real context plugs — derived only from evidence the
// daemon already records (journal frames, approval files, run meta,
// multi-context manager view). Pure derivations; the daemon entrypoint owns
// HTTP + auth + owner scoping, this module owns shapes and honesty rules:
// - routing reason is journal evidence or null, never invented;
// - UNCERTAIN (journal gap/corrupt) beats Verified;
// - unknown cost stays unknown, never $0 or a pass;
// - approval payloads (input/inputFull) never ride along;
// - context plugs are the real manager view, or the journal's
//   run:multi_context record after a daemon restart (pages unknown = null).
import { buildReplaySteps, extractArtifacts } from "./library.mjs";
import { summarizeRoleLanes } from "./role-events.mjs";
import { redactString } from "../../shared/redact.mjs";

const str = (v, max = 300) => (typeof v === "string" && v ? redactString(v).slice(0, max) : null);
const num = (v) => (Number.isFinite(Number(v)) && v != null ? Number(v) : null);

export const DASHBOARD_PHASES = Object.freeze(["Plan", "Work", "Checkpoint", "Proof"]);
export const DASHBOARD_MAX_STEPS = 300;

const PLAN_EVENTS = new Set([
  "run:started", "run:contract", "contract:amended", "run:contexts",
  "run:policy_applied", "run:brain_context", "run:memory_prompts",
  "run:multi_context", "model:attempt",
]);

/** Phase for one replay step, from its real kind/event evidence. */
export function phaseForStep(step = {}) {
  const kind = String(step.kind || "");
  const title = String(step.title || "");
  if (title === "checkpoint" || title === "checkpoint-error") return "Checkpoint";
  if (kind === "result" || kind === "error") return "Proof";
  if (title === "verify" || title === "verify-gate" || title === "route:outcome"
    || title === "run:context_receipt" || title === "journal-gap") return "Proof";
  if (kind === "system" || kind === "user" || kind === "thinking") return "Plan";
  if (PLAN_EVENTS.has(title) || title.startsWith("brain:")) return "Plan";
  return "Work";
}

/**
 * Consecutive-phase grouping of replay steps. Bounded: only the last
 * maxSteps steps ride along, with totalSteps/omittedSteps/truncated saying
 * so — a truncated trajectory never pretends to be the whole run.
 */
export function groupTrajectorySteps(steps, { maxSteps = DASHBOARD_MAX_STEPS } = {}) {
  const all = Array.isArray(steps) ? steps : [];
  const cap = Math.max(1, Math.min(2000, Number(maxSteps) || DASHBOARD_MAX_STEPS));
  const kept = all.length > cap ? all.slice(all.length - cap) : all;
  const groups = [];
  for (const s of kept) {
    const phase = phaseForStep(s);
    const step = {
      seq: s.seq ?? null, t: s.t ?? null, offsetMs: s.offsetMs ?? null,
      kind: String(s.kind || "event"), title: str(s.title, 160) || String(s.kind || "event"),
      detail: str(s.detail, 300) || "",
      role: s.role || null, laneId: s.laneId || s.role || null, phase,
    };
    const last = groups[groups.length - 1];
    if (last && last.phase === phase) {
      last.steps.push(step);
      last.count += 1;
      last.toSeq = step.seq;
    } else {
      groups.push({ phase, fromSeq: step.seq, toSeq: step.seq, count: 1, steps: [step] });
    }
  }
  return {
    groups,
    totalSteps: all.length,
    omittedSteps: all.length - kept.length,
    truncated: all.length > kept.length,
    phase: groups.length ? groups[groups.length - 1].phase : null,
  };
}

/**
 * What actually needs the human, evidence only: pending approvals (never
 * their payloads), paused runs, and an active human-control lock.
 */
export function needsYouFrom({ approvals = [], runs = [], hitl = null } = {}) {
  const out = [];
  const pending = (Array.isArray(approvals) ? approvals : [])
    .filter((a) => a && a.status === "pending" && typeof a.id === "string")
    .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
  for (const a of pending) {
    out.push({
      kind: "approval", id: a.id, runId: a.runId || null,
      tool: str(a.tool, 120), reason: str(a.reason, 300),
      createdAt: a.createdAt || null,
      action: { method: "POST", path: "/approvals/resolve", body: { id: a.id }, decisions: ["approve", "deny"] },
    });
  }
  for (const r of Array.isArray(runs) ? runs : []) {
    if (!r || r.status !== "paused" || !r.runId) continue;
    out.push({
      kind: "paused-run", id: r.runId, runId: r.runId,
      title: str(r.title, 160), createdAt: r.startedAt || null,
      action: { method: "POST", path: "/runs/" + r.runId + "/resume", body: {} },
    });
  }
  if (hitl && hitl.locked) {
    out.push({
      kind: "human-control", id: "hitl", runId: hitl.lock?.runId || null,
      since: hitl.lock?.since || null, by: str(hitl.lock?.by, 80),
      action: { method: "POST", path: "/hitl/resume", body: {} },
    });
  }
  return out;
}

/**
 * Routing as recorded: brain mode/reason, model attempts, terminal route
 * outcome, run-meta model. Reason is evidence or null with a note — the
 * dashboard must never render a why the daemon did not record.
 */
export function routingFromFrames(frames, run = null) {
  const attempts = [];
  let brain = null;
  let outcome = null;
  for (const f of Array.isArray(frames) ? frames : []) {
    if (!f || f.type !== "winkit") continue;
    if (f.event === "brain:plan" || f.event === "brain:fallback") {
      brain = { event: f.event, mode: str(f.mode, 40), reason: str(f.reason, 300), seq: f.seq ?? null };
    } else if (f.event === "model:attempt") {
      attempts.push({
        seq: f.seq ?? null, attemptId: str(f.attemptId, 80),
        model: str(f.model, 200), protocol: str(f.protocol, 40),
        unverified: str(f.unverified, 120),
      });
    } else if (f.event === "route:outcome" && f.outcome && typeof f.outcome === "object") {
      outcome = {
        seq: f.seq ?? null, model: str(f.outcome.model, 200),
        outcome: str(f.outcome.outcome, 60), attribution: str(f.outcome.attribution, 40),
      };
    }
  }
  const lastAttempt = attempts[attempts.length - 1] || null;
  const model = lastAttempt?.model || outcome?.model || str(run?.model, 200);
  const reason = brain?.reason
    || (lastAttempt?.unverified ? "delegated attempt: " + lastAttempt.unverified : null);
  return {
    model: model || null,
    providerKind: str(run?.providerKind, 80),
    mode: brain?.mode || null,
    reason,
    source: brain ? brain.event : lastAttempt ? "model:attempt" : outcome ? "route:outcome" : run?.model ? "run-meta" : null,
    note: reason ? null : "no routing reason recorded in journal",
    attempts: attempts.slice(-10),
    outcome,
  };
}

/**
 * Receipt marks + verdict from evidence. Marks: journal integrity, contract
 * checks (as recorded), verification, artifacts, context receipt, cost.
 * Verdict: UNCERTAIN on any journal-integrity failure; Verified only with a
 * verify pass on a clean journal; Failed on explicit terminal failure with
 * a clean journal; otherwise Unverified (running included).
 */
export function receiptMarksFrom({ run = null, frames = [], integrity = null, artifacts = [], verification = null } = {}) {
  const marks = [];
  const gapCount = Array.isArray(integrity?.gaps) ? integrity.gaps.length : 0;
  const integrityOk = integrity ? integrity.ok === true && gapCount === 0 && !integrity.corrupt : null;
  marks.push({
    id: "journal-integrity", label: "Journal integrity",
    state: integrityOk == null ? "unknown" : integrityOk ? "pass" : "uncertain",
    note: integrityOk === false
      ? "journal gap/corruption recorded; proof is UNCERTAIN for that range"
      : integrityOk == null ? "no journal integrity verdict available" : null,
    gaps: gapCount,
  });
  for (const [i, check] of (Array.isArray(run?.contractChecks) ? run.contractChecks : []).entries()) {
    marks.push({
      id: "contract-" + i, label: str(check.label, 200) || "Contract check",
      state: ["pass", "fail", "uncertain"].includes(check.state) ? check.state : "uncertain",
      note: str(check.note, 300),
    });
  }
  const verifyFrame = (Array.isArray(frames) ? frames : [])
    .filter((f) => f && f.type === "winkit" && (f.event === "verify" || f.event === "verify-gate"))
    .at(-1);
  const verified = verification === "verified" || verifyFrame?.status === "passed" || verifyFrame?.ok === true;
  const verifyFailed = verification === "failed" || verifyFrame?.status === "failed" || verifyFrame?.ok === false;
  marks.push({
    id: "verification", label: "Verification",
    state: verified ? "pass" : verifyFailed ? "fail" : "unknown",
    note: verified || verifyFailed ? null : "no verify pass recorded; treat as unchecked",
  });
  const artifactCount = Array.isArray(artifacts) ? artifacts.length : 0;
  marks.push({
    id: "artifacts", label: "Artifacts",
    state: artifactCount > 0 ? "pass" : "unknown",
    note: artifactCount > 0 ? null : "no file/output artifacts derived from the journal",
    count: artifactCount,
  });
  const hasContextReceipt = (Array.isArray(frames) ? frames : [])
    .some((f) => f && f.type === "winkit" && f.event === "run:context_receipt");
  marks.push({
    id: "context-receipt", label: "Context receipt",
    state: hasContextReceipt ? "pass" : "unknown",
    note: hasContextReceipt ? null : "no run:context_receipt frame recorded",
  });
  const costUsd = run && typeof run.costUsd === "number" && Number.isFinite(run.costUsd) ? run.costUsd : null;
  marks.push({
    id: "cost", label: "Cost",
    state: costUsd != null ? "pass" : "unknown",
    note: costUsd != null ? null : "cost unknown (never $0)",
    costUsd,
  });
  const status = String(run?.status || "").toLowerCase();
  let verdict = "Unverified";
  if (integrityOk === false) verdict = "UNCERTAIN";
  else if (verifyFailed || ["error", "failed", "failure"].includes(status)) verdict = "Failed";
  else if (verified && integrityOk === true && !["running", "paused"].includes(status)) verdict = "Verified";
  return { verdict, marks };
}

function contextPlugsFrom(view, frames) {
  const plugs = Array.isArray(view?.plugs) ? view.plugs : [];
  if (view && plugs.length) {
    return {
      available: view.available !== false, source: "manager",
      plugs: plugs.map((p) => ({
        id: str(p.id, 80), kind: str(p.kind, 40), priority: num(p.priority),
        enabled: p.enabled !== false, pages: num(p.pages),
        residentTokens: num(p.residentTokens), budgetTokens: num(p.budgetTokens),
        ingestedTokens: num(p.ingestedTokens), dedupedTokens: num(p.dedupedTokens),
        lastRefreshAt: num(p.lastRefreshAt),
      })),
      turn: num(view.turn), turnCap: num(view.turnCap),
      capUsedPct: num(view.capUsedPct), turnTokens: view.turnTokens || null,
      savedVsNaivePct: num(view.savedVsNaivePct),
    };
  }
  // Daemon restart empties the in-memory manager; the journal's
  // run:multi_context frame is still real evidence of what was plugged.
  const frame = (Array.isArray(frames) ? frames : [])
    .filter((f) => f && f.type === "winkit" && f.event === "run:multi_context")
    .at(-1);
  if (frame && Array.isArray(frame.plugs) && frame.plugs.length) {
    return {
      available: true, source: "journal",
      plugs: frame.plugs.slice(0, 32).map((id) => ({
        id: str(id, 80), kind: null, priority: null, enabled: true,
        pages: null, residentTokens: null, budgetTokens: null,
        ingestedTokens: null, dedupedTokens: null, lastRefreshAt: null,
      })),
      turn: null, turnCap: num(frame.capTokens), capUsedPct: null,
      turnTokens: num(frame.turnTokens) != null ? { last: num(frame.turnTokens), max: null, avg: null } : null,
      savedVsNaivePct: null,
      note: "plug bodies live in daemon memory; journal record shown after restart",
    };
  }
  return {
    available: !!view && view.available !== false, source: view ? "manager" : "none",
    plugs: [], turn: num(view?.turn), turnCap: num(view?.turnCap),
    capUsedPct: num(view?.capUsedPct), turnTokens: view?.turnTokens || null,
    savedVsNaivePct: num(view?.savedVsNaivePct),
    reason: view?.reason ? str(view.reason, 200) : view ? null : "multi-context view unavailable",
  };
}

/**
 * Assemble the dashboard/state payload. Inputs are already owner-scoped by
 * the caller (run/approvals/plugs belong to the caller's workspace family).
 */
export function buildDashboardState({
  workspaceId = null, run = null, frames = [], integrity = null,
  approvals = [], runs = [], hitl = null, contextPlugs = null,
  verification = null, now = Date.now(), maxSteps = DASHBOARD_MAX_STEPS,
} = {}) {
  const steps = buildReplaySteps(frames);
  const trajectory = groupTrajectorySteps(steps, { maxSteps });
  const status = String(run?.status || "").toLowerCase();
  if (run && !["running", "paused"].includes(status)
    && (trajectory.phase === "Work" || trajectory.phase === "Checkpoint")) {
    trajectory.phase = "Proof"; // finished with work done; verdict may be UNCERTAIN
  }
  const artifacts = extractArtifacts(frames);
  return {
    ok: true,
    version: 1,
    generatedAt: new Date(now).toISOString(),
    workspaceId,
    run: run || null,
    trajectory: { ...trajectory, lanes: summarizeRoleLanes(steps) },
    needsYou: needsYouFrom({ approvals, runs, hitl }),
    routing: routingFromFrames(frames, run),
    receipt: {
      ...receiptMarksFrom({ run, frames, integrity, artifacts, verification }),
      artifacts: artifacts.slice(0, 100).map((a) => ({
        kind: a.kind, path: a.path ? str(a.path, 400) : null,
        tool: a.tool || null, firstSeq: a.firstSeq, lastSeq: a.lastSeq, edits: a.edits,
      })),
      replayPath: run?.runId ? "/runs/" + run.runId + "/replay" : null,
      streamPath: run?.runId ? "/runs/" + run.runId + "/stream" : null,
    },
    contextPlugs: contextPlugsFrom(contextPlugs, frames),
  };
}
