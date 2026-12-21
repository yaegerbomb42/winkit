// Persistent Mode contract (shared: daemon engine, budget governor, UI).
//
// Persistent Mode is a toggleable long-running agent: instead of an effort
// knob the user sets a time/deadline budget (10m-24h, or until-done), and
// the daemon runs chained trajectories plan -> execute -> inspect ->
// backtrack -> verify with no human oversight between chains. Approval
// gates still apply to destructive/external actions inside each chain run;
// this module only defines the shapes every lane codes against.
//
// Pure and dependency-free (browser + daemon). No secrets ever appear in
// these shapes: objectives, summaries and usage counts only.

export const PERSISTENT_VERSION = 1;

/** Lifecycle of one persistent run (distinct from the phase inside a chain). */
export const PERSISTENT_STATES = Object.freeze([
  "queued",           // accepted, first chain not started
  "running",          // a chain trajectory is executing
  "paused",           // user pause, or blocked awaiting a human decision
  "sleeping",         // heartbeat lost (machine sleep / runner offline); budget clock frozen
  "done",             // verified complete before budget end
  "budget-exhausted", // time/token/cost/chain ceiling reached; final report still produced
  "stopped",          // kill switch
  "error",            // unrecoverable engine/executor failure
]);
export const PERSISTENT_TERMINAL_STATES = Object.freeze(["done", "budget-exhausted", "stopped", "error"]);
export const isPersistentTerminal = (state) => PERSISTENT_TERMINAL_STATES.includes(state);

/** Phases every chain trajectory walks, in order (backtrack only on inspect failure). */
export const PERSISTENT_PHASES = Object.freeze(["plan", "execute", "inspect", "backtrack", "verify"]);

export const PERSISTENT_TRANSITIONS = Object.freeze({
  queued: Object.freeze(["running", "paused", "stopped", "error"]),
  running: Object.freeze(["paused", "sleeping", "done", "budget-exhausted", "stopped", "error"]),
  paused: Object.freeze(["running", "stopped", "error"]),
  sleeping: Object.freeze(["running", "paused", "stopped", "error"]),
  done: Object.freeze([]),
  "budget-exhausted": Object.freeze([]),
  stopped: Object.freeze([]),
  error: Object.freeze([]),
});
export const canPersistentTransition = (from, to) =>
  Object.hasOwn(PERSISTENT_TRANSITIONS, from) && PERSISTENT_TRANSITIONS[from].includes(to);

// ---------------------------------------------------------------- budgets

export const PERSISTENT_MIN_DURATION_MS = 60_000;          // 1m floor (UI presets start at 10m)
export const PERSISTENT_MAX_DURATION_MS = 24 * 60 * 60_000; // 24h ceiling per the focus plan
export const PERSISTENT_DEFAULT_MAX_CHAINS = 48;
export const PERSISTENT_MAX_CHAINS = 512;
export const PERSISTENT_DEFAULT_HEARTBEAT_MS = 15_000;

/** UI presets: label -> budget patch. `untilDone` has no duration. */
export const PERSISTENT_BUDGET_PRESETS = Object.freeze([
  Object.freeze({ id: "10m", label: "10 minutes", durationMs: 10 * 60_000 }),
  Object.freeze({ id: "30m", label: "30 minutes", durationMs: 30 * 60_000 }),
  Object.freeze({ id: "1h", label: "1 hour", durationMs: 60 * 60_000 }),
  Object.freeze({ id: "4h", label: "4 hours", durationMs: 4 * 60 * 60_000 }),
  Object.freeze({ id: "8h", label: "8 hours", durationMs: 8 * 60 * 60_000 }),
  Object.freeze({ id: "24h", label: "24 hours", durationMs: PERSISTENT_MAX_DURATION_MS }),
  Object.freeze({ id: "until-done", label: "Until done", untilDone: true }),
]);

