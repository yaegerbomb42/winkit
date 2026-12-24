import { apiPath } from "./apiBase";
/**
 * Metacognitive Focus Watchdog — real-time self-regulation for interactive
 * agent runs. The 24/7 daemon already has a cycle-level Focus Supervisor
 * (public/winkit.mjs, CONTINUE/PIVOT/STOP_ASK per cycle); this is the
 * tool-call-stream layer underneath it: a pure detector over typed tool
 * events that catches rabbit holes while they are happening.
 *
 * Monitoring is separated from control: detectors only observe and score
 * drift; a clean-context interrupt (compact <=10-line digest, no sunk-cost
 * chat clutter) issues CONTINUE / PIVOT / ESCALATE_TO_USER. Verdict logic
 * is deterministic by default; an optional fast-model verdict seam may
 * refine it, with deterministic fallback on any failure. Aborted dead ends
 * land in a structured session graveyard, and re-entering a graveyarded
 * approach is itself a drift signal.
 *
 * Isomorphic and dependency-light so the detector core is unit-testable
 * without a VM, a provider, or React.
 */

import { cleanMemoryText, memoryFingerprint, memoryKeywords } from "./memory";
import type { FocusVerdictKind } from "./gradient";

export type { FocusVerdictKind };
/** Interactive-run verdict vocabulary (daemon: STOP_ASK; here: ESCALATE_TO_USER). */
export type WatchdogVerdictKind = "CONTINUE" | "PIVOT" | "ESCALATE_TO_USER";

/* ───────────── tool-call event stream ───────────── */

export type ToolCallKind = "edit" | "read" | "test" | "bash" | "search" | "other";

export type ToolCallEvent = {
  tool: string;
  /** Serialized args or a human gist (command, file path, query). */
  argsText: string;
  outcome?: "ok" | "error" | "pending";
  /** Semantic verification succeeded (postcondition/acceptance), not just exit 0. */
  verified?: boolean;
  /** Tokens spent around this call, when known. */
  tokens?: number;
  /** Files changed by this call, when known (checkpoint deltas). */
  filesChanged?: number;
  at?: number;
};

const EDIT_TOOLS = /^(edit|write|multiedit|notebookedit|apply_patch|create_file|str_replace)/i;
const READ_TOOLS = /^(read|view|cat|open_file)/i;
const SEARCH_TOOLS = /^(grep|glob|search|find|ls|list)/i;
const TEST_COMMAND = /\b(npm (run )?test|npx (vitest|jest|playwright)|yarn test|pnpm test|pytest|go test|cargo test|make test|tsc --noEmit|npm run (lint|build|typecheck))\b/i;

/** Coarse tool classification for drift detection. */
export function classifyToolCall(tool: string, argsText = ""): ToolCallKind {
  const name = String(tool ?? "");
  if (EDIT_TOOLS.test(name)) return "edit";
  if (READ_TOOLS.test(name)) return "read";
  if (SEARCH_TOOLS.test(name)) return "search";
  if (/bash|shell|exec|terminal/i.test(name)) return TEST_COMMAND.test(argsText) ? "test" : "bash";
  if (TEST_COMMAND.test(argsText) && /test/i.test(name)) return "test";
  return "other";
}

const stableArgs = (argsText: string) => String(argsText ?? "").replace(/\s+/g, " ").trim().toLowerCase().slice(0, 600);

/** Exact-call fingerprint: same tool + same normalized args. */
export function toolCallFingerprint(event: Pick<ToolCallEvent, "tool" | "argsText">): string {
  return memoryFingerprint(event.tool.toLowerCase() + "|" + stableArgs(event.argsText));
}

/** Near-duplicate similarity between two calls' args (keyword Jaccard, 0..1). */
export function toolArgsSimilarity(a: string, b: string): number {
  const ka = new Set(memoryKeywords(stableArgs(a)));
  const kb = new Set(memoryKeywords(stableArgs(b)));
  if (!ka.size || !kb.size) return stableArgs(a) === stableArgs(b) && stableArgs(a) ? 1 : 0;
  let shared = 0;
  for (const k of ka) if (kb.has(k)) shared++;
  return shared / new Set([...ka, ...kb]).size;
}

/**
 * Approach fingerprint: the shape of recent work (tool-kind sequence +
 * dominant targets), used to recognize a return to a graveyarded approach
 * even when exact args differ.
 */
export function approachFingerprint(events: readonly ToolCallEvent[]): string {
  const recent = events.slice(-12);
  const kinds = recent.map((e) => classifyToolCall(e.tool, e.argsText)).join(">");
  const targets = [...new Set(recent.flatMap((e) => memoryKeywords(e.argsText).slice(0, 2)))].sort().slice(0, 8).join(" ");
  return memoryFingerprint(kinds + "|" + targets);
}

