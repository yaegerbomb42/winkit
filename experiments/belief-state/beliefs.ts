/**
 * Belief-State Runtime (BSR) prototype.
 *
 * The current architecture treats the transcript as the source of truth and
 * compiles it down to fit a budget. BSR inverts that: the source of truth is a
 * small typed belief store, and the transcript is a cache you may drop.
 *
 * A belief is a (subject, attribute) pair. Two event kinds feed it:
 *   - assert  : a decision or fact the agent commits to (newest assertion wins);
 *   - observe : evidence from a tool or the environment (never silently
 *               overwrites a decision, but is surfaced when it disagrees).
 *
 * The store is append-only at the event level and folded deterministically, so
 * the same event stream always produces the same prompt projection.
 */

export type BeliefKind = "decision" | "fact" | "constraint" | "observation";

export type BeliefEvent =
  | { type: "assert"; subject: string; attribute: string; value: string; kind?: Exclude<BeliefKind, "observation">; source?: string; at?: number }
  | { type: "observe"; subject: string; attribute: string; value: string; source?: string; at?: number }
  | { type: "retract"; subject: string; attribute: string; source?: string; at?: number }
  | { type: "resolve"; subject: string; attribute: string; value: string; at?: number }
  | { type: "pin"; subject: string; attribute: string; at?: number }
  | { type: "unpin"; subject: string; attribute: string; at?: number };

export type BeliefEntry = {
  seq: number;
  type: "assert" | "observe";
  value: string;
  kind: BeliefKind;
  source: string;
  at: number;
};

export type Belief = {
  key: string;
  subject: string;
  attribute: string;
  pinned: boolean;
  /** Newest assertion (the current decision), or null after a retract. */
  active: BeliefEntry | null;
  /** Newest observation (evidence), independent of the active assertion. */
  observed: BeliefEntry | null;
  /** Every entry ever recorded, chronological. */
  entries: BeliefEntry[];
  /** Assertions that were replaced by a newer one (chronological). */
  superseded: BeliefEntry[];
  retractedAt: number | null;
  /** Times the same assertion was re-asserted. */
  hits: number;
};

export type BeliefState = {
  seq: number;
  beliefs: Map<string, Belief>;
};

export const beliefKey = (subject: string, attribute: string): string => String(subject).trim() + "::" + String(attribute).trim();

export const normalizeValue = (value: unknown): string => String(value ?? "").replace(/\s+/g, " ").trim().toLowerCase();

export function createBeliefState(): BeliefState {
  return { seq: 0, beliefs: new Map() };
}

function getOrCreate(state: BeliefState, subject: string, attribute: string): Belief {
  const key = beliefKey(subject, attribute);
  const existing = state.beliefs.get(key);
  if (existing) return existing;
  const belief: Belief = {
    key,
    subject: String(subject).trim(),
    attribute: String(attribute).trim(),
    pinned: false,
    active: null,
    observed: null,
    entries: [],
    superseded: [],
    retractedAt: null,
    hits: 0,
  };
  state.beliefs.set(key, belief);
  return belief;
}

/**
 * Folds one event into the state (mutating) and returns the touched belief.
 * Deterministic: the same sequence of events produces the same state.
 */
export function applyEvent(state: BeliefState, event: BeliefEvent): Belief {
  const seq = ++state.seq;
  const at = typeof event.at === "number" ? event.at : seq;
  const belief = getOrCreate(state, event.subject, event.attribute);

  switch (event.type) {
    case "pin":
      belief.pinned = true;
      return belief;
    case "unpin":
      belief.pinned = false;
      return belief;
    case "retract": {
      belief.retractedAt = at;
      belief.active = null;
      return belief;
    }
    case "observe": {
      const entry: BeliefEntry = { seq, type: "observe", value: event.value, kind: "observation", source: event.source ?? "tool", at };
      belief.entries.push(entry);
      belief.observed = entry;
      return belief;
    }
    case "resolve":
    case "assert": {
      const kind: BeliefKind = event.type === "resolve" ? "decision" : event.kind ?? "decision";
      const source = event.type === "resolve" ? "resolution" : (event as { source?: string }).source ?? "agent";
      const entry: BeliefEntry = { seq, type: "assert", value: event.value, kind, source, at };
      belief.entries.push(entry);
      if (belief.active && normalizeValue(belief.active.value) === normalizeValue(entry.value)) {
        // Re-asserting the same claim reinforces it; it is not a supersession.
        belief.hits++;
        belief.active = entry;
      } else {
        if (belief.active) belief.superseded.push(belief.active);
        belief.active = entry;
      }
      belief.retractedAt = null;
      return belief;
    }
  }
  return belief;
}

export function foldEvents(events: readonly BeliefEvent[]): BeliefState {
  const state = createBeliefState();
  for (const event of events) applyEvent(state, event);
  return state;
}

/** Beliefs with a current value (assertion or, when never asserted, the newest observation). */
export function activeBeliefs(state: BeliefState): Belief[] {
  return [...state.beliefs.values()].filter((b) => !!effectiveValue(b));
}

export function effectiveValue(belief: Belief): string | null {
  return belief.active?.value ?? belief.observed?.value ?? null;
}

/** A decision and newer evidence disagree and nobody has resolved it yet. */
export function isDisputed(belief: Belief): boolean {
  if (!belief.active || !belief.observed) return false;
  if (belief.observed.seq <= belief.active.seq) return false;
  return normalizeValue(belief.observed.value) !== normalizeValue(belief.active.value);
}

/** Every distinct value this belief used to hold and no longer holds. */
export function staleValues(belief: Belief): string[] {
  const current = normalizeValue(effectiveValue(belief) ?? "");
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of belief.superseded) {
    const norm = normalizeValue(entry.value);
    if (!norm || norm === current || seen.has(norm)) continue;
    seen.add(norm);
    out.push(entry.value);
  }
  return out;
}

export type BeliefStats = {
  beliefs: number;
  active: number;
  disputed: number;
  superseded: number;
  entries: number;
  pinned: number;
};

export function beliefStats(state: BeliefState): BeliefStats {
  const all = [...state.beliefs.values()];
  return {
    beliefs: all.length,
    active: all.filter((b) => !!effectiveValue(b)).length,
    disputed: all.filter(isDisputed).length,
    superseded: all.reduce((n, b) => n + b.superseded.length, 0),
    entries: state.seq,
    pinned: all.filter((b) => b.pinned).length,
  };
}