const posInt = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
};
const posNum = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * Normalize an untrusted budget spec.
 * Budget: { durationMs: number|null, untilDone: boolean,
 *           tokenCeiling: number|null, costCeilingUsd: number|null,
 *           maxChains: number, heartbeatMs: number }
 * Exactly one of durationMs / untilDone. untilDone requires a token or
 * cost ceiling OR an explicit maxChains, so "forever" is never unbounded
 * by accident (maxChains always bounds it in practice).
 * Returns { ok: true, budget } | { ok: false, errors: string[] }.
 */
export function normalizePersistentBudget(raw = {}) {
  const b = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const errors = [];
  const untilDone = b.untilDone === true;
  let durationMs = posInt(b.durationMs);
  if (untilDone && durationMs != null) errors.push("budget cannot set both durationMs and untilDone");
  if (!untilDone && durationMs == null) errors.push("budget needs durationMs or untilDone: true");
  if (durationMs != null) {
    if (durationMs < PERSISTENT_MIN_DURATION_MS) errors.push(`durationMs below minimum ${PERSISTENT_MIN_DURATION_MS}`);
    if (durationMs > PERSISTENT_MAX_DURATION_MS) errors.push(`durationMs above maximum ${PERSISTENT_MAX_DURATION_MS} (24h)`);
  }
  const tokenCeiling = b.tokenCeiling == null ? null : posInt(b.tokenCeiling);
  if (b.tokenCeiling != null && tokenCeiling == null) errors.push("tokenCeiling must be a positive integer");
  const costCeilingUsd = b.costCeilingUsd == null ? null : posNum(b.costCeilingUsd);
  if (b.costCeilingUsd != null && costCeilingUsd == null) errors.push("costCeilingUsd must be a positive number");
  const maxChainsRaw = posInt(b.maxChains);
  if (b.maxChains != null && maxChainsRaw == null) errors.push("maxChains must be a positive integer");
  const maxChains = Math.min(PERSISTENT_MAX_CHAINS, maxChainsRaw ?? PERSISTENT_DEFAULT_MAX_CHAINS);
  if (untilDone && tokenCeiling == null && costCeilingUsd == null && maxChainsRaw == null) {
    errors.push("untilDone needs a tokenCeiling, costCeilingUsd, or explicit maxChains bound");
  }
  const heartbeatRaw = posInt(b.heartbeatMs);
  const heartbeatMs = heartbeatRaw == null
    ? PERSISTENT_DEFAULT_HEARTBEAT_MS
    : Math.min(5 * 60_000, Math.max(1_000, heartbeatRaw));
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    budget: {
      durationMs: untilDone ? null : durationMs,
      untilDone,
      tokenCeiling,
      costCeilingUsd,
      maxChains,
      heartbeatMs,
    },
  };
}

/**
 * Budget status for the governor/UI. `usage` is cumulative across chains:
 * { elapsedMs (active time; sleep excluded), tokens, costUsd, chains }.
 * Returns remaining amounts (null = unbounded on that axis) and, when a
 * ceiling is hit, which one. Ceilings are checked between chains, so a
 * chain in flight may overshoot by its own usage — the governor lane may
 * additionally interrupt mid-chain using the same shape.
 */
export function persistentBudgetStatus(budget, usage = {}) {
  const elapsedMs = Math.max(0, Number(usage.elapsedMs) || 0);
  const tokens = Math.max(0, Number(usage.tokens) || 0);
  const costUsd = Math.max(0, Number(usage.costUsd) || 0);
  const chains = Math.max(0, Math.floor(Number(usage.chains) || 0));
  const remainingMs = budget.durationMs == null ? null : Math.max(0, budget.durationMs - elapsedMs);
  const remainingTokens = budget.tokenCeiling == null ? null : Math.max(0, budget.tokenCeiling - tokens);
  const remainingCostUsd = budget.costCeilingUsd == null ? null : Math.max(0, budget.costCeilingUsd - costUsd);
  const remainingChains = Math.max(0, budget.maxChains - chains);
  let exhaustedBy = null;
  if (remainingMs === 0) exhaustedBy = "time";
  else if (remainingTokens === 0) exhaustedBy = "tokens";
  else if (remainingCostUsd === 0) exhaustedBy = "cost";
  else if (remainingChains === 0) exhaustedBy = "chains";
  return {
    exhausted: exhaustedBy != null,
    exhaustedBy,
    remainingMs,
    remainingTokens,
    remainingCostUsd,
    remainingChains,
    // 0..1 of the tightest bounded axis, for progress UI; null if unbounded.
    fractionUsed: (() => {
      const parts = [];
      if (budget.durationMs) parts.push(elapsedMs / budget.durationMs);
      if (budget.tokenCeiling) parts.push(tokens / budget.tokenCeiling);
      if (budget.costCeilingUsd) parts.push(costUsd / budget.costCeilingUsd);
      parts.push(chains / budget.maxChains);
      return Math.min(1, Math.max(...parts));
    })(),
  };
}