export function approachSummary(events: readonly ToolCallEvent[]): string {
  const recent = events.slice(-8);
  const kinds = recent.map((e) => classifyToolCall(e.tool, e.argsText)).join(" → ");
  const target = cleanMemoryText(recent.at(-1)?.argsText ?? "").slice(0, 120);
  return cleanMemoryText(`${kinds}${target ? ` · latest: ${target}` : ""}`).slice(0, 240) || "unknown approach";
}

/* ───────────── graveyard ───────────── */

/**
 * One dead-end record, unified across both Compass implementations.
 * Core entries (FocusWatchdog/TasteClient) carry id + approachFingerprint
 * + whyKilled + verdict. Legacy session entries (daemon focus verdicts via
 * /api/taste/watchdog) carry reason + alternative instead; adapters fill
 * both vocabularies so readers never branch on provenance.
 */
export type GraveyardEntry = {
  id?: string;
  approachFingerprint?: string;
  approach: string;
  whyKilled?: string;
  /** Legacy alias of whyKilled (session graveyard rows). */
  reason?: string;
  /** Legacy suggested alternative (session graveyard rows). */
  alternative?: string;
  verdict?: WatchdogVerdictKind;
  sessionId?: string | null;
  workspaceId?: string;
  at: string;
};

export function graveyardEntryFor(
  events: readonly ToolCallEvent[],
  verdict: WatchdogVerdictKind,
  whyKilled: string,
  opts: { sessionId?: string | null; workspaceId?: string; now?: number } = {},
): GraveyardEntry {
  return {
    id: "grave_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36),
    approachFingerprint: approachFingerprint(events),
    approach: approachSummary(events),
    whyKilled: cleanMemoryText(whyKilled).slice(0, 300),
    reason: cleanMemoryText(whyKilled).slice(0, 300),
    verdict,
    sessionId: opts.sessionId ?? null,
    workspaceId: opts.workspaceId,
    at: new Date(opts.now ?? Date.now()).toISOString(),
  };
}

/** True when the current approach shape matches a graveyarded dead end. */
export function matchesGraveyard(events: readonly ToolCallEvent[], graveyard: readonly GraveyardEntry[]): GraveyardEntry | null {
  if (events.length < 4 || !graveyard.length) return null;
  const fp = approachFingerprint(events);
  return graveyard.find((g) => g.approachFingerprint === fp) ?? null;
}

/* ───────────── drift detection (pure) ───────────── */

export type DriftKind =
  | "identical-repeat"
  | "near-identical-repeat"
  | "edit-test-fail-loop"
  | "token-burn-no-progress"
  | "busywork-drift"
  | "graveyard-repeat";

export type DriftSignal = {
  kind: DriftKind;
  /** 1 = watch, 2 = pivot-worthy, 3 = escalate-worthy. */
  severity: 1 | 2 | 3;
  message: string;
  evidence: string;
};

export type WatchdogConfig = {
  enabled: boolean;
  /** Identical calls in a row before it counts as a loop. */
  repeatThreshold: number;
  /** Near-identical calls inside the window before it counts as a loop. */
  nearRepeatThreshold: number;
  nearRepeatSimilarity: number;
  /** Edit→test-fail cycles before it counts as a loop. */
  editTestFailThreshold: number;
  /** Window tokens with zero file/test progress before it counts as burn. */
  tokenBurnThreshold: number;
  /** Window size for busywork/novelty judgement. */
  busyworkWindow: number;
  /** Minimum fraction of novel calls in the window. */
  noveltyFloor: number;
  /** Clean-context interrupt cadence, in tool calls. */
  interruptEvery: number;
};

export const WATCHDOG_DEFAULTS: WatchdogConfig = {
  enabled: true,
  repeatThreshold: 3,
  nearRepeatThreshold: 4,
  nearRepeatSimilarity: 0.8,
  editTestFailThreshold: 3,
  tokenBurnThreshold: 60_000,
  busyworkWindow: 20,
  noveltyFloor: 0.35,
  interruptEvery: 25,
};

