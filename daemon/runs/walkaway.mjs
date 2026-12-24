// Walk-away operation: the human does not have to watch work get done.
//
// Run config already let users pick oversight/autonomy/check-ins/
// notifications, but those choices only reached the agent as prompt text.
// This module turns them into enforced runtime policy for Claude Code runs:
//   - a check-in cadence (milestones / hourly / frequent / end-only),
//   - a notification decision per event kind (silent really is silent),
//   - consequential-action flagging (T2: destructive/external/spend/send),
//   - a delivery receipt that only says "verified" with evidence in hand.
//
// Honest limits: browser/local runs still need the user's machine awake;
// a consequential tool call observed in the stream is flagged, not
// retroactively gated (pre-execution gating lives in the approval queue /
// pretool hook). Recovery itself is the resource controller's job; this
// layer reports it instead of letting it happen silently.
import { normalizeRunConfig, OVERSIGHT_MS } from "./run-config.mjs";
import { classifyRisk } from "./local-first.mjs";

export const CHECKIN_INTERVAL_MS = Object.freeze({
  end: null,
  milestones: null, // event-driven, see milestoneEvery
  hourly: 3_600_000,
  frequent: 900_000,
});
export const MILESTONE_EVERY = Object.freeze({ end: Infinity, milestones: 10, hourly: Infinity, frequent: 5 });

/** The walk-away contract for one run, derived from its config. */
export function walkawayPlan(rawConfig = {}) {
  const c = normalizeRunConfig(rawConfig);
  const unattended =
    c.autonomy === "autonomous" || c.autonomy === "overnight" ||
    c.oversight === "overnight" || c.oversight === "until-done";
  return Object.freeze({
    promise: "start-it-and-walk-away",
    oversight: c.oversight,
    oversightMs: OVERSIGHT_MS[c.oversight],
    autonomy: c.autonomy,
    unattended,
    checkins: c.checkins,
    checkinIntervalMs: CHECKIN_INTERVAL_MS[c.checkins],
    milestoneEvery: MILESTONE_EVERY[c.checkins],
    notifications: c.notifications,
    // Approvals are only for consequential actions; everything else runs.
    approvalPolicy: c.tools === "off" ? "no-tools"
      : c.tools === "approve-each" ? "approve-state-changes"
      : "consequential-only",
    recovery: "stall-recovery+checkpoint-resume",
    delivery: "verified-or-uncertain",
    machineMustStayAwake: true,
  });
}

const NOTIFY_MATRIX = Object.freeze({
  silent: Object.freeze([]),
  approvals: Object.freeze(["approval"]),
  milestones: Object.freeze(["checkin", "approval", "finish", "uncertain"]),
  frequent: Object.freeze(["checkin", "approval", "finish", "uncertain", "recovery", "paused", "resumed"]),
});

/** Does this run's notification setting allow pinging the human for `event`? */
export function shouldNotify(rawConfig, event) {
  const c = normalizeRunConfig(rawConfig);
  return (NOTIFY_MATRIX[c.notifications] || []).includes(event);
}

const MILESTONE_KINDS = new Set(["tool", "command", "file"]);

/**
 * Stateful tracker fed every telemetry record of a run. Returns derived
 * records to journal: check-ins at the configured cadence and
 * approval-needed flags for consequential actions. Pure apart from its
 * own counters; clock injected for tests.
 */
export function createWalkawayTracker(rawConfig = {}, { startedAt = Date.now(), now = () => Date.now(), runId = null } = {}) {
  const plan = walkawayPlan(rawConfig);
  let milestones = 0;
  let checkins = 0;
  let approvalsFlagged = 0;
  let recoveries = 0;
  let lastCheckinAt = startedAt;
  let lastMilestoneAtCheckin = 0;

  function checkin(reason, at) {
    checkins += 1;
    lastCheckinAt = at;
    lastMilestoneAtCheckin = milestones;
    return {
      at, elapsedMs: at - startedAt, kind: "checkin", runId,
      checkinSeq: checkins, reason, milestones,
      summary: `Still working without you: ${milestones} tool/file/command step(s) so far, ` +
        `${recoveries} recover${recoveries === 1 ? "y" : "ies"}, ` +
        `${approvalsFlagged} consequential action(s) flagged. Next check-in per "${plan.checkins}" setting.`,
    };
  }

  return {
    plan,
    get stats() { return { milestones, checkins, approvalsFlagged, recoveries }; },
    observe(record = {}) {
      const out = [];
      const at = Number.isFinite(record.at) ? record.at : now();
      if (MILESTONE_KINDS.has(record.kind)) {
        milestones += 1;
        const risk = classifyRisk({
          kind: record.tool || record.kind,
          command: record.command || "",
          summary: [record.summary || "", record.command || ""].join(" "),
          external: record.external, destructive: record.destructive, spend: record.spend,
        });
        if (risk === "T2" && plan.approvalPolicy !== "no-tools") {
          approvalsFlagged += 1;
          out.push({
            at, elapsedMs: at - startedAt, kind: "approval-needed", runId,
            approvalSeq: approvalsFlagged, tool: record.tool || record.kind,
            summary: "Consequential action observed (destructive/external/spend/send class). " +
              "Winkit only interrupts you for this class; everything else runs unattended.",
            command: record.command || undefined,
          });
        }
      }
      if (record.kind === "resource-decision" && /stall|recover/i.test(String(record.action || record.reason || ""))) {
        recoveries += 1;
        out.push({
          at, elapsedMs: at - startedAt, kind: "recovery", runId, recoveries,
          summary: "Stall detected; Winkit recovered on its own instead of waiting for a human to notice.",
        });
      }
      const milestoneDue = milestones - lastMilestoneAtCheckin >= plan.milestoneEvery;
      const timeDue = plan.checkinIntervalMs != null && at - lastCheckinAt >= plan.checkinIntervalMs;
      if (milestoneDue || timeDue) out.push(checkin(milestoneDue ? "milestones" : "interval", at));
      return out;
    },
    /** Final check-in when the run ends (skipped for end-only duplicates). */
    finish(at = now()) {
      if (plan.checkins === "end") return [checkin("end", at)];
      return [];
    },
  };
}