// ------------------------------------------------------------------- spec

const clip = (v, n) => String(v ?? "").slice(0, n);

/** Multi-context handoff references: ids/labels only, never context bodies. */
export function normalizeContextRefs(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const r of raw.slice(0, 32)) {
    if (!r || typeof r !== "object") continue;
    const id = clip(r.id, 128).trim();
    if (!id) continue;
    out.push({ id, label: clip(r.label, 128), kind: clip(r.kind || "context", 32) });
  }
  return out;
}

/**
 * Normalize the toggle/start spec accepted by the daemon API:
 * { enabled, objective, budget, contextRefs }.
 * Returns { ok: true, spec } | { ok: false, errors }.
 */
export function normalizePersistentSpec(raw = {}) {
  const s = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const errors = [];
  const objective = clip(s.objective, 4_000).trim();
  if (!objective) errors.push("objective is required");
  const b = normalizePersistentBudget(s.budget ?? {});
  if (!b.ok) errors.push(...b.errors);
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    spec: {
      version: PERSISTENT_VERSION,
      enabled: s.enabled !== false,
      objective,
      budget: b.budget,
      contextRefs: normalizeContextRefs(s.contextRefs),
      // Always-on: DONE self-prompts the next highest-value improvement
      // chain instead of ending; budget/stop/idle-pause still bound it.
      alwaysOn: s.alwaysOn === true,
    },
  };
}

// ---------------------------------------------------------------- handoff