export function normalizeWatchdogConfig(input: Partial<WatchdogConfig> = {}): WatchdogConfig {
  const num = (v: unknown, fallback: number, min: number, max: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  const c = input && typeof input === "object" ? input : {};
  return {
    enabled: c.enabled !== false,
    repeatThreshold: Math.round(num(c.repeatThreshold, WATCHDOG_DEFAULTS.repeatThreshold, 2, 20)),
    nearRepeatThreshold: Math.round(num(c.nearRepeatThreshold, WATCHDOG_DEFAULTS.nearRepeatThreshold, 2, 30)),
    nearRepeatSimilarity: num(c.nearRepeatSimilarity, WATCHDOG_DEFAULTS.nearRepeatSimilarity, 0.5, 1),
    editTestFailThreshold: Math.round(num(c.editTestFailThreshold, WATCHDOG_DEFAULTS.editTestFailThreshold, 2, 20)),
    tokenBurnThreshold: Math.round(num(c.tokenBurnThreshold, WATCHDOG_DEFAULTS.tokenBurnThreshold, 1_000, 5_000_000)),
    busyworkWindow: Math.round(num(c.busyworkWindow, WATCHDOG_DEFAULTS.busyworkWindow, 6, 200)),
    noveltyFloor: num(c.noveltyFloor, WATCHDOG_DEFAULTS.noveltyFloor, 0, 1),
    interruptEvery: Math.round(num(c.interruptEvery, WATCHDOG_DEFAULTS.interruptEvery, 5, 500)),
  };
}

const isProgress = (e: ToolCallEvent) =>
  e.verified === true || (e.filesChanged ?? 0) > 0 || (classifyToolCall(e.tool, e.argsText) === "test" && e.outcome === "ok");
const isVerifiedOp = (e: ToolCallEvent) => e.verified === true || isProgress(e);

/**
 * Pure drift detection over a tool-call window. Each detector is concrete
 * and falsifiable — no vibes: identical streaks, near-identical clusters,
 * edit→test-fail cycles, token burn without file/test progress, busywork
 * (many calls, low novelty, no edits or tests), graveyard repeats.
 */
export function detectDrift(
  events: readonly ToolCallEvent[],
  config: Partial<WatchdogConfig> = {},
  graveyard: readonly GraveyardEntry[] = [],
): DriftSignal[] {
  const cfg = normalizeWatchdogConfig(config);
  const signals: DriftSignal[] = [];
  if (!events.length) return signals;
  const last = events.at(-1) as ToolCallEvent;

  // Identical repeat streak (tail).
  const lastFp = toolCallFingerprint(last);
  let streak = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    if (toolCallFingerprint(events[i]) !== lastFp) break;
    streak++;
  }
  const streakVerified = events.slice(-streak).every(isVerifiedOp);
  if (streak >= cfg.repeatThreshold && !streakVerified) {
    signals.push({
      kind: "identical-repeat",
      severity: streak >= cfg.repeatThreshold * 2 ? 3 : 2,
      message: `Same ${last.tool} call repeated ${streak}× with identical input`,
      evidence: cleanMemoryText(last.argsText).slice(0, 160),
    });
  } else {
    // Near-identical cluster since the last progress event (same tool,
    // similar args). Progress resets the cluster: edit -> npm test -> edit
    // -> npm test is healthy TDD, not a loop, even though the test command
    // is identical every time.
    let sinceProgress = events.length;
    for (let i = events.length - 1; i >= 0; i--) {
      if (isProgress(events[i]) && i !== events.length - 1) { sinceProgress = i + 1; break; }
      if (i === 0) sinceProgress = 0;
    }
    const window = events.slice(Math.max(sinceProgress, events.length - 16)).filter((e) => e.tool === last.tool);
    const near = window.filter((e) => toolArgsSimilarity(e.argsText, last.argsText) >= cfg.nearRepeatSimilarity);
    if (near.length >= cfg.nearRepeatThreshold && !near.every(isVerifiedOp)) {
      signals.push({
        kind: "near-identical-repeat",
        severity: near.length >= cfg.nearRepeatThreshold * 2 ? 3 : 2,
        message: `${near.length} near-identical ${last.tool} calls in the last ${Math.min(16, events.length)} calls`,
        evidence: cleanMemoryText(last.argsText).slice(0, 160),
      });
    }
  }

  // Edit → test-fail cycles.
  let cycles = 0;
  let sawEdit = false;
  for (const e of events.slice(-40)) {
    const kind = classifyToolCall(e.tool, e.argsText);
    if (kind === "edit") sawEdit = true;
    else if (kind === "test" && e.outcome === "error" && sawEdit) {
      cycles++;
      sawEdit = false;
    } else if (kind === "test" && e.outcome === "ok") {
      cycles = 0;
      sawEdit = false;
    }
  }
  if (cycles >= cfg.editTestFailThreshold) {
    signals.push({
      kind: "edit-test-fail-loop",
      severity: cycles >= cfg.editTestFailThreshold * 2 ? 3 : 2,
      message: `${cycles} edit → test-fail cycles without a passing run`,
      evidence: "tests keep failing after edits; the current hypothesis is likely wrong",
    });
  }

  // Token burn without progress (since last progress event).
  let burnTokens = 0;
  let burnCalls = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    if (isProgress(events[i])) break;
    burnTokens += events[i].tokens ?? 0;
    burnCalls++;
  }
  if (burnTokens >= cfg.tokenBurnThreshold) {
    signals.push({
      kind: "token-burn-no-progress",
      severity: burnTokens >= cfg.tokenBurnThreshold * 2 ? 3 : 2,
      message: `${Math.round(burnTokens / 1000)}k tokens across ${burnCalls} calls with no file change or passing test`,
      evidence: "budget is burning without measurable progress",
    });
  }

  // Busywork drift: full window, low novelty, no edits/tests at all.
  const window = events.slice(-cfg.busyworkWindow);
  if (window.length >= cfg.busyworkWindow) {
    const kinds = window.map((e) => classifyToolCall(e.tool, e.argsText));
    const novel = new Set(window.map(toolCallFingerprint)).size / window.length;
    if (!kinds.includes("edit") && !kinds.includes("test") && novel < cfg.noveltyFloor) {
      signals.push({
        kind: "busywork-drift",
        severity: 2,
        message: `${window.length} calls with no edits or tests and only ${Math.round(novel * 100)}% novel calls`,
        evidence: "activity without leverage — reading/searching in circles",
      });
    }
  }

  const grave = matchesGraveyard(events, graveyard);
  if (grave) {
    signals.push({
      kind: "graveyard-repeat",
      severity: 3,
      message: "Current approach matches a graveyarded dead end",
      evidence: `${grave.approach} — killed: ${grave.whyKilled ?? grave.reason ?? "drift"}`,
    });
  }

  return signals.sort((a, b) => b.severity - a.severity);
}

