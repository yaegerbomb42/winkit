import type { HitlStatus } from "./daemon";

/**
 * Pure HITL control-state derivation for the VM screen. The daemon lock file is
 * the source of truth (survives page reload); local state only tracks an
 * in-flight takeover/resume click and whether the last status poll failed.
 */
export type HitlControlState = "offline" | "unknown" | "agent" | "human" | "taking-over" | "resuming";

export type HitlUi = {
  state: HitlControlState;
  /** Header button label, or null when no control action should be offered. */
  actionLabel: string | null;
  actionEnabled: boolean;
  /** Bar shown over the VM frame while the human holds control. */
  banner: string | null;
};

export function deriveHitlUi(input: {
  live: boolean;
  hitl: HitlStatus | null;
  /** Last status poll failed (daemon unreachable / older daemon without HITL). */
  stale: boolean;
  acting: "takeover" | "resume" | null;
}): HitlUi {
  const { live, hitl, stale, acting } = input;
  if (!live) return { state: "offline", actionLabel: null, actionEnabled: false, banner: null };
  if (acting === "takeover") return { state: "taking-over", actionLabel: "Taking control…", actionEnabled: false, banner: null };
  if (acting === "resume") {
    return { state: "resuming", actionLabel: "Resuming agent…", actionEnabled: false, banner: "You have control — resuming agent…" };
  }
  if (!hitl) {
    // Never got a status (older daemon or unreachable): don't offer a button
    // whose effect we cannot confirm.
    return { state: "unknown", actionLabel: "Take Control", actionEnabled: false, banner: null };
  }
  if (hitl.locked) {
    const by = hitl.lock?.by;
    const banner =
      by === "loopguard"
        ? "You have control — LoopGuard paused the agent"
        : stale
          ? "You have control — connection to daemon lost, resume may fail"
          : "You have control — Resume Agent when you're done";
    return { state: "human", actionLabel: "Resume Agent", actionEnabled: true, banner };
  }
  return { state: "agent", actionLabel: "Take Control", actionEnabled: !stale, banner: null };
}

/* ───────────── Hand Over & Resume: takeover state machine ─────────────
 *
 * Pure model layered on the daemon lock/approval signals above. The daemon
 * remains the source of truth for who holds control; this machine tracks the
 * handover ceremony around it: a request (agent blocked on a login wall,
 * 2FA, captcha, approval, or LoopGuard), the human-control interval with
 * before/after step frames, and the resume that hands control back with the
 * after-state noted for the agent.
 */

export type HandoverReason = "manual" | "approval" | "login" | "two-factor" | "captcha" | "loopguard";
export type HandoverPhase = "idle" | "requested" | "human-control" | "resuming";

export type StepFrame = {
  kind: "before" | "after";
  at: string;
  /** Captured frame as a data URL when the viewer allowed capture, else null. */
  image: string | null;
};

export type HandoverState = {
  phase: HandoverPhase;
  reason: HandoverReason | null;
  /** Human-readable detail (approval tool/reason, lock owner, …). */
  detail: string;
  requestedAt: string | null;
  since: string | null;
  frames: StepFrame[];
};

/** A handover request the human ignores expires back to idle (the underlying
 * approval, if any, still lives in its own card). */
export const HANDOVER_REQUEST_TIMEOUT_MS = 5 * 60 * 1000;

export const initialHandover: HandoverState = {
  phase: "idle",
  reason: null,
  detail: "",
  requestedAt: null,
  since: null,
  frames: [],
};

export type HandoverEvent =
  | { type: "request"; reason: HandoverReason; detail?: string; at: string }
  | { type: "confirm"; at: string; frame?: StepFrame }
  | { type: "resume"; at: string; frame?: StepFrame }
  | { type: "resumed" }
  | { type: "cancel" }
  | { type: "timeout"; now: string }
  | { type: "fail" };

/**
 * Advance the machine. Illegal transitions return the state unchanged so a
 * stale poll or double click can never corrupt the ceremony.
 */