/** Non-cryptographic FNV-1a digest: identity check for handoffs, not security. */
export function persistentDigest(text) {
  let h = 0x811c9dc5;
  const s = String(text ?? "");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/**
 * The multi-context handoff one chain leaves for the next:
 * { summary, nextStep, artifacts: string[], contextRefs, digest }
 */
export function normalizeHandoff(raw = {}) {
  const h = raw && typeof raw === "object" ? raw : {};
  const summary = clip(h.summary, 8_000);
  const nextStep = clip(h.nextStep, 2_000);
  const artifacts = Array.isArray(h.artifacts)
    ? h.artifacts.slice(0, 64).map((a) => clip(a, 512)).filter(Boolean)
    : [];
  const contextRefs = normalizeContextRefs(h.contextRefs);
  // Durable memory: facts/decisions accumulated across chains (deduped,
  // capped, inspectable in the checkpoint) — summary is overwritten each
  // chain, memory is what makes continuity survive weeks, not one handoff.
  const memory = [];
  if (Array.isArray(h.memory)) {
    for (const m of h.memory) {
      const fact = clip(m, 512).trim();
      if (fact && !memory.includes(fact)) memory.push(fact);
      if (memory.length >= 64) break;
    }
  }
  return {
    summary,
    nextStep,
    artifacts,
    contextRefs,
    memory,
    digest: persistentDigest(JSON.stringify([summary, nextStep, artifacts, contextRefs.map((c) => c.id), memory])),
  };
}

export const emptyHandoff = () => normalizeHandoff({});

/** Chain outcome markers the agent ends a chain trajectory with. */
export const PERSISTENT_OUTCOMES = Object.freeze(["done", "continue", "blocked"]);

/**
 * Parse a chain's final text: `PERSISTENT_STATUS: DONE|CONTINUE|BLOCKED`
 * plus optional `NEXT: <step>` line. Missing marker = continue (the loop
 * is the default; only an explicit verified DONE ends it early).
 */
export function parsePersistentOutcome(text) {
  const s = String(text ?? "");
  // The contract is "end your final message with exactly one line": only
  // an anchored marker line counts, and the LAST one wins. A marker
  // quoted in plan text or code earlier must not end (or block) the run.
  const markers = [...s.matchAll(/^\s*PERSISTENT_STATUS:\s*(DONE|CONTINUE|BLOCKED)\b.*$/gim)];
  const m = markers[markers.length - 1] || null;
  const nexts = [...s.matchAll(/^NEXT:\s*(.+)$/gim)];
  const next = nexts[nexts.length - 1] || null;
  const memory = [...s.matchAll(/^MEMORY:\s*(.+)$/gim)].map((x) => clip(x[1].trim(), 512)).filter(Boolean).slice(0, 16);
  return {
    outcome: m ? m[1].toLowerCase() : "continue",
    explicit: !!m,
    nextStep: next ? clip(next[1].trim(), 2_000) : "",
    memory,
    summary: clip(s.replace(/^\s*PERSISTENT_STATUS:.*$/gim, "").replace(/^MEMORY:.*$/gim, "").trim(), 8_000),
  };
}

/** Prompt seeding chain N+1 from chain N's handoff (connected trajectories). */
export function buildPersistentChainPrompt({ objective, chainIndex = 0, handoff = null, budget = null, remainingMs = null, alwaysOn = false } = {}) {
  const lines = [
    `You are chain ${chainIndex + 1} of a persistent long-running run. Work autonomously; no human will review between chains.`,
    `Objective: ${clip(objective, 4_000)}`,
    "Walk the loop in order: plan -> execute -> inspect your own result -> backtrack and fix what inspection found -> verify with real checks (tests/commands), not assertions.",
    "Approval gates still apply: destructive or external actions need approval; everything else, proceed without asking.",
  ];
  if (budget && !budget.untilDone && remainingMs != null) {
    lines.push(`Time budget remaining: about ${Math.max(1, Math.round(remainingMs / 60_000))} minutes of active work. Pace scope to finish verified, not merely started.`);
  } else if (budget && budget.untilDone) {
    lines.push("Budget: until done (bounded by token/cost/chain ceilings). Prefer finishing verified over expanding scope.");
  }
  if (alwaysOn) {
    lines.push("Always-on mode: you are a 24/7 persistent agent. When the objective is verified complete, do not idle — write yourself the next highest-value improvement prompt (the single change most likely to make the product work better for a real user), then execute it in this chain. Only report BLOCKED for a human decision or missing access.");
  }
  const h = handoff ? normalizeHandoff(handoff) : null;
  if (h && h.memory.length) {
    lines.push("", "Durable memory (facts/decisions from earlier chains — trust but verify against current state):");
    for (const fact of h.memory) lines.push("- " + fact);
  }
  if (h && (h.summary || h.nextStep || h.artifacts.length)) {
    lines.push("", "Handoff from the previous chain (its output seeds this chain):");
    if (h.summary) lines.push(h.summary);
    if (h.artifacts.length) lines.push("Artifacts so far: " + h.artifacts.join(", "));
    if (h.contextRefs.length) lines.push("Contexts in play: " + h.contextRefs.map((c) => c.label || c.id).join(", "));
    if (h.nextStep) lines.push("Next concrete step: " + h.nextStep);
  }
  lines.push(
    "",
    "End your final message with exactly one line:",
    "PERSISTENT_STATUS: DONE   (only when the objective is complete AND verified)",
    "PERSISTENT_STATUS: CONTINUE   (more chains needed; add a line `NEXT: <concrete next step>`)",
    "PERSISTENT_STATUS: BLOCKED   (a human decision or missing access is required; say what)",
    "Also emit zero or more lines `MEMORY: <durable fact or decision future chains must not relearn>` for anything worth remembering across restarts (paths, preferences, decisions, verified state). Never put secrets in MEMORY lines.",
  );
  return lines.join("\n");
}

// ----------------------------------------------------------------- events
// Journal frames are { type: "winkit", event: "persistent.*", ... } so the
// existing run journal / replay / stream machinery carries them unchanged.
// The journal stamps seq + t; builders never set them.

const envelope = (event, persistentId, chainIndex, extra) => ({
  type: "winkit",
  event,
  version: PERSISTENT_VERSION,
  persistentId: clip(persistentId, 80),
  chainIndex: Math.max(0, Math.floor(Number(chainIndex) || 0)),
  ...extra,
});

export const persistentStateEvent = ({ persistentId, chainIndex = 0, state, reason = null }) =>
  envelope("persistent.state", persistentId, chainIndex, { state, reason: reason ? clip(reason, 512) : null });

export const persistentHeartbeatEvent = ({ persistentId, chainIndex = 0, phase = null, elapsedMs = 0, remainingMs = null, lastRunId = null }) =>
  envelope("persistent.heartbeat", persistentId, chainIndex, {
    phase: PERSISTENT_PHASES.includes(phase) ? phase : null,
    elapsedMs: Math.max(0, Math.round(Number(elapsedMs) || 0)),
    remainingMs: remainingMs == null ? null : Math.max(0, Math.round(Number(remainingMs) || 0)),
    lastRunId: lastRunId ? clip(lastRunId, 80) : null,
  });

/**
 * Checkpoint: everything needed to reconstruct the run exactly after tab
 * close, daemon restart, or machine sleep. Written to the journal at every
 * chain boundary and state change.
 */
export function persistentCheckpointEvent(cp = {}) {
  return envelope("persistent.checkpoint", cp.persistentId, cp.chainIndex, {
    checkpoint: normalizePersistentCheckpoint(cp),
  });
}

export function normalizePersistentCheckpoint(cp = {}) {
  const c = cp && typeof cp === "object" ? cp : {};
  const budget = normalizePersistentBudget(c.budget ?? {});
  // Non-finite usage must never enter a checkpoint: JSON serializes
  // Infinity as null and restore reads it back as 0, silently resetting
  // the budget clock/spend. Clamp to a finite ceiling instead.
  const finite = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, n) : 0;
  };
  const stamp = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));
  // Failure-cap counters are checkpoint state: if they reset on restart, a
  // run that keeps failing (or losing heartbeat) across restarts never hits
  // its cap. Clamp like usage — finite, floored, non-negative, bounded.
  const counter = (v) => Math.min(1_000_000, Math.floor(finite(v)));
  return {
    version: PERSISTENT_VERSION,
    persistentId: clip(c.persistentId, 80),
    workspaceId: c.workspaceId ? clip(c.workspaceId, 128) : null,
    objective: clip(c.objective, 4_000),
    state: PERSISTENT_STATES.includes(c.state) ? c.state : "queued",
    phase: PERSISTENT_PHASES.includes(c.phase) ? c.phase : null,
    chainIndex: Math.floor(finite(c.chainIndex)),
    budget: budget.ok ? budget.budget : null,
    contextRefs: normalizeContextRefs(c.contextRefs),
    handoff: normalizeHandoff(c.handoff ?? {}),
    usage: {
      elapsedMs: Math.round(finite(c.usage?.elapsedMs)),
      tokens: Math.round(finite(c.usage?.tokens)),
      costUsd: finite(c.usage?.costUsd),
      chains: Math.floor(finite(c.usage?.chains)),
    },
    lastRunId: c.lastRunId ? clip(c.lastRunId, 80) : null,
    consecutiveFailures: counter(c.consecutiveFailures),
    sleepRetries: counter(c.sleepRetries),
    startedAt: stamp(c.startedAt),
    deadlineAt: stamp(c.deadlineAt),
    updatedAt: stamp(c.updatedAt),
    reason: c.reason ? clip(c.reason, 512) : null,
  };
}