/* ───────────── clean-context digest & verdict ───────────── */

export type FocusDigestInput = {
  goal: string;
  events: readonly ToolCallEvent[];
  tokensSpent?: number;
  tokenBudget?: number;
  elapsedMs?: number;
  signals?: DriftSignal[];
  graveyardCount?: number;
};

const fmtK = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));

/**
 * Compact clean-context digest: goal, budget, recent outcomes — stripped
 * of sunk-cost chat clutter. Hard-capped at 10 lines.
 */
export function buildFocusDigest(input: FocusDigestInput): string {
  const events = input.events;
  const kinds = new Map<ToolCallKind, number>();
  let errors = 0;
  let filesChanged = 0;
  for (const e of events) {
    const kind = classifyToolCall(e.tool, e.argsText);
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    if (e.outcome === "error") errors++;
    filesChanged += e.filesChanged ?? 0;
  }
  const kindLine = [...kinds.entries()].map(([k, n]) => `${k} ${n}`).join(" · ") || "no calls yet";
  const tokens = input.tokensSpent ?? events.reduce((n, e) => n + (e.tokens ?? 0), 0);
  const budgetLine = input.tokenBudget
    ? `${fmtK(tokens)} / ${fmtK(input.tokenBudget)} tokens (${Math.min(999, Math.round((tokens / input.tokenBudget) * 100))}%)`
    : `${fmtK(tokens)} tokens`;
  const recent = events
    .slice(-4)
    .map((e) => `${e.tool}${e.outcome === "error" ? " ✗" : e.outcome === "ok" ? " ✓" : ""}: ${cleanMemoryText(e.argsText).slice(0, 60)}`)
    .join(" | ");
  const lines = [
    `Goal: ${cleanMemoryText(input.goal).slice(0, 200) || "(unspecified)"}`,
    `Budget: ${budgetLine}${input.elapsedMs ? ` · ${Math.round(input.elapsedMs / 1000)}s elapsed` : ""}`,
    `Calls: ${events.length} (${kindLine}) · errors ${errors} · files changed ${filesChanged}`,
    `Recent: ${recent || "—"}`,
  ];
  for (const signal of (input.signals ?? []).slice(0, 3)) lines.push(`Drift [${signal.kind} sev${signal.severity}]: ${signal.message}`);
  if (input.graveyardCount) lines.push(`Graveyard: ${input.graveyardCount} dead end(s) on record — do not repeat them`);
  lines.push("Judge only whether this line of work still deserves the budget; ignore sunk cost.");
  return lines.slice(0, 10).join("\n");
}

const ALTERNATIVES: Record<DriftKind, string> = {
  "identical-repeat": "Stop repeating the call; inspect why its result is not changing (read the actual output/state) or try a different tool/path.",
  "near-identical-repeat": "The variations are not converging; step back, state the hypothesis explicitly, and test it once decisively.",
  "edit-test-fail-loop": "The fix hypothesis is likely wrong; read the failing test and the code it covers before editing again, or revert to the last green checkpoint.",
  "token-burn-no-progress": "Switch to the smallest verifiable step: one file, one test, one measurable outcome before spending more.",
  "busywork-drift": "Stop gathering and commit to an edit or a test run; if information is missing, name exactly what and get only that.",
  "graveyard-repeat": "This approach already failed and was graveyarded; pick a structurally different approach.",
};

export type WatchdogVerdict = {
  kind: WatchdogVerdictKind;
  reason: string;
  alternative?: string;
  digest: string;
  signals: DriftSignal[];
  at: string;
};