export function transitionHandover(state: HandoverState, event: HandoverEvent): HandoverState {
  switch (event.type) {
    case "request":
      if (state.phase !== "idle") return state;
      return {
        phase: "requested",
        reason: event.reason,
        detail: event.detail ?? "",
        requestedAt: event.at,
        since: null,
        frames: [],
      };
    case "confirm":
      // Lock observed (or takeover click succeeded): human holds control.
      // From idle this is a manual takeover with no preceding request.
      if (state.phase === "human-control" || state.phase === "resuming") return state;
      return {
        ...state,
        phase: "human-control",
        reason: state.reason ?? "manual",
        since: event.at,
        frames: event.frame ? [event.frame] : state.frames,
      };
    case "resume":
      if (state.phase !== "human-control") return state;
      return {
        ...state,
        phase: "resuming",
        frames: event.frame ? [...state.frames.filter((f) => f.kind !== "after"), event.frame] : state.frames,
      };
    case "resumed":
      if (state.phase !== "resuming") return state;
      return { ...initialHandover, frames: state.frames };
    case "cancel":
      // Only a pending request can be dismissed; human control ends via resume.
      if (state.phase !== "requested") return state;
      return initialHandover;
    case "timeout": {
      if (state.phase !== "requested" || !state.requestedAt) return state;
      const elapsed = Date.parse(event.now) - Date.parse(state.requestedAt);
      return elapsed >= HANDOVER_REQUEST_TIMEOUT_MS ? initialHandover : state;
    }
    case "fail":
      // Resume/takeover call failed: fall back to the last confirmed phase.
      if (state.phase === "resuming") return { ...state, phase: "human-control" };
      if (state.phase === "requested") return initialHandover;
      return state;
  }
}

const REASON_PATTERNS: { reason: HandoverReason; pattern: RegExp }[] = [
  { reason: "captcha", pattern: /captcha|recaptcha|hcaptcha|turnstile|verify you are human/i },
  { reason: "two-factor", pattern: /two[- ]factor|2fa|one[- ]time (code|password)|otp|authenticator/i },
  { reason: "login", pattern: /log ?in|sign ?in|password|credential|session expired/i },
];

/** Classify why the agent is blocked from approval tool/reason text. */
export function classifyHandoverReason(text: string): HandoverReason {
  for (const { reason, pattern } of REASON_PATTERNS) {
    if (pattern.test(text)) return reason;
  }
  return "approval";
}

/**
 * Derive a handover request from live daemon signals: a pending approval
 * (agent blocked) or a LoopGuard lock. Returns null when nothing is asking
 * for the human. A plain user lock is manual control, not a request.
 */
export function detectHandoverRequest(
  hitl: HitlStatus | null,
  at: string,
): Extract<HandoverEvent, { type: "request" }> | null {
  if (!hitl) return null;
  if (hitl.locked && hitl.lock?.by === "loopguard") {
    return { type: "request", reason: "loopguard", detail: "LoopGuard paused the agent", at };
  }
  const pending = (hitl.approvals ?? []).find((a) => a.status === "pending");
  if (pending && !hitl.locked) {
    const text = `${pending.tool} ${pending.reason} ${pending.input}`;
    return { type: "request", reason: classifyHandoverReason(text), detail: `${pending.tool} · ${pending.reason}`, at };
  }
  return null;
}

const REASON_LABEL: Record<HandoverReason, string> = {
  manual: "You took control",
  approval: "The agent needs your approval",
  login: "The agent hit a login wall",
  "two-factor": "The agent needs a two-factor code",
  captcha: "The agent hit a captcha",
  loopguard: "LoopGuard paused the agent",
};

/** Banner copy for the current phase, or null when no banner should show. */
export function handoverBanner(state: HandoverState): string | null {
  switch (state.phase) {
    case "idle":
      return null;
    case "requested":
      return `${state.reason ? REASON_LABEL[state.reason] : "The agent needs you"} — take over the VM screen to handle it`;
    case "human-control":
      return "Your turn — interact on the VM screen, then click Resume";
    case "resuming":
      return "Handing control back to the agent…";
  }
}

/** Before/after strip entries in display order, with placeholder labels. */
export function stripFrames(state: HandoverState): { kind: "before" | "after"; label: string; image: string | null }[] {
  if (state.phase === "idle" && state.frames.length === 0) return [];
  const before = state.frames.find((f) => f.kind === "before");
  const after = state.frames.find((f) => f.kind === "after");
  const entries: { kind: "before" | "after"; label: string; image: string | null }[] = [
    { kind: "before", label: before ? `Before · ${before.at.slice(11, 19)}` : "Before", image: before?.image ?? null },
  ];
  if (after || state.phase === "resuming") {
    entries.push({ kind: "after", label: after ? `After · ${after.at.slice(11, 19)}` : "After", image: after?.image ?? null });
  }
  return entries;
}

/**
 * Note sent with resume so the agent knows what the human did and that the
 * after-state was captured. The daemon appends its own takeover delta and
 * re-observe instruction; this carries the human's words plus frame times.
 */
export function composeResumeNote(state: HandoverState, note: string): string {
  const parts: string[] = [];
  if (note.trim()) parts.push(note.trim());
  const before = state.frames.find((f) => f.kind === "before");
  const after = state.frames.find((f) => f.kind === "after");
  if (before && after) {
    parts.push(`[handover] Human handled: ${state.reason ?? "manual"}; screen before ${before.at}, after ${after.at}.`);
  } else if (state.reason && state.reason !== "manual") {
    parts.push(`[handover] Human handled: ${state.reason}.`);
  }
  return parts.join(" ");
}