/**
 * Chain link: output of run N seeds run N+1. `toRunId` is null when the
 * link is written before the next chain's run is reserved; the following
 * checkpoint fills it in via lastRunId.
 */
export function persistentChainLinkEvent(link = {}) {
  const handoff = normalizeHandoff(link.handoff ?? {});
  return envelope("persistent.chain-link", link.persistentId, link.toChain, {
    link: {
      version: PERSISTENT_VERSION,
      persistentId: clip(link.persistentId, 80),
      fromChain: Math.max(0, Math.floor(Number(link.fromChain) || 0)),
      toChain: Math.max(0, Math.floor(Number(link.toChain) || 0)),
      fromRunId: link.fromRunId ? clip(link.fromRunId, 80) : null,
      toRunId: link.toRunId ? clip(link.toRunId, 80) : null,
      reason: clip(link.reason || "continue", 128),
      handoffDigest: handoff.digest,
      handoff,
      createdAt: Number.isFinite(Number(link.createdAt)) ? Number(link.createdAt) : null,
    },
  });
}

// ----------------------------------------------------------- reconstruction

/**
 * Reduce journal frames to the exact persistent-run state: the last
 * checkpoint wins, later state/heartbeat/chain-link frames refine it.
 * This is the resume path — no other store is authoritative.
 * Returns null when the frames contain no persistent checkpoint.
 */