/**
 * Deterministic verdict from drift signals. Severity 3 (or drift persisting
 * after a PIVOT on the same approach) escalates to the user; severity 2
 * pivots with a concrete alternative; otherwise continue.
 */
export function decideWatchdogVerdict(input: {
  digest: string;
  signals: DriftSignal[];
  pivotsIssued?: number;
  now?: number;
}): WatchdogVerdict {
  const signals = input.signals;
  const top = signals[0];
  const at = new Date(input.now ?? Date.now()).toISOString();
  if (!top) return { kind: "CONTINUE", reason: "No drift signals; work is progressing.", digest: input.digest, signals, at };
  if (top.severity >= 3 || (input.pivotsIssued ?? 0) >= 2) {
    return {
      kind: "ESCALATE_TO_USER",
      reason: top.message,
      alternative: ALTERNATIVES[top.kind],
      digest: input.digest,
      signals,
      at,
    };
  }
  if (top.severity >= 2) {
    return { kind: "PIVOT", reason: top.message, alternative: ALTERNATIVES[top.kind], digest: input.digest, signals, at };
  }
  return { kind: "CONTINUE", reason: top.message, digest: input.digest, signals, at };
}

/** Validates a model-supplied verdict; anything malformed returns null (deterministic fallback). */
export function normalizeWatchdogVerdict(input: unknown): { kind: WatchdogVerdictKind; reason: string; alternative?: string } | null {
  if (!input || typeof input !== "object") return null;
  const rec = input as Record<string, unknown>;
  const raw = String(rec.verdict ?? rec.kind ?? "").toUpperCase().replace(/[\s-]/g, "_");
  const kind: WatchdogVerdictKind | null =
    raw === "CONTINUE" ? "CONTINUE" : raw === "PIVOT" ? "PIVOT" : raw === "ESCALATE_TO_USER" || raw === "STOP_ASK" || raw === "ESCALATE" ? "ESCALATE_TO_USER" : null;
  if (!kind) return null;
  const reason = cleanMemoryText(String(rec.reason ?? "")).slice(0, 300);
  if (kind !== "CONTINUE" && !reason) return null;
  const alternative = cleanMemoryText(String(rec.alternative ?? "")).slice(0, 300);
  return { kind, reason: reason || "model verdict", ...(alternative ? { alternative } : {}) };
}

export type WatchdogAlert = {
  id: string;
  verdict: WatchdogVerdictKind;
  reason: string;
  alternative?: string;
  signals: DriftSignal[];
  digest: string;
  sessionId?: string | null;
  workspaceId?: string;
  at: string;
};

/* ───────────── the watchdog ───────────── */

export type WatchdogObservation = {
  signals: DriftSignal[];
  /** Present on cadence interrupts and drift triggers. */
  interrupt: WatchdogVerdict | null;
  /** Present when a PIVOT/ESCALATE killed the current approach. */
  graveyard: GraveyardEntry | null;
};

/**
 * Stateful monitor for one run. Feed every tool call via observe(); it
 * returns drift signals each time and a clean-context interrupt verdict on
 * cadence (every N calls) or immediately on pivot-worthy drift. Cooldown
 * prevents interrupt spam: after an interrupt, the next one needs fresh
 * drift or the next cadence boundary.
 */
export class FocusWatchdog {
  readonly config: WatchdogConfig;
  private events: ToolCallEvent[] = [];
  private goal: string;
  private graveyard: GraveyardEntry[];
  private pivotsIssued = 0;
  /** Monotonic observation count, independent of the 400-event window. */
  private observations = 0;
  private progressTotal = 0;
  private lastInterruptAtCall = 0;
  private lastNonContinueAtCall = -Infinity;
  private progressAtLastNonContinue = 0;
  /** Fingerprints graveyarded during this run; they must not re-trigger
   * graveyard-repeat against the same ongoing approach (alert spam). They
   * take effect next run, when loaded as prior graveyard. */
  private sessionGraveyardFps = new Set<string>();
  private lastVerdict: WatchdogVerdict | null = null;
  private sessionId: string | null;
  private workspaceId?: string;
  private tokenBudget?: number;
  private startedAt: number;

  constructor(opts: {
    goal?: string;
    config?: Partial<WatchdogConfig>;
    graveyard?: GraveyardEntry[];
    sessionId?: string | null;
    workspaceId?: string;
    tokenBudget?: number;
    now?: number;
  } = {}) {
    this.config = normalizeWatchdogConfig(opts.config);
    this.goal = opts.goal ?? "";
    this.graveyard = [...(opts.graveyard ?? [])];
    this.sessionId = opts.sessionId ?? null;
    this.workspaceId = opts.workspaceId;
    this.tokenBudget = opts.tokenBudget;
    this.startedAt = opts.now ?? Date.now();
  }

  setGoal(goal: string) {
    this.goal = goal;
  }