// Scoped negation patterns for deliveryReceipt: each names the verified /
// tests-passed claim it negates, so benign negations elsewhere in the
// result text ("no regressions; tests passed") never veto a real claim.
const NEGATED_VERIFICATION = [
  /\bunverified\b/i,
  /\bnot[-\s]+(?:yet[-\s]+|fully[-\s]+|independently[-\s]+)?verified\b/i,
  /\bnever verified\b/i,
  /\b(?:is|was|are|were)(?: ?n[o']t| not) verified\b/i,
  /\bno (?:tests?|checks?) (?:pass|passed|green)\b/i,
  /\b(?:tests?|checks?) (?:did ?n[o']t|have ?n[o']t|has ?n[o']t|were not|was not|are not|is not) (?:pass|passed|green)\b/i,
  /\bcould ?n[o']t (?:be )?verif\w*/i,
  /\bunable to verif\w*/i,
  /\bfailed to verif\w*/i,
  /\bverification (?:failed|incomplete|pending|not (?:performed|done|completed))\b/i,
  /\b(?:no|without) verification\b/i,
  /\bverified\s*[:=]\s*(?:false|no)\b/i,
  /\b(?:tests?|checks?) passed\s*[:=]\s*(?:false|no)\b/i,
];

/**
 * Delivery receipt: "verified" requires evidence, not the agent's say-so.
 * Evidence = a verification-phase resource decision, or a successful
 * tool-result after one, or an explicit verified/tests-passed statement in
 * the result text. Anything else that finished is "unverified"; unknown
 * outcomes stay "uncertain" and are never rounded up.
 */
export function deliveryReceipt(result = {}, records = [], trackerStats = {}) {
  const outcome = String(result.outcome || "uncertain");
  const resultRec = [...records].reverse().find((r) => r.kind === "result");
  const verifyDecision = records.some((r) => r.kind === "resource-decision" && /verify/i.test(String(r.action || "")));
  const evidenceResults = records.filter((r) => r.kind === "tool-result" && r.ok).length;
  const text = String(resultRec?.text || "");
  // Explicit negation is evidence AGAINST verification: "not verified",
  // "no tests passed", "verified: false", "could not verify" must never
  // match the positive claim below. Any negation vetoes the stated claim
  // and verify-phase evidence alike -- the safe direction is "unverified",
  // never a false verified receipt. Benign negations elsewhere ("no
  // regressions; tests passed") do not match these scoped patterns.
  const negatedVerification = NEGATED_VERIFICATION.some((p) => p.test(text));
  const statedVerified = /\b(verified|tests? (pass|passed|green)|checks? (pass|passed|green))\b/i.test(text)
    && !negatedVerification;
  const files = [...new Set(records.map((r) => r.file).filter(Boolean))];
  let delivery;
  if (outcome === "done" && (verifyDecision || statedVerified) && !negatedVerification) delivery = "verified";
  else if (outcome === "done") delivery = "unverified";
  else if (["failed", "deadline", "quota", "stalled", "stopped", "unavailable"].includes(outcome)) delivery = "failed";
  else delivery = "uncertain";
  return Object.freeze({
    kind: "delivery",
    outcome,
    delivery,
    verified: delivery === "verified",
    evidence: { verifyPhase: verifyDecision, successfulToolResults: evidenceResults, statedVerified, negatedVerification },
    filesTouched: files,
    checkins: trackerStats.checkins || 0,
    approvalsFlagged: trackerStats.approvalsFlagged || 0,
    recoveries: trackerStats.recoveries || 0,
    summary: delivery === "verified"
      ? "Delivered with verification evidence. You did not need to watch."
      : delivery === "unverified"
        ? "Delivered, but without verification evidence — treat as unproven until checked."
        : delivery === "failed"
          ? `Not delivered (${outcome}). Partial work and the journal are preserved for resume.`
          : "Outcome UNCERTAIN: Winkit will not guess or auto-retry; check before duplicating.",
  });
}