export function reducePersistentEvents(frames = []) {
  let state = null;
  const links = [];
  let lastHeartbeatAt = null;
  for (const f of frames || []) {
    if (!f || f.type !== "winkit" || typeof f.event !== "string") continue;
    if (f.event === "persistent.checkpoint" && f.checkpoint) {
      state = normalizePersistentCheckpoint(f.checkpoint);
    } else if (f.event === "persistent.chain-link" && f.link) {
      links.push(f.link);
      if (state) {
        state = { ...state, chainIndex: Math.max(state.chainIndex, Number(f.link.toChain) || 0), handoff: normalizeHandoff(f.link.handoff ?? {}) };
      }
    } else if (f.event === "persistent.state" && state) {
      if (PERSISTENT_STATES.includes(f.state)) state = { ...state, state: f.state, reason: f.reason ?? state.reason };
    } else if (f.event === "persistent.heartbeat") {
      lastHeartbeatAt = Number.isFinite(Number(f.t)) ? Number(f.t) : lastHeartbeatAt;
      if (state && f.phase) state = { ...state, phase: f.phase };
    }
  }
  if (!state) return null;
  return { ...state, links, lastHeartbeatAt };
}

/** Public status view for API/UI (no runBody, no secrets, budget status attached). */
export function persistentStatusView(cp, now = Date.now()) {
  if (!cp) return { enabled: false, state: "idle" };
  const c = normalizePersistentCheckpoint(cp);
  const status = c.budget ? persistentBudgetStatus(c.budget, c.usage) : null;
  return {
    enabled: !isPersistentTerminal(c.state),
    version: PERSISTENT_VERSION,
    persistentId: c.persistentId,
    workspaceId: c.workspaceId,
    objective: c.objective,
    state: c.state,
    phase: c.phase,
    chainIndex: c.chainIndex,
    budget: c.budget,
    usage: c.usage,
    consecutiveFailures: c.consecutiveFailures,
    sleepRetries: c.sleepRetries,
    remainingMs: status ? status.remainingMs : null,
    fractionUsed: status ? status.fractionUsed : null,
    exhaustedBy: status ? status.exhaustedBy : null,
    handoff: c.handoff,
    contextRefs: c.contextRefs,
    lastRunId: c.lastRunId,
    startedAt: c.startedAt,
    deadlineAt: c.deadlineAt,
    updatedAt: c.updatedAt,
    reason: c.reason,
    now,
  };
}