  /** Checkpoint deltas arrive separately from tool calls; credit them to the latest call. */
  noteFilesChanged(filesChanged: number) {
    const last = this.events.at(-1);
    if (last && filesChanged > 0) last.filesChanged = (last.filesChanged ?? 0) + filesChanged;
  }

  addGraveyard(entry: GraveyardEntry) {
    this.graveyard.push(entry);
  }

  get callCount() {
    return this.observations;
  }

  get verdict() {
    return this.lastVerdict;
  }

  get pivotCount() {
    return this.pivotsIssued;
  }

  observe(event: ToolCallEvent, now = Date.now()): WatchdogObservation {
    this.observations++;
    if (isProgress(event)) this.progressTotal++;
    this.events.push({ ...event, at: event.at ?? now });
    if (this.events.length > 400) this.events = this.events.slice(-400);
    if (!this.config.enabled) return { signals: [], interrupt: null, graveyard: null };

    const priorGraveyard = this.graveyard.filter((g) => !g.approachFingerprint || !this.sessionGraveyardFps.has(g.approachFingerprint));
    const signals = detectDrift(this.events, this.config, priorGraveyard);
    const callsSinceInterrupt = this.observations - this.lastInterruptAtCall;
    // After a PIVOT/ESCALATE, the same drift must not re-fire every few
    // calls: require a full cadence window or fresh progress first.
    const progressNow = this.progressTotal;
    const cooledDown =
      this.observations - this.lastNonContinueAtCall >= this.config.interruptEvery ||
      progressNow > this.progressAtLastNonContinue;
    const driftTrigger = signals.some((s) => s.severity >= 2) && callsSinceInterrupt >= 3 && cooledDown;
    const cadenceTrigger = callsSinceInterrupt >= this.config.interruptEvery;
    if (!driftTrigger && !cadenceTrigger) return { signals, interrupt: null, graveyard: null };

    this.lastInterruptAtCall = this.observations;
    const digest = buildFocusDigest({
      goal: this.goal,
      events: this.events,
      tokenBudget: this.tokenBudget,
      elapsedMs: now - this.startedAt,
      signals,
      graveyardCount: this.graveyard.length,
    });
    const verdict = decideWatchdogVerdict({ digest, signals, pivotsIssued: this.pivotsIssued, now });
    this.lastVerdict = verdict;
    let graveyard: GraveyardEntry | null = null;
    if (verdict.kind !== "CONTINUE") {
      this.lastNonContinueAtCall = this.observations;
      this.progressAtLastNonContinue = this.progressTotal;
      if (verdict.kind === "PIVOT") this.pivotsIssued++;
      graveyard = graveyardEntryFor(this.events, verdict.kind, verdict.reason, {
        sessionId: this.sessionId,
        workspaceId: this.workspaceId,
        now,
      });
      this.graveyard.push(graveyard);
      if (graveyard.approachFingerprint) this.sessionGraveyardFps.add(graveyard.approachFingerprint);
    }
    return { signals, interrupt: verdict, graveyard };
  }

  /** Manual clean-context interrupt (UI/API trigger), regardless of cadence. */
  interruptNow(now = Date.now()): WatchdogObservation {
    const signals = detectDrift(this.events, this.config, this.graveyard);
    const digest = buildFocusDigest({
      goal: this.goal,
      events: this.events,
      tokenBudget: this.tokenBudget,
      elapsedMs: now - this.startedAt,
      signals,
      graveyardCount: this.graveyard.length,
    });
    const verdict = decideWatchdogVerdict({ digest, signals, pivotsIssued: this.pivotsIssued, now });
    this.lastVerdict = verdict;
    this.lastInterruptAtCall = this.observations;
    return { signals, interrupt: verdict, graveyard: null };
  }

  alertFor(verdict: WatchdogVerdict): WatchdogAlert {
    return {
      id: "alert_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36),
      verdict: verdict.kind,
      reason: verdict.reason,
      ...(verdict.alternative ? { alternative: verdict.alternative } : {}),
      signals: verdict.signals,
      digest: verdict.digest,
      sessionId: this.sessionId,
      workspaceId: this.workspaceId,
      at: verdict.at,
    };
  }
}

/* ───────────── legacy adapters (pre-Compass thin watchdog) ─────────────
 * Origin main shipped a stateless supervisor over ToolObservation[] with
 * its own thresholds (repeat 3, fail-loop 3, burn 12k, busywork 8
 * inspections, cadence 12) plus a session-scoped graveyard. Other lanes
 * import these symbols; they are preserved with their exact semantics,
 * implemented over the core primitives above (classifyToolCall,
 * toolCallFingerprint, toolArgsSimilarity). The stateful FocusWatchdog
 * class is the live monitor; supervise() remains the pure one-shot check
 * used by /api/taste/watchdog. */

export type ToolObservation = {
  tool: string;
  input: string;
  outcome?: string;
  failed?: boolean;
  progress?: boolean;
  tokens?: number;
  kind?: "edit" | "test" | "inspect" | "other";
};
export type FocusConfig = {
  repeatThreshold?: number;
  failureThreshold?: number;
  burnThreshold?: number;
  busyworkThreshold?: number;
  cadence?: number;
};
export type FocusAlert = { code: "repeat" | "fail_loop" | "token_burn" | "busywork"; message: string };
export type FocusVerdict = {
  verdict: WatchdogVerdictKind;
  alerts: FocusAlert[];
  alternative?: string;
  graveyardNote?: string;
  interrupt: boolean;
};

const legacyThreshold = (n: number | undefined, fallback: number) =>
  Number.isFinite(n) && (n as number) > 0 ? Math.max(1, Math.floor(n as number)) : fallback;

/** Converts a legacy observation to a core tool-call event. */
export function toolObservationToEvent(call: ToolObservation): ToolCallEvent {
  return {
    tool: call.tool,
    argsText: call.input,
    outcome: call.failed ? "error" : call.outcome !== undefined || call.progress ? "ok" : undefined,
    tokens: call.tokens,
    filesChanged: call.progress && call.kind === "edit" ? 1 : undefined,
  };
}

const observationKind = (call: ToolObservation): ToolCallKind =>
  call.kind === "inspect" ? "read" : call.kind === "edit" || call.kind === "test" ? call.kind : classifyToolCall(call.tool, call.input);

/**
 * Legacy one-shot supervisor. Semantics preserved from the thin layer:
 * progress resets every detector, two or more alerts escalate, one alert
 * pivots, and the cadence interrupt fires every N calls regardless.
 */
export function supervise(calls: ToolObservation[], config: FocusConfig = {}): FocusVerdict {
  const alerts: FocusAlert[] = [];
  const last = calls[calls.length - 1];
  if (last) {
    let repeats = 0;
    for (let i = calls.length - 1; i >= 0; i--) {
      const sameTool = calls[i].tool.toLowerCase() === last.tool.toLowerCase();
      const similar =
        toolCallFingerprint(toolObservationToEvent(calls[i])) === toolCallFingerprint(toolObservationToEvent(last)) ||
        (Math.min(...[calls[i].input, last.input].map((t) => new Set(t.match(/[\w./-]+/g) ?? []).size)) >= 4 &&
          toolArgsSimilarity(calls[i].input, last.input) >= 0.9);
      if (!sameTool || !similar) break;
      repeats++;
    }
    if (repeats >= legacyThreshold(config.repeatThreshold, 3)) {
      alerts.push({ code: "repeat", message: `${repeats} consecutive similar calls` });
    }
  }
  const sinceProgress = [...calls].reverse();
  const progressIndex = sinceProgress.findIndex((c) => c.progress);
  const recent = progressIndex < 0 ? sinceProgress : sinceProgress.slice(0, progressIndex);
  const failures = recent.filter((c) => c.failed && observationKind(c) === "test").length;
  if (failures >= legacyThreshold(config.failureThreshold, 3) && recent.some((c) => observationKind(c) === "edit")) {
    alerts.push({ code: "fail_loop", message: `${failures} failed tests without verified progress` });
  }
  const tokens = recent.reduce((n, c) => n + (Number.isFinite(c.tokens) ? Math.max(0, c.tokens ?? 0) : 0), 0);
  if (tokens >= legacyThreshold(config.burnThreshold, 12000)) {
    alerts.push({ code: "token_burn", message: `${tokens} tokens without verified progress` });
  }
  const inspections = recent.findIndex((c) => observationKind(c) !== "read" && observationKind(c) !== "search");
  const inspectionCount = inspections < 0 ? recent.length : inspections;
  if (inspectionCount >= legacyThreshold(config.busyworkThreshold, 8)) {
    alerts.push({ code: "busywork", message: `${inspectionCount} inspections without progress` });
  }
  const verdict = alerts.length >= 2 ? "ESCALATE_TO_USER" : alerts.length ? "PIVOT" : "CONTINUE";
  const cadence = legacyThreshold(config.cadence, 12);
  return {
    verdict,
    alerts,
    interrupt: alerts.length > 0 || (calls.length > 0 && calls.length % cadence === 0),
    ...(verdict === "PIVOT"
      ? {
          alternative: "Reassess the last verified result and try a materially different approach.",
          graveyardNote: "Avoid repeating the failed approach without new evidence.",
        }
      : {}),
  };
}

/**
 * Legacy clean-context digest: exactly 10 bounded single-line fields and
 * never raw call input (privacy: inputs may carry secrets). The core
 * buildFocusDigest is the richer variant for the stateful watchdog.
 */
export function cleanContextDigest(input: {
  goal: string;
  elapsedMs?: number;
  tokens?: number;
  calls: ToolObservation[];
  facts?: string[];
  paths?: string[];
  graveyard?: GraveyardEntry[];
}): string {
  const line = (s: unknown, max = 180) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max) || "none";
  const calls = input.calls.slice(-3);
  return [
    `Goal: ${line(input.goal)}`,
    `Time: ${Math.max(0, Math.round((input.elapsedMs ?? 0) / 1000))}s`,
    `Tokens: ${Math.max(0, Math.round(input.tokens ?? 0))}`,
    `Tool calls: ${input.calls.length}`,
    ...[0, 1, 2].map(
      (i) => `Outcome ${i + 1}: ${calls[i] ? line(`${calls[i].tool}: ${calls[i].outcome ?? (calls[i].failed ? "failed" : "unknown")}`) : "none"}`,
    ),
    `Verified facts: ${line((input.facts ?? []).join("; "))}`,
    `Active paths: ${line((input.paths ?? []).join(", "))}`,
    `Avoid: ${line((input.graveyard ?? []).map((g) => g.approach).join("; "))}`,
  ].join("\n");
}

const normalizedApproach = (s: string) => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();

/** Serialization deliberately leaves persistence and ownership to the caller's session store. */
export function addGraveyardEntry(entries: GraveyardEntry[], entry: GraveyardEntry): GraveyardEntry[] {
  if (!entry.approach.trim() || entries.some((e) => normalizedApproach(e.approach) === normalizedApproach(entry.approach))) {
    return entries.slice();
  }
  const whyKilled = (entry.whyKilled ?? entry.reason ?? "").trim();
  return [
    ...entries,
    {
      ...entry,
      approach: entry.approach.trim(),
      whyKilled,
      reason: (entry.reason ?? whyKilled).trim(),
      alternative: (entry.alternative ?? "").trim(),
      at: entry.at,
    },
  ];
}

const graveyardKey = (sessionId: string) => `winkit:compass:graveyard:${sessionId}`;

/** Offline mirror: session IDs come from the session store, never from a query-string owner. */
export function localGraveyard(sessionId: string): GraveyardEntry[] {
  if (typeof localStorage === "undefined" || !sessionId) return [];
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(graveyardKey(sessionId)) || "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (e): e is GraveyardEntry =>
          !!e && typeof e.approach === "string" && typeof e.at === "string" &&
          (typeof e.reason === "string" || typeof e.whyKilled === "string"),
      )
      .map((e) => ({ ...e, reason: e.reason ?? e.whyKilled ?? "", whyKilled: e.whyKilled ?? e.reason ?? "", alternative: e.alternative ?? "" }))
      .slice(-100);
  } catch {
    return [];
  }
}

/**
 * Records a session dead end: local mirror first, then the session-scoped
 * /api/taste/watchdog store (daemon focus verdicts). Workspace-scoped
 * watchdog entries persist via TasteClient.recordGraveyard instead.
 */
export async function recordDeadEnd(sessionId: string, entry: GraveyardEntry): Promise<void> {
  if (!sessionId || !entry.approach.trim()) return;
  const next = addGraveyardEntry(localGraveyard(sessionId), entry).slice(-100);
  try {
    localStorage.setItem(graveyardKey(sessionId), JSON.stringify(next));
  } catch {
    /* storage unavailable */
  }
  try {
    await fetch(apiPath("/api/taste/watchdog"), {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sessionId,
        action: "bury",
        approach: entry.approach,
        reason: entry.reason ?? entry.whyKilled ?? "drift",
        alternative: entry.alternative ?? "Try a different approach",
      }),
    });
  } catch {
    /* local mirror remains available */
  }
}

export async function loadGraveyard(sessionId: string): Promise<GraveyardEntry[]> {
  const local = localGraveyard(sessionId);
  if (!sessionId) return local;
  try {
    const response = await fetch(apiPath(`/api/taste/watchdog?${new URLSearchParams({ sessionId })}`), { credentials: "same-origin" });
    if (!response.ok) return local;
    const data: unknown = (await response.json()).graveyard;
    if (!Array.isArray(data)) return local;
    return data
      .reduce<GraveyardEntry[]>((all, e: unknown) => {
        if (!e || typeof e !== "object") return all;
        const item = e as Partial<GraveyardEntry>;
        return typeof item.approach === "string" && typeof item.at === "string"
          ? addGraveyardEntry(all, {
              approach: item.approach,
              reason: typeof item.reason === "string" ? item.reason : item.whyKilled ?? "",
              whyKilled: item.whyKilled ?? item.reason ?? "",
              alternative: typeof item.alternative === "string" ? item.alternative : "",
              at: item.at,
            })
          : all;
      }, local)
      .slice(-100);
  } catch {
    return local;
  }
}
