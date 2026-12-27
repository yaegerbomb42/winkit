"use client";
import { apiPath } from "./apiBase";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { classify, mcpServers } from "./catalog";
import { connectorRunHints } from "./connectorsClient";
import { autoInstallCapabilities, capabilityTrajectoryLines } from "./capabilitiesClient";
import { agentKeyImportConsent } from "./providerSettings";
import { daemonRunStatus, fetchCustomSkills, fetchLibraryState, followRun, getComputeRoute, ndjson, post, runRequest, startDetachedRun, type LibraryState } from "./daemon";
import { shouldResetAfterRun, vmResetRequest } from "./vmPersistence";
import { compileAgentConfig, type CompiledRuntimePlan, type ModelRotationConfig } from "./agentConfigCompiler";
import { getSettingsV2, recordHealth, updateRouting } from "./settingsV2";
import { resolveModelCapabilities, perceptionTier, resolveProviderRoute, routingIsConfigured, type ModelRef, type RoutingHealth, type SettingsV2, type TierRole } from "./providers/router";
import { compilePromptContext, effectiveContextControls, loadIdentityDocs, receiptForCompiled, summarizeTurns, turnsFromEntries, type CompiledContext, type ContextControls, type ContextReceipt } from "./contextEngine";
import { resolveToolLatencyMs } from "./toolDuration";
import { emptyTrajectory, projectEvents, withPrompts, reconcileTerminal, reduceTrajectory, SeqGate, trajectoryDelta, TrajectoryProjector } from "./trajectory";
import { extractMemoryCandidates, MemoryClient, memorySimilarity, isActiveMemory, retrieveMemories, type MemoryRecord } from "./memory";
import {
  distillTaste,
  literalLatentPrePass,
  recordTasteSignal as recordCompassSignal,
  renderTastePrePass,
  tasteClient,
  tasteTopic,
  topTasteRules,
  type LegacyTasteSignal,
  type TasteRule,
} from "./tasteLedger";
import { FocusWatchdog, loadGraveyard, recordDeadEnd, type GraveyardEntry, type WatchdogVerdict } from "./focusWatchdog";
import { applyBudget, budgetFromRouting, classifyTaskDetailed, escalationStep, getUsageTurns, materializePool, newEscalationState, poolCursorPatch, poolCursorsFromRouting, recordRoutingDecision, commitUsage, isFreeModel, recordUsageTurn, routeEstimate, snapshotTurnEconomics, bucketPosteriors, getRouteOutcomes, ingestRouteOutcomeEvent, learnedFromRouting, outcomeBucketKey, shadowDecision, contextBand, rotationFromRouting, routingDecisionLine, savingsForTurn, selectPoolModel, selectRoleModel, agentRoleForTask, spendSince, subAgentEnv, tierRank, tierRole, tierRoute, type AgentRole, type EscalationState, type RotationStyle, type RoutingDecision, type RoutingTier, type TaskKind } from "./modelRouter";
import type { McpServerCandidate, SkillCandidate } from "./skillRouter";
import type { SkillDef } from "./skills";
import { EventOutbox, WinkitPersistenceClient, type StoredEvent, type StoredSession } from "./storage";
import { autoTitle, SESSION_TITLE_DEFAULT } from "./sessionHistory";
import { getSettings, providerConfig } from "./settings";
import { showWebNotification, startTabPresence, watchNotifications } from "./continuity";
import { cachedGoalContext } from "./goals";
import { loopBreakerCard, loopBreakerFromDeniedText, parseLoopBreakerEvent, type LoopBreakerMeta } from "./loopBreaker";
import type { PlanItem } from "./planCard";
import { getLimits, pathForRun, planForTime } from "./runLimits";
import { parseSettlement, type Choice, type Settlement } from "./market";
import type { FileEdit } from "./changedFiles";

export type EntryKind = "user" | "assistant" | "thought" | "thinking" | "bash" | "file" | "computer" | "browser" | "tool" | "status" | "error" | "checkpoint" | "rollback";

/** Turn-level shadow checkpoint metadata emitted by the daemon (docs/notes/08). */
export type CheckpointMeta = {
  turnId: string;
  preSha: string | null;
  postSha: string | null;
  filesChanged: number;
  insertions: number;
  deletions: number;
};

export type RollbackMeta = { targetSha: string; backupSha: string | null; headSha: string; filesRestored: number; filesDeleted: number };

/** Provider/model that actually served one assistant turn, stamped by the daemon (`winkit_turn`). */
export type TurnBadge = { provider: string | null; model: string; tokens: number; inputTokens?: number; outputTokens?: number };

export type Entry = {
  id: number;
  kind: EntryKind;
  tag: string;
  text: string;
  detail?: string;
  err?: boolean;
  /** Epoch ms when added (session timeline export); absent on entries hydrated from older sessions. */
  at?: number;
  checkpoint?: CheckpointMeta;
  rollback?: RollbackMeta;
  approval?: { approvalId: string; tool: string; status: string };
  /** Daemon loop-breaker evidence (tripped/blocked identical retry); absent when none. */
  loopBreaker?: LoopBreakerMeta;
  /** Agent-reported checklist snapshot (TodoWrite / update_plan); absent when none. */
  plan?: PlanItem[];
  /** Parsed file change for edit tools; absent when none reported. */
  fileEdit?: FileEdit;
  /** Tool wall latency (tool_use -> tool_result) when both stamps were recorded; absent = unmeasured. */
  toolLatencyMs?: number;
  /** A message sent while the task was running; it does not start a new run. */
  aside?: boolean;
  /** Set while such a message has not reached the agent yet. */
  waiting?: string;
  /** The closing receipt of a quoted run. */
  settlement?: Settlement;
  /** A context the agent opened (sub-agent); endedAt appears when the harness reports it finished. */
  context?: { taskId: string; endedAt?: number };
  /** Served-model badge for the turn that produced this entry; absent when unknown (older entries). */
  turn?: TurnBadge;
  /** Daemon identity (runId, seq, blockIndex); id above is presentation-only. */
  runId?: string;
  seq?: number;
  blockIndex?: number;
};

/**
 * Extracts the daemon's per-turn served-model stamp from an assistant stream event.
 * Returns null when the stamp is missing or malformed so no pill renders rather than a wrong one.
 */
export function turnBadgeFromEvent(ev: Record<string, unknown> | null | undefined): TurnBadge | null {
  const t = ev?.winkit_turn as { provider?: unknown; model?: unknown; tokens?: unknown; inputTokens?: unknown; outputTokens?: unknown } | undefined;
  if (!t || typeof t.model !== "string" || !t.model) return null;
  const tokens = Number(t.tokens);
  return {
    provider: typeof t.provider === "string" && t.provider ? t.provider : null,
    model: t.model,
    tokens: Number.isFinite(tokens) && tokens > 0 ? Math.round(tokens) : 0,
    ...(Number(t.inputTokens) > 0 ? { inputTokens: Math.round(Number(t.inputTokens)) } : {}),
    ...(Number(t.outputTokens) > 0 ? { outputTokens: Math.round(Number(t.outputTokens)) } : {}),
  };
}

/** Pill label, e.g. "groq/gpt-oss-120b · 4.2k tok"; provider prefix is not duplicated when the model id already carries it. */
export function formatTurnBadge(turn: TurnBadge): string {
  const name = turn.provider && !turn.model.toLowerCase().startsWith(turn.provider.toLowerCase() + "/") ? `${turn.provider}/${turn.model}` : turn.model;
  if (!turn.tokens) return name;
  const tok = turn.tokens >= 1000 ? `${(turn.tokens / 1000).toFixed(1)}k` : String(turn.tokens);
  return `${name} · ${tok} tok`;
}

export type Attachment = { id: string; kind: "image" | "file" | "repo"; name: string; file?: File; url?: string; preview?: string };
export type CtxItem = { id: string; kind: "repo" | "file" | "image"; label: string; source: "attached" | "agent" };

export type Stats = { tools: number; tokens: number; cost: number; turns: number; elapsedMs: number; runStartedAt: number | null; savedUsd: number };
const ZERO: Stats = { tools: 0, tokens: 0, cost: 0, turns: 0, elapsedMs: 0, runStartedAt: null, savedUsd: 0 };

const IMG = /\.(png|jpe?g|gif|webp|svg|bmp)$/i;

async function b64(file: File) {
  const buf = new Uint8Array(await file.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x4000) bin += String.fromCharCode(...buf.subarray(i, i + 0x4000));
  return btoa(bin);
}

const oneLine = (s: string, n = 160) => {
  const l = s.split("\n").map((x) => x.trim()).find(Boolean) ?? "";
  return l.length > n ? l.slice(0, n) + "…" : l;
};

const short = (sha: unknown) => (typeof sha === "string" ? sha.slice(0, 8) : "");

function rollbackEntry(ev: Record<string, unknown>): Omit<Entry, "id"> {
  const rb: RollbackMeta = {
    targetSha: String(ev.targetSha ?? ""),
    backupSha: typeof ev.backupSha === "string" ? ev.backupSha : null,
    headSha: String(ev.headSha ?? ""),
    filesRestored: Number(ev.filesRestored ?? 0),
    filesDeleted: Number(ev.filesDeleted ?? 0),
  };
  return {
    kind: "rollback",
    tag: "restore",
    text: `Restored workspace to ${short(rb.targetSha)} · ${rb.filesRestored} restored, ${rb.filesDeleted} removed`,
    rollback: rb,
  };
}


/* ───────────── attribute compiler bridge (docs/notes/06) ───────────── */

export type AgentConfigDetail = { region?: string; values?: ArrayLike<number>; attrs?: Record<string, number>; presetId?: string };

let currentPlan: CompiledRuntimePlan = compileAgentConfig(null);
let currentPresetId = "balanced";
const planListeners = new Set<(plan: CompiledRuntimePlan, presetId: string) => void>();

function applyConfigDetail(detail: AgentConfigDetail | undefined) {
  if (!detail) return;
  const input = detail.attrs ?? (detail.values ? Array.from(detail.values) : null);
  currentPlan = compileAgentConfig(input, { presetId: detail.presetId });
  currentPresetId = detail.presetId ?? (detail.region ? detail.region.toLowerCase() : "custom");
  planListeners.forEach((l) => l(currentPlan, currentPresetId));
}

if (typeof window !== "undefined") {
  window.addEventListener("agent-config-change", (e) => applyConfigDetail((e as CustomEvent<AgentConfigDetail>).detail));
}

export function getRuntimePlan(): CompiledRuntimePlan {
  return currentPlan;
}

export function getRuntimePresetId(): string {
  return currentPresetId;
}

/** Subscribes to compiled runtime plans; immediately called with the current plan. */
export function subscribeRuntimePlan(listener: (plan: CompiledRuntimePlan, presetId: string) => void): () => void {
  planListeners.add(listener);
  listener(currentPlan, currentPresetId);
  return () => {
    planListeners.delete(listener);
  };
}

export { classifyToolRisk, evaluateToolApproval } from "./agentConfigCompiler";

export function useRuntimePlan(): { plan: CompiledRuntimePlan; presetId: string } {
  const [state, setState] = useState(() => ({ plan: currentPlan, presetId: currentPresetId }));
  useEffect(() => subscribeRuntimePlan((plan, presetId) => setState({ plan, presetId })), []);
  return state;
}

/* ───────────── daemon lifecycle events + pending tool-call bookkeeping ───────────── */

export const MAX_ENTRIES = 400;

/**
 * Maps one assistant content block onto a log entry. Text is a real reply
 * ("assistant" prose), while "thinking" is reserved for extended-thinking blocks.
 * Returns null for tool_use and unknown blocks, which callers handle themselves.
 */
export function assistantBlockEntry(b: { type?: string; text?: string; thinking?: string }): Omit<Entry, "id"> | null {
  if (b.type === "text" && b.text?.trim()) return { kind: "assistant", tag: "assistant", text: b.text.trim() };
  if (b.type === "thinking" && b.thinking?.trim()) return { kind: "thinking", tag: "thinking", text: b.thinking.trim() };
  return null;
}

/**
 * Checkpoint entry for a turn, or null when no files changed: a no-op
 * checkpoint is system noise, not something worth a pill in the main stream.
 */
export function checkpointEntry(ev: Record<string, unknown>): Omit<Entry, "id"> | null {
  const checkpoint: CheckpointMeta = {
    turnId: String(ev.turnId ?? ""),
    preSha: typeof ev.preSha === "string" ? ev.preSha : null,
    postSha: typeof ev.postSha === "string" ? ev.postSha : null,
    filesChanged: Number(ev.filesChanged ?? 0),
    insertions: Number(ev.insertions ?? 0),
    deletions: Number(ev.deletions ?? 0),
  };
  if (!(checkpoint.filesChanged > 0)) return null;
  return { kind: "checkpoint", tag: "checkpoint", text: "Turn checkpoint", checkpoint };
}

/**
 * True for zero-value rows that stay out of the main stream: clean exits and
 * checkpoints that changed no files. Errors and real checkpoints always render.
 */
export function isSilentEntry(e: Pick<Entry, "kind" | "tag" | "text" | "checkpoint">): boolean {
  if (e.kind === "status" && e.tag === "exit" && /\bcode 0\b/.test(e.text)) return true;
  if (e.kind === "checkpoint" && (e.checkpoint?.filesChanged ?? 0) <= 0) return true;
  return false;
}

/**
 * I1: turns daemon lifecycle frames (`{ type: "winkit", event: "exit" | "output" | "run_start_failed" }`) into
 * log entries. Returns null for frames this helper does not own.
 */
export function lifecycleEntry(ev: Record<string, unknown>): Omit<Entry, "id"> | null {
  if (!ev || ev.type !== "winkit") return null;
  if (ev.event === "exit") {
    const code = ev.code === null || ev.code === undefined ? null : Number(ev.code);
    // A clean exit is not an event: the run result already closes the turn.
    if (code === 0) return null;
    if (code === null || Number.isNaN(code) || code < 0) return { kind: "error", tag: "exit", text: "agent process was terminated before it finished", err: true };
    return { kind: "error", tag: "exit", text: `agent exited with code ${code}`, err: true };
  }
  if (ev.event === "run_start_failed") return { kind: "error", tag: "error", text: oneLine(String(ev.text ?? "could not start the agent"), 300), err: true };
  if (ev.event === "output") {
    const text = String(ev.text ?? "").trim();
    return text ? { kind: "status", tag: "output", text: oneLine(text, 300) } : null;
  }
  return null;
}

/**
 * I3: drops pending tool calls whose log entry fell out of the capped entry list, so they cannot leak.
 * `entries` is the list after appending; the oldest retained id is the eviction boundary.
 */
export function prunePending<T extends { entry: number }>(pending: Map<string, T>, entries: ReadonlyArray<{ id: number }>): number {
  if (!entries.length) return 0;
  const oldest = entries[0].id;
  let removed = 0;
  for (const [key, p] of pending) {
    if (p.entry < oldest) {
      pending.delete(key);
      removed++;
    }
  }
  return removed;
}

const ACTIVE_SESSION_KEY = "winkit.activeSession";
const MAX_RECONNECT_ATTEMPTS = 6;
const FLUSH_MS = 350;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type RunStatus = "running" | "paused" | "completed" | "error" | "stopped";

/**
 * Maps a daemon /runs/:id/status reply (or a hydrating run record) onto persistence states.
 * Reconnect exhaustion, aborts and unknown/missing replies must never look like a successful
 * completion: only the daemon's terminal statuses are finalized, everything else is an error.
 */
export function mapDaemonStatus(status: string | null | undefined): RunStatus {
  if (status === "running" || status === "paused" || status === "completed" || status === "error" || status === "stopped") return status;
  return "error";
}

export const isTerminalRunStatus = (s: RunStatus): boolean => s === "completed" || s === "error" || s === "stopped";

function client_beacon(sid: string, runId: string, events: StoredEvent[]) {
  try {
    navigator.sendBeacon?.(apiPath("/api/sessions/" + encodeURIComponent(sid) + "/events"), new Blob([JSON.stringify({ runId, events: events.map((e) => ({ seq: e.seq, kind: e.kind, payload: e.payload })) })], { type: "application/json" }));
  } catch {}
}

/* ───────────── live brain wiring: context + memory + router + JIT ─────────────
 * Data flow per run: send() -> prepareBrainRun() compiles the 4-tier context and
 * JIT plan in the browser -> run body carries brainContext + runtimePlan.context
 * + JIT-filtered mcp + provider.routing{role,tiers,health} -> daemon startRun
 * injects brainContext into Claude Code's system prompt, mounts only core +
 * JIT-matched MCP servers, and the gateway fails over across routing candidates.
 * After a completed run, extractAndPersistMemories() saves new memories so later
 * sessions retrieve them. Every brain step degrades to the pre-brain behavior on
 * failure; none of it may block or fail a run.
 */

/** Hard cap for the injected brain-context block, whatever the turn budget is. */
export const BRAIN_CONTEXT_BUDGET_CAP = 16_000;

export type BrainContextPayload = {
  text: string;
  budget: number;
  used: number;
  memories: number;
  dedupedFiles: string[];
  /** Compiled-stage context receipt (metadata only); daemon/gateway answer with theirs. */
  receipt?: ContextReceipt;
};

/** Immutable record of one actual send: compiled receipt + daemon receipts as they arrive. */
export type SendSnapshot = {
  at: number;
  compiled: ContextReceipt;
  assembled: ContextReceipt | null;
  dispatched: ContextReceipt | null;
};

let lastSendSnapshot: SendSnapshot | null = null;
let prevSendSnapshot: SendSnapshot | null = null;
export const SEND_SNAPSHOT_EVENT = "winkit-send-snapshot";
export function getSendSnapshots(): { last: SendSnapshot | null; prev: SendSnapshot | null } {
  return { last: lastSendSnapshot, prev: prevSendSnapshot };
}
function recordSendSnapshot(compiled: ContextReceipt): void {
  prevSendSnapshot = lastSendSnapshot;
  lastSendSnapshot = Object.freeze({ at: Date.now(), compiled, assembled: null, dispatched: null });
  if (typeof window !== "undefined") window.dispatchEvent(new Event(SEND_SNAPSHOT_EVENT));
}
/** Daemon receipt events (run:context_receipt) attach to the current send snapshot. */
export function recordDaemonReceipt(receipt: ContextReceipt): void {
  if (!lastSendSnapshot || (receipt.stage !== "assembled" && receipt.stage !== "dispatched")) return;
  lastSendSnapshot = Object.freeze({ ...lastSendSnapshot, [receipt.stage]: receipt });
  if (typeof window !== "undefined") window.dispatchEvent(new Event(SEND_SNAPSHOT_EVENT));
}

export type BrainMemoryStore = Pick<MemoryClient, "list" | "saveMany">;

let sharedMemoryClient: MemoryClient | null = null;
export function brainMemoryClient(): MemoryClient {
  return (sharedMemoryClient ??= new MemoryClient());
}

/**
 * Legacy adapter (thin-ledger era): saves one legacy signal as a
 * behavior_rules memory through an injectable store. Internal callers use
 * the core ledger (recordCompassSignal); this stays for compatibility.
 */
export async function recordTasteSignal(signal: LegacyTasteSignal, store: Pick<MemoryClient, "saveDetailed"> = brainMemoryClient()): Promise<void> {
  const candidate = distillTaste([signal])[0];
  if (!candidate) return;
  const result = await store.saveDetailed(candidate);
  if (!result.memory || result.action === "blocked") throw new Error("Could not save taste feedback");
  if (typeof window !== "undefined") window.dispatchEvent(new Event("winkit-memory-changed"));
}

/**
 * Compiles the live 4-tier context for one turn: pinned memories/files
 * (protected), top-K retrieved cross-session memories (retrieved), a rolling
 * summary of older turns (compressed), and recent turns with deduplicated file
 * snapshots (live). Budget respects the user's context setting, capped so the
 * injected block can never bloat the system prompt.
 */
export function compileBrainContext(input: {
  prompt: string;
  entries: Entry[];
  ctx: CtxItem[];
  attachmentNames?: string[];
  memories: MemoryRecord[];
  /** Steering taste rules (implicit-feedback ledger); empty = pre-Compass behavior. */
  tasteRules?: TasteRule[];
  /** Watchdog graveyard constraints (core entries and/or legacy strings). */
  graveyard?: Array<GraveyardEntry | string>;
  budget: number;
  now?: number;
  /** User context controls/profile; defaults to the saved effective controls. */
  controls?: ContextControls;
  topK?: number;
}): { payload: BrainContextPayload | null; compiled: CompiledContext; retrieved: MemoryRecord[]; receipt: ContextReceipt } {
  const budget = Math.max(1000, Math.min(Math.round(input.budget) || BRAIN_CONTEXT_BUDGET_CAP, BRAIN_CONTEXT_BUDGET_CAP));
  const now = input.now ?? Date.now();
  const profile = effectiveContextControls();
  const topK = input.topK ?? profile.profile.topK;
  const controls = input.controls ?? profile.controls;
  const excluded = new Set(controls.excludedRefs);
  const available = input.memories.filter((m) => isActiveMemory(m) && !excluded.has(m.id));
  const pinned = available.filter((m) => m.pinned);
  const paths = [...input.ctx.map((c) => c.label), ...(input.attachmentNames ?? [])];
  const retrieved = retrieveMemories(available.filter((m) => !m.pinned), { text: input.prompt, paths, now }, { topK, minScore: 1 });
  // The task block carries the current prompt exactly once: never also inject
  // it as a synthetic live-history turn (preview entries may already end with it).
  const entryTurns = turnsFromEntries(input.entries.slice(-160))
    .filter(t => !excluded.has(t.id))
    .map(t => {
      const text = controls.editedTexts?.[t.id];
      return typeof text === "string" ? { ...t, text } : t;
    });
  const turns = entryTurns.length && entryTurns[entryTurns.length - 1].role === "user" && entryTurns[entryTurns.length - 1].text.trim() === input.prompt.trim()
    ? entryTurns.slice(0, -1)
    : entryTurns;
  const older = turns.length > 28 ? turns.slice(0, turns.length - 24) : [];
  // Compass: literal/latent pre-pass + top taste rules + graveyard constraints
  // ride the protected tier. No rules and no graveyard = exactly the old prompt.
  const taste = topTasteRules(input.tasteRules ?? [], input.prompt, { now });
  const prePass = taste.length ? literalLatentPrePass(input.prompt, taste, { now }) : null;
  const graveEntries = (input.graveyard ?? []).filter((g): g is GraveyardEntry => typeof g !== "string");
  const graveStrings = (input.graveyard ?? []).filter((g): g is string => typeof g === "string");
  const compassRules = [
    ...(prePass ? [renderTastePrePass(prePass, taste)] : []),
    ...graveEntries
      .slice(0, 5)
      .map((g) => `Do not repeat this dead end: ${g.approach} — killed because ${g.whyKilled ?? g.reason ?? "drift"}`),
  ].filter(Boolean);
  const compiled = compilePromptContext({
    budget,
    task: input.prompt,
    graveyard: graveStrings,
    pinnedRules: [...compassRules, ...pinned.map((m) => ({ id: m.id, text: m.text }))],
    pinnedFiles: [...new Set(paths)].slice(0, 24),
    goals: cachedGoalContext(getSettings().workspaceId || "default", now),
    memories: retrieved,
    preRetrieved: true,
    identityDocs: loadIdentityDocs(),
    turns: older.length ? turns.slice(older.length) : turns,
    summaries: older.length ? [summarizeTurns(older)] : [],
    topK,
    now,
    controls,
  });
  const receipt = receiptForCompiled(compiled);
  const payload = compiled.promptText.trim()
    ? { text: compiled.promptText, budget: compiled.budget, used: compiled.used, memories: retrieved.length + pinned.length, dedupedFiles: compiled.dedupedFiles, receipt }
    : null;
  return { payload, compiled, retrieved, receipt };
}

/**
 * Auto-extracts memories from a completed run's entries and persists them via
 * the memory store (Postgres API with IndexedDB mirror, or a fake in tests).
 * Never throws: extraction failure must not fail the run.
 */
export async function extractAndPersistMemories(
  entries: Entry[],
  store: BrainMemoryStore,
  sessionId: string | null,
  existing?: MemoryRecord[],
): Promise<{ saved: number; skipped: number; candidates: number }> {
  try {
    const candidates = extractMemoryCandidates(
      entries.map((e) => ({ kind: e.kind, text: e.text, detail: e.detail, at: e.at })),
      { sessionId, source: "auto:run", maxCandidates: 12 },
    );
    if (!candidates.length) return { saved: 0, skipped: 0, candidates: 0 };
    const result = await store.saveMany(candidates, existing);
    return { saved: result.saved.length, skipped: result.skipped, candidates: candidates.length };
  } catch {
    return { saved: 0, skipped: 0, candidates: 0 };
  }
}

export type BrainRoute = {
  role: TierRole;
  /** Step-55 agent role (planner/editor/explorer/compactor/verifier) for this turn. */
  agentRole?: AgentRole;
  taskKind: TaskKind;
  /** Chosen primary, or null when no provider profile exists (legacy provider config). */
  primary: ModelRef | null;
  candidates: ModelRef[];
  source: "override" | "tier" | "routing" | "preset" | "active" | "fallback" | "pool" | "none";
  /** Routing payload for the daemon gateway; null for explicit override / no profiles. */
  routing: Record<string, unknown> | null;
  /** Model that would have served without tier routing (savings baseline). */
  baselineModel: string | null;
  /** Rotation style in effect for the main/sub-agent pools. */
  rotation?: RotationStyle;
  /** Main-agent pool selection for this turn (rotation applied), or null when no main pool is set. */
  pool?: { ref: ModelRef; order: ModelRef[]; cursor: number } | null;
  /** Sub-agent pool selection for this turn, propagated to Claude Code as CLAUDE_CODE_SUBAGENT_MODEL. */
  subAgent?: { ref: ModelRef; order: ModelRef[]; cursor: number } | null;
  /** Router v2 decision (tier, complexity, reasons) — trajectory-visible. */
  decision?: RoutingDecision;
  tier?: RoutingTier;
};

const ROLE_TIER = { architect: "frontier", worker: "balanced", compactor: "fast" } as const;

/**
 * Resolves one run's tier + failover chain. Precedence: explicit override >
 * configured main-agent model pool (rotation applied) > tier assignment for the
 * classified role > configured routing strategy > preset route > active profile.
 * An explicit choice disables routing payload entirely, so per-lane/per-run model
 * picks are never overridden or failed over. The sub-agent pool is resolved
 * independently and travels to Claude Code as CLAUDE_CODE_SUBAGENT_MODEL.
 */
export function resolveBrainRoute(
  v2: SettingsV2,
  opts: { prompt: string; presetId?: string; hasImages?: boolean; explicit?: ModelRef | null; baselineModel?: string | null; escalationTier?: RoutingTier | null; fileCount?: number; contextTokens?: number; excludeRefs?: ModelRef[] },
): BrainRoute {
  const cls = classifyTaskDetailed(opts.prompt, { hasImages: opts.hasImages, fileCount: opts.fileCount, contextTokens: opts.contextTokens });
  const taskKind = cls.kind;
  // Escalation floor from prior failures; budget caps downgrade (pins resolved later still win).
  let tier = cls.tier;
  const reasons = [...cls.reasons];
  if (opts.escalationTier && tierRank(opts.escalationTier) > tierRank(tier)) {
    reasons.push("escalated floor from prior failures: " + opts.escalationTier);
    tier = opts.escalationTier;
  }
  const budget = budgetFromRouting(v2.routing);
  if ((budget.perRunUsd || budget.perDayUsd) && !v2.routing?.tiers?.[tierRole(tier)]) {
    const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
    const applied = applyBudget(tier, budget, { spentRunUsd: 0, spentDayUsd: spendSince(getUsageTurns(), dayStart.getTime()) });
    tier = applied.tier;
    reasons.push(...applied.reasons);
  }
  const role = tierRole(tier);
  const decision: RoutingDecision = {
    at: Date.now(), promptPreview: opts.prompt, kind: taskKind, tier, model: "", source: "",
    complexity: cls.complexity, confidence: cls.confidence, reasons,
  };
  const baselineModel = opts.baselineModel ?? null;
  const agentRole = agentRoleForTask(taskKind);
  const excludedKeys = new Set((agentRole === "verifier" ? opts.excludeRefs ?? [] : []).map((r) => r.profileId + ":" + (r.model ?? "")));
  const discloseProducerBypass = (primary: ModelRef | null, via: string) => {
    if (primary && excludedKeys.has(primary.profileId + ":" + (primary.model ?? "")))
      decision.reasons.push("verifier independence overridden by " + via + " precedence: producer model serves — disclosed, not silent");
  };
  const rotation = rotationFromRouting(v2.routing);
  const cursors = poolCursorsFromRouting(v2.routing);
  const mainPool = materializePool(v2, rotation.main);
  const subPool = materializePool(v2, rotation.sub);
  const subPick = subPool.length ? selectPoolModel(subPool, rotation.style, { cursor: cursors.sub, health: v2.health }) : null;
  const subAgent = subPick?.ref ? { ref: subPick.ref, order: subPick.order, cursor: subPick.cursor } : null;
  if (opts.explicit?.profileId) {
    decision.model = opts.explicit.model ?? ""; decision.source = "override";
    decision.reasons = ["explicit user override wins", ...decision.reasons];
    discloseProducerBypass(opts.explicit, "explicit override");
    return { role, agentRole, taskKind, primary: opts.explicit, candidates: [opts.explicit], source: "override", routing: null, baselineModel, rotation: rotation.style, pool: null, subAgent, decision, tier };
  }
  const mainPick = mainPool.length ? selectPoolModel(mainPool, rotation.style, { cursor: cursors.main, health: v2.health }) : null;
  if (mainPick?.ref) {
    const primary = mainPick.ref;
    const routing = {
      strategy: "fallback",
      priority: mainPick.order,
      fallback: mainPick.order.slice(1),
      agentOverride: null,
      tiers: v2.routing?.tiers ?? {},
      role,
      health: v2.health ?? {},
      maxAttempts: 5,
    };
    decision.model = primary.model ?? ""; decision.source = "pool";
    discloseProducerBypass(primary, "pool");
    return { role, agentRole, taskKind, primary, candidates: mainPick.order, source: "pool", routing, baselineModel, rotation: rotation.style, pool: { ref: primary, order: mainPick.order, cursor: mainPick.cursor }, subAgent, decision, tier };
  }
  // Step 55: the classified task maps to an agent role; the role router
  // scores cost/latency/quality at the effective (budget/escalation) tier
  // and explains the pick. Verifier turns exclude the producer model.
  const tierPick = selectRoleModel(v2, agentRole, { tier, confidence: cls.confidence, hasImages: opts.hasImages, contextTokens: opts.contextTokens, excludeRefs: agentRole === "verifier" ? opts.excludeRefs : undefined, baselineModel });
  const tierRouteResult = tierRoute(v2, role, { health: v2.health, hasImages: opts.hasImages });
  if (!tierRouteResult) { decision.source = "none"; return { role, agentRole, taskKind, primary: null, candidates: [], source: "none", routing: null, baselineModel, rotation: rotation.style, pool: null, subAgent, decision, tier }; }
  const key0 = (r: ModelRef) => r.profileId + ":" + (r.model ?? "");
  const assigned = !!v2.routing?.tiers?.[role];
  let primary: ModelRef = tierPick?.ref ?? tierRouteResult.primary;
  let source: BrainRoute["source"] = assigned ? "tier" : "routing";
  if (!assigned) {
    // A configured strategy or preset is intentional. The active profile alone
    // is the counterfactual baseline, not a pin that defeats auto-routing.
    const route = resolveProviderRoute(v2, { presetId: opts.presetId, tier: ROLE_TIER[role], hasImages: opts.hasImages });
    if (route && (route.source === "preset" || route.source === "routing" || !tierPick)) {
      primary = { profileId: route.profileId, model: route.model };
      source = routingIsConfigured(v2.routing) ? "routing" : route.source === "preset" ? "preset" : route.source === "fallback" ? "fallback" : "active";
    }
  }
  // Reasons must describe the model actually selected (W12 precedence fix):
  // tier-pick reasons only when the tier pick serves; otherwise say what did.
  if (tierPick && key0(primary) === key0(tierPick.ref)) decision.reasons.push(...tierPick.reasons);
  else if (tierPick) decision.reasons.push("tier pick " + (tierPick.ref.model ?? tierPick.ref.profileId) + " superseded by " + source + " precedence");
  const key = (r: ModelRef) => r.profileId + ":" + (r.model ?? "");
  let candidates = [primary, ...tierRouteResult.candidates.filter((c) => key(c) !== key(primary))];
  const routing = routingIsConfigured(v2.routing)
    ? { ...(v2.routing as unknown as Record<string, unknown>), role, health: v2.health ?? {}, maxAttempts: 5 }
    : { strategy: "fallback", priority: [primary], fallback: candidates.slice(1), agentOverride: null, tiers: {}, role, health: v2.health ?? {}, maxAttempts: 5 };
  decision.model = primary.model ?? ""; decision.source = source;
  // Measured routing shadow (W12): record what learned routing would pick;
  // selection changes only on explicit opt-in with mature evidence.
  try {
    const learned = learnedFromRouting(v2.routing);
    const buckets = bucketPosteriors(getRouteOutcomes());
    const posteriors = new Map([...buckets.values()].map((b) => [b.key, b.posterior]));
    const measuredCandidates = candidates.map(c => {
      const caps = resolveModelCapabilities({ model: c.model });
      const estimate = routeEstimate(c, v2.profiles[c.profileId], tier, opts);
      return {
        ...c, estimatedCostUsd: estimate.cost, contextWindow: caps.contextWindow,
        capabilityOk: estimate.adequate && (!opts.hasImages || caps.vision),
        bucketKey: outcomeBucketKey({ profileId: c.profileId, normalizedModel: c.model ?? "", model: c.model ?? "", taskKind, capabilityTier: perceptionTier(caps), contextBand: contextBand(opts.contextTokens ?? 0), policyRevision: "measured-v1", modelVersion: null } as never),
        cooling: (v2.health?.[c.profileId + "::" + (c.model ?? "")]?.cooldownUntil ?? 0) > Date.now(),
      };
    });
    const shadow = shadowDecision(primary, measuredCandidates, posteriors, { contextTokens: opts.contextTokens, reliabilityFloor: learned.reliabilityFloor }, { learnedOptIn: learned.learnedOptIn && !assigned && source !== "preset" && !routingIsConfigured(v2.routing) });
    decision.reasons.push(...shadow.reasons);
    if (shadow.applied && shadow.selected) {
      primary = { profileId: shadow.selected.profileId, model: shadow.selected.model };
      candidates = [primary, ...candidates.filter((c) => key(c) !== key(primary))];
      Object.assign(routing, { priority: [primary], fallback: candidates.slice(1) });
      decision.model = primary.model ?? ""; decision.source = "learned";
      source = "routing";
    }
  } catch (e) { /* shadow must never break routing — but say so in the decision trail */
    decision.reasons.push("shadow skipped: " + (e instanceof Error ? e.message : "unknown error"));
  }
  if (!decision.reasons.some((r) => /verifier independence|same-model verify/.test(r))) discloseProducerBypass(primary, source);
  return { role, agentRole, taskKind, primary, candidates, source, routing, baselineModel, rotation: rotation.style, pool: null, subAgent, decision, tier };
}

/** Installed-skill JIT candidates: custom skills (with bodies) + daemon library skills. */
export function jitSkillCandidates(custom: SkillDef[], library: LibraryState | null): SkillCandidate[] {
  const pinned = new Set(library?.pinned ?? []);
  const out: SkillCandidate[] = [];
  const seen = new Set<string>();
  for (const s of custom) {
    if (!s.slug || seen.has(s.slug)) continue;
    seen.add(s.slug);
    out.push({ id: s.slug, name: s.name, description: s.description, tags: s.tags, triggers: s.triggers, body: s.body, pinned: pinned.has("skill:" + s.slug) || pinned.has(s.slug), source: "custom" });
  }
  for (const item of library?.items ?? []) {
    if (item.kind !== "skill") continue;
    const id = item.id.replace(/^skill:(workspace:)?/, "");
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: item.name, description: item.description ?? "", pinned: pinned.has(item.id), source: "daemon" });
  }
  return out;
}

const MCP_META: Record<string, { description: string; tags: string[] }> = {
  filesystem: { description: "Read and write files in the workspace filesystem directories", tags: ["files", "filesystem", "read", "write", "directory"] },
  memory: { description: "Knowledge graph memory entities relations persistent notes", tags: ["memory", "knowledge", "graph", "notes"] },
  "sequential-thinking": { description: "Step by step sequential reasoning and planning breakdown", tags: ["thinking", "reasoning", "plan", "analysis"] },
  context7: { description: "Up to date library framework documentation and code examples", tags: ["docs", "documentation", "library", "framework", "api"] },
  github: { description: "GitHub repositories issues pull requests code search", tags: ["github", "repo", "issues", "pull", "request", "git"] },
  playwright: { description: "Browser automation web page navigation clicks forms screenshots on visible Chromium", tags: ["browser", "web", "page", "navigate", "click", "form", "screenshot", "playwright"] },
  "browser-local": { description: "Fallback browser DOM tools for the VM Chromium web page", tags: ["browser", "dom", "web", "page"] },
  "winkit-plugins": { description: "Discover and invoke installed app plugins", tags: ["plugins", "apps", "invoke"] },
  "browser-cloud": { description: "Cloud browser automation for web pages when local browser is blocked", tags: ["browser", "web", "cloud", "page"] },
  "winkit-connectors": { description: "Email calendar files tools: Gmail Google Calendar Drive IMAP SMTP CalDAV search read draft send events", tags: ["email", "gmail", "calendar", "drive", "files", "imap", "caldav", "inbox", "event"] },
};

/** Daemon-builtin MCP servers that are JIT-filterable (core servers always mount). */
export const JIT_BUILTIN_MCP = ["playwright", "browser-local", "winkit-plugins"];

/**
 * MCP JIT candidates: client-configured servers, filterable daemon builtins,
 * and library-discovered servers. Metadata is synthesized from ids/descriptions;
 * tool schemas are not known client-side, so token accounting covers skill
 * bodies + candidate descriptions, not real schema sizes.
 */
export function jitMcpCandidates(servers: Record<string, unknown>, library: LibraryState | null, opts: { browserCloud?: boolean } = {}): McpServerCandidate[] {
  const out: McpServerCandidate[] = [];
  const seen = new Set<string>();
  const add = (id: string, description?: string) => {
    if (!id || seen.has(id) || id === "computer" || id === "winkit-contexts" || id === "winkit-library" || id === "winkit-models") return;
    seen.add(id);
    const meta = MCP_META[id];
    out.push({ id, name: id, description: description || meta?.description || id.replace(/[-_]/g, " ") + " MCP server tools", tags: meta?.tags ?? id.split(/[-_]/) });
  };
  for (const id of Object.keys(servers)) add(id);
  for (const id of JIT_BUILTIN_MCP) add(id);
  if (opts.browserCloud) add("browser-cloud");
  for (const item of library?.items ?? []) if (item.kind === "mcp") add(item.server || item.name, item.description);
  return out;
}

/** Client-side JIT filter for body.mcp; daemon applies the same rule to its own servers. */
export function filterClientMcp(servers: Record<string, unknown>, context: CompiledRuntimePlan["context"]): Record<string, unknown> {
  if (!context) return servers;
  const mounted = new Set(context.mountedMcp);
  return Object.fromEntries(Object.entries(servers).filter(([name]) => mounted.has(name)));
}

export type PreparedBrainRun = {
  plan: CompiledRuntimePlan;
  brainContext: BrainContextPayload | null;
  memories: MemoryRecord[];
  mcp: Record<string, unknown>;
};

/**
 * Per-run brain preparation with injectable seams (tests pass fakes): loads
 * memories/skills/library, compiles the JIT runtime plan and 4-tier context,
 * and filters client MCP servers to the JIT-mounted set. Any loader failure
 * degrades that input to empty instead of failing the run.
 */
export async function prepareBrainRun(input: {
  prompt: string;
  entries: Entry[];
  ctx: CtxItem[];
  attachmentNames?: string[];
  attributes: CompiledRuntimePlan["attributes"];
  presetId: string;
  maxContextTokens?: number;
  budget: number;
  mcpServers: Record<string, unknown>;
  browserCloud?: boolean;
  /** Main/sub-agent model pools + rotation style compiled into the runtime plan. */
  rotation?: ModelRotationConfig | null;
  loadMemories: () => Promise<MemoryRecord[]>;
  loadSkills: () => Promise<SkillDef[]>;
  loadLibrary: () => Promise<LibraryState | null>;
  /** Legacy session-graveyard strings (daemon focus verdicts). */
  graveyard?: string[];
  /** Compass taste rules + watchdog graveyard; defaults to the taste client in the browser. */
  loadCompass?: () => Promise<{ tasteRules: TasteRule[]; graveyard: GraveyardEntry[] }>;
}): Promise<PreparedBrainRun> {
  const loadCompass =
    input.loadCompass ??
    (async () => {
      if (typeof window === "undefined") return { tasteRules: [] as TasteRule[], graveyard: [] as GraveyardEntry[] };
      const snap = await tasteClient().snapshot();
      return { tasteRules: snap.rules, graveyard: snap.graveyard };
    });
  const [memories, customSkills, library, compass] = await Promise.all([
    input.loadMemories().catch(() => [] as MemoryRecord[]),
    input.loadSkills().catch(() => [] as SkillDef[]),
    input.loadLibrary().catch(() => null),
    loadCompass().catch(() => ({ tasteRules: [] as TasteRule[], graveyard: [] as GraveyardEntry[] })),
  ]);
  const touchedFiles = [...new Set([...input.ctx.map((c) => c.label), ...(input.attachmentNames ?? [])])];
  const plan = compileAgentConfig(input.attributes, {
    presetId: input.presetId,
    maxContextTokens: input.maxContextTokens,
    prompt: input.prompt,
    touchedFiles,
    skills: jitSkillCandidates(customSkills, library),
    mcpServers: jitMcpCandidates(input.mcpServers, library, { browserCloud: input.browserCloud }),
    jit: { maxMcpServers: 4 },
    rotation: input.rotation,
  });
  const { payload, receipt } = compileBrainContext({
    prompt: input.prompt,
    entries: input.entries,
    ctx: input.ctx,
    attachmentNames: input.attachmentNames,
    memories,
    tasteRules: compass.tasteRules,
    graveyard: [...compass.graveyard, ...(input.graveyard ?? [])],
    budget: Math.min(input.budget, plan.memory.maxContextPerTurn),
  });
  if (payload) recordSendSnapshot(receipt);
  return { plan, brainContext: payload, memories, mcp: filterClientMcp(input.mcpServers, plan.context) };
}

export function useAgent(initialSessionId?: string, options: { onVmReset?: () => void } = {}) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [running, setRunning] = useState(false);
  const [stats, setStats] = useState<Stats>(ZERO);
  const [used, setUsed] = useState<string[]>([]);
  const [live, setLive] = useState<string[]>([]);
  const [ctx, setCtx] = useState<CtxItem[]>([]);
  const [mcpStatus, setMcpStatus] = useState<{ name: string; status: string }[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sessionTitle, setSessionTitle] = useState(SESSION_TITLE_DEFAULT);
  const [watchdogVerdict, setWatchdogVerdict] = useState<WatchdogVerdict | null>(null);

  const session = useRef<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const seq = useRef(0);
  const pending = useRef(new Map<string, { entry: number; ids: string[]; kind: EntryKind; tool?: string; argsText?: string; startedAt: number }>());
  const ledger = useRef(emptyTrajectory());
  // Compass: real-time Focus Watchdog over the tool-call stream + taste signal context.
  const watchdog = useRef<FocusWatchdog | null>(null);
  const runGoal = useRef("");
  const lastPrompt = useRef<{ text: string; at: number; status: RunStatus | null }>({ text: "", at: 0, status: null });
  const runFilesChanged = useRef(0);
  const lastUsageTokens = useRef(0);
  const usage = useRef(new Map<string, { i: number; o: number }>());
  const persistence = useRef<WinkitPersistenceClient | null>(null);
  const persistSession = useRef<string | null>(null);
  const titleRef = useRef(SESSION_TITLE_DEFAULT);
  const pendingCreate = useRef<Promise<string> | null>(null);
  const switchAc = useRef<AbortController | null>(null);
  const activeRun = useRef<string | null>(null);
  const runSeq = useRef(0);
  const gate = useRef(new SeqGate(0));
  const projector = useRef(new TrajectoryProjector());
  const outbox = useRef<EventOutbox | null>(null);
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleRef = useRef<(ev: Record<string, unknown>) => void>(() => {});
  const entriesRef = useRef<Entry[]>([]);
  const ctxRef = useRef<CtxItem[]>([]);
  useEffect(() => { entriesRef.current = entries; }, [entries]);
  useEffect(() => { ctxRef.current = ctx; }, [ctx]);
  // Live-brain state for the in-flight run: router role, savings baseline, memory snapshot.
  const brainRun = useRef<{ role: TierRole; tier?: RoutingTier; taskKind?: TaskKind; baselineModel: string | null; baselineFree: boolean; confidence?: number; startSeq: number; memories: MemoryRecord[]; freeLocal?: boolean; baselineFreeLocal?: boolean } | null>(null);
  const escalation = useRef<EscalationState | null>(null);

  const add = useCallback((e: Omit<Entry, "id">) => {
    const id = ++seq.current;
    setEntries((l) => {
      const next = [...l.slice(-(MAX_ENTRIES - 1)), { ...e, id, at: e.at ?? Date.now() }];
      if (next.length < l.length + 1 && prunePending(pending.current, next)) queueMicrotask(syncLive);
      return next;
    });
    return id;
  }, []);

  const addCtx = useCallback((items: CtxItem[]) => {
    setCtx((c) => {
      const have = new Set(c.map((i) => i.id));
      return [...c, ...items.filter((i) => !have.has(i.id))].slice(-60);
    });
  }, []);

  const markUsed = useCallback((ids: string[]) => setUsed((u) => [...new Set([...u, ...ids])]), []);
  const syncLive = () => setLive([...pending.current.values()].flatMap((p) => p.ids));

  /** Folds one frame into the ledger and applies only the delta to the public Stats. */
  const consume = useCallback((ev: Record<string, unknown>) => {
    const prev = ledger.current;
    const next = reduceTrajectory(prev, ev);
    if (next === prev) return prev;
    ledger.current = next;
    const d = trajectoryDelta(prev, next);
    if (d.tools || d.tokens || d.cost || d.turns) {
      setStats((s) => ({ ...s, tools: s.tools + d.tools, tokens: s.tokens + d.tokens, cost: s.cost + d.cost, turns: s.turns + d.turns }));
    }
    return next;
  }, []);

  /** Feeds one resolved tool call to the Focus Watchdog; surfaces PIVOT/ESCALATE verdicts. */
  const observeToolCall = useCallback(
    (tool: string, argsText: string, outcome: "ok" | "error") => {
      const check = /^(bash|shell|terminal)$/i.test(tool) && /\b(npm (?:run )?test|pytest|vitest|jest|cargo test|go test)\b/i.test(argsText);
      if (check) {
        const prior = escalation.current ?? newEscalationState(brainRun.current?.tier ?? "standard");
        const result = escalationStep(prior, outcome === "error" ? "test-fail" : "success-hard", brainRun.current?.confidence);
        escalation.current = result.state;
        if (result.moved || outcome === "error") add({ kind: "status", tag: "router", text: result.reason + (result.moved ? " (next related run)" : "") });
      }
      const dog = watchdog.current;
      if (!dog) return;
      let tot = 0;
      usage.current.forEach((v) => (tot += v.i + v.o));
      const tokens = Math.max(0, tot - lastUsageTokens.current);
      lastUsageTokens.current = tot;
      const { interrupt, graveyard } = dog.observe({ tool, argsText, outcome, tokens });
      if (!interrupt || interrupt.kind === "CONTINUE") return;
      setWatchdogVerdict(interrupt);
      if (check && outcome === "error") return; // never count the same tool failure twice
      const esc = escalationStep(escalation.current ?? newEscalationState(brainRun.current?.tier ?? "standard"), "watchdog-drift");
      escalation.current = esc.state;
      if (esc.moved) add({ kind: "status", tag: "router", text: esc.reason + " (applies next run)" });
      add({
        kind: "status",
        tag: "focus watchdog",
        text: `${interrupt.kind.replace(/_/g, " ")}: ${interrupt.reason}${interrupt.alternative ? " — " + interrupt.alternative : ""}`,
      });
      void tasteClient().recordAlert(dog.alertFor(interrupt)).catch(() => {});
      if (graveyard) void tasteClient().recordGraveyard(graveyard).catch(() => {});
    },
    [add],
  );

  const handle = useCallback(
    (ev: any) => {
      const isNewMessage = ev?.type === "assistant" && !!ev.message?.id && !ledger.current.messages.has(ev.message.id);
      consume(ev);
      if (ev.type === "winkit" && ev.event === "journal-gap") {
        const ranges = Array.isArray(ev.gaps) && ev.gaps.length
          ? " missing seq " + ev.gaps.map((g: any) => g.from === g.to ? String(g.from) : g.from + "-" + g.to).join(", ")
          : "";
        add({ kind: "error", tag: "journal", text: "Journal gap:" + ranges + " — part of this run was not recorded; the trajectory is incomplete.", err: true });
        return;
      }
      const loopBreaker = parseLoopBreakerEvent(ev);
      if (loopBreaker) {
        add({ kind: "status", tag: "loop-breaker", text: loopBreakerCard(loopBreaker).headline, loopBreaker });
        return;
      }
      // Free models are often busy: say so instead of looking frozen.
      if (ev.type === "system" && ev.subtype === "api_retry" && Number(ev.attempt) >= 2) {
        add({ kind: "status", tag: "retry", text: `${ev.error_status === 429 ? "The model is busy" : "The model did not answer"}. Trying again (${Number(ev.attempt)} of ${Number(ev.max_retries) || 10})` });
        return;
      }
      if (ev.type === "system" && ev.subtype === "task_started" && ev.task_id && ev.task_type !== "local_bash") {
        add({ kind: "tool", tag: "context", text: oneLine(String(ev.description || "Sub-task"), 120), context: { taskId: String(ev.task_id) } });
        return;
      }
      if (ev.type === "system" && ev.subtype === "task_notification" && ev.task_id) {
        const endedAt = Date.now();
        setEntries((all) => all.map((e) => (e.context?.taskId === String(ev.task_id) && !e.context.endedAt ? { ...e, context: { ...e.context, endedAt } } : e)));
        return;
      }
      if (ev.type === "system" && ev.subtype === "init") {
        if (typeof ev.session_id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(ev.session_id)) session.current = ev.session_id;
        const m = (ev.mcp_servers ?? []) as { name: string; status: string }[];
        setMcpStatus(m);
        for (const x of m) if (x.status !== "connected") add({ kind: "error", tag: "mcp", text: `${x.name} ${x.status}`, err: true });
        return;
      }
      if (ev.type === "assistant") {
        const msg = ev.message ?? {};
        // Compare the served route with the active profile frozen at run start.
        const badge = turnBadgeFromEvent(ev);
        if (badge && msg.id && msg.usage && isNewMessage) {
          const u = msg.usage;
          const turn = {
            id: msg.id,
            model: badge.model,
            role: brainRun.current?.role,
            tier: brainRun.current?.tier,
            inputTokens: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
            outputTokens: u.output_tokens ?? 0,
            cacheReadTokens: u.cache_read_input_tokens ?? 0,
            cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
          };
          const baseline = brainRun.current?.baselineModel ?? null;
          const snapped = snapshotTurnEconomics(turn, baseline, {
            freeLocal: isFreeModel({ model: turn.model, profileId: "" }, { providerId: badge.provider ?? undefined }),
            baselineFreeLocal: brainRun.current?.baselineFree,
          });
          const { saved } = savingsForTurn(snapped, baseline ?? undefined);
          const sid = persistSession.current;
          void commitUsage(snapped).then(inserted => {
            if (inserted && saved && sid === persistSession.current) setStats(x => ({ ...x, savedUsd: x.savedUsd + saved }));
          });
        }
        let badgePending = !!badge;
        const turn = () => {
          if (!badgePending || !badge) return undefined;
          badgePending = false;
          return badge;
        };
        for (const b of msg.content ?? []) {
          const mapped = assistantBlockEntry(b);
          if (mapped) add({ ...mapped, turn: turn() });
          else if (b.type === "tool_use") {
            const c = classify(b.name, b.input ?? {});
            const entry = add({ kind: c.kind === "tool" ? "tool" : c.kind, tag: c.tag, text: c.text, turn: turn(), ...(c.plan?.length ? { plan: c.plan } : {}), ...(c.fileEdit ? { fileEdit: c.fileEdit } : {}) });
            pending.current.set(b.id, { entry, ids: c.ids, kind: c.kind, tool: String(b.name ?? c.tag), argsText: c.text, startedAt: Date.now() });
            syncLive();
            markUsed(c.ids);
            if (c.files.length)
              addCtx(c.files.map((f) => ({ id: `file:${f}`, kind: IMG.test(f) ? "image" : "file", label: f.replace(/^\/workspace\//, ""), source: "agent" as const })));
          }
        }
        return;
      }
      if (ev.type === "user") {
        const content = ev.message?.content;
        if (!Array.isArray(content)) return;
        for (const b of content) {
          if (b.type !== "tool_result") continue;
          const p = pending.current.get(b.tool_use_id);
          if (!p) continue;
          pending.current.delete(b.tool_use_id);
          syncLive();
          let text = "";
          let img = false;
          if (typeof b.content === "string") text = b.content;
          else if (Array.isArray(b.content)) {
            for (const c of b.content) {
              if (c.type === "text") text += c.text + "\n";
              if (c.type === "image") img = true;
            }
          }
          const detail = p.kind === "computer" && !b.is_error ? undefined : text.trim() ? oneLine(text) : img ? "image" : undefined;
          const deniedLoop = b.is_error ? loopBreakerFromDeniedText(text, p.tool) : null;
          const toolLatencyMs = resolveToolLatencyMs(p.startedAt, Date.now());
          setEntries((l) => l.map((e) => (e.id === p.entry ? { ...e, detail, err: !!b.is_error, ...(toolLatencyMs !== undefined ? { toolLatencyMs } : {}), ...(deniedLoop && !e.loopBreaker ? { loopBreaker: deniedLoop } : {}) } : e)));
          if (p.tool) observeToolCall(p.tool, p.argsText ?? "", b.is_error ? "error" : "ok");
        }
        return;
      }
      if (ev.type === "result") {
        if (typeof ev.session_id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(ev.session_id)) session.current = ev.session_id;
        if (ev.is_error) add({ kind: "error", tag: "error", text: oneLine(String(ev.result ?? ev.subtype ?? "failed"), 300), err: true });
        return;
      }
      if (ev.type === "winkit") {
        if (ev.event === "message:queued" && ev.id) {
          const id = String(ev.id);
          // Already on screen when it was typed here; new when it came from another device or a replay.
          setEntries((l) => l.some((e) => e.waiting === id) ? l : [...l, { id: ++seq.current, kind: "user", tag: "you", text: String(ev.text ?? ""), at: Date.now(), aside: true, waiting: id }]);
        }
        if (ev.event === "message:delivered" && Array.isArray(ev.ids)) {
          const ids = new Set(ev.ids.map(String));
          setEntries((l) => l.map((e) => (e.waiting && ids.has(e.waiting) ? { ...e, waiting: undefined } : e)));
        }
        if (ev.event === "usage") setStats((x) => ({ ...x, tokens: x.tokens + (Number(ev.inputTokens) || 0) + (Number(ev.outputTokens) || 0) }));
        const settlement = ev.event === "market:settled" ? parseSettlement(ev.settlement) : null;
        if (settlement) add({ kind: "status", tag: "receipt", text: settlement.outcomeLabel, settlement });
        if (ev.event === "stderr" && ev.text) add({ kind: "error", tag: "error", text: /--resume|session/i.test(String(ev.text)) ? "Couldn't resume the previous session — send again to start fresh." : oneLine(String(ev.text), 300), err: true });
        if (ev.event === "checkpoint") {
          const cp = checkpointEntry(ev);
          if (cp) {
            add(cp);
            const changed = cp.checkpoint?.filesChanged ?? 0;
            runFilesChanged.current += changed;
            watchdog.current?.noteFilesChanged(changed);
          }
        }
        if (ev.event === "checkpoint-error" && ev.message) add({ kind: "error", tag: "checkpoint", text: oneLine(String(ev.message), 300), err: true });
        if (ev.event === "focus:verdict" && ev.verdict !== "CONTINUE") add({ kind: "status", tag: "focus", text: `Focus ${String(ev.verdict)}: ${Array.isArray(ev.reasons) ? ev.reasons.join(", ") : "supervisor interrupt"}` });
        if (ev.event === "run:context_receipt" && ev.receipt) recordDaemonReceipt(ev.receipt as ContextReceipt);
        if (ev.event === "loop_nudge") add({ kind: "status", tag: "loop guard", text: oneLine(String(ev.text ?? "Stuck loop detected — course-correction nudge sent to the agent."), 300) });
        if (ev.event === "rollback") add(rollbackEntry(ev));
        if (ev.event === "routing_health" && ev.health && typeof ev.health === "object") {
          try { recordHealth({ ...(getSettingsV2().health ?? {}), ...(ev.health as RoutingHealth) }); } catch {}
        }
        // Measured routing producer: daemon gateway attempts (success /
        // failover failure / outage / cancelled) journaled as route:outcome
        // feed the browser outcome ledger bucketPosteriors reads. Exactly-once
        // by attemptId, so replay after reconnect cannot double-count.
        if (ev.event === "route:outcome") {
          try { ingestRouteOutcomeEvent(ev, { taskKind: brainRun.current?.taskKind, tier: brainRun.current?.tier }); } catch {}
        }
        const lifecycle = lifecycleEntry(ev);
        if (lifecycle) add(lifecycle);
      }
    },
    [add, addCtx, markUsed, consume, observeToolCall],
  );


  const store = () => (persistence.current ??= new WinkitPersistenceClient());

  /** Records the session the log belongs to (id + title). */
  const applySession = useCallback((s: StoredSession) => {
    persistSession.current = s.id;
    setSessionId(s.id);
    titleRef.current = s.title || SESSION_TITLE_DEFAULT;
    setSessionTitle(titleRef.current);
  }, []);

  /** Current session, created on first use. After a reset the previous one stays in history. */
  const ensureSession = useCallback(async (): Promise<string> => {
    if (persistSession.current) return persistSession.current;
    if (!pendingCreate.current) {
      pendingCreate.current = store()
        .createSession({ workspaceId: getSettings().workspaceId || "default" })
        .then((s) => {
          applySession(s);
          pendingCreate.current = null;
          return s.id;
        })
        .catch((e) => {
          pendingCreate.current = null;
          throw e;
        });
    }
    return pendingCreate.current;
  }, [applySession]);

  const getOutbox = useCallback((): EventOutbox => {
    if (!outbox.current) {
      outbox.current = new EventOutbox((sid, runId, events) =>
        store().appendEvents(sid, runId, events, { claudeSessionId: session.current }),
      );
    }
    return outbox.current;
  }, []);

  const flush = useCallback(async () => {
    if (flushTimer.current) {
      clearTimeout(flushTimer.current);
      flushTimer.current = null;
    }
    const acked = await getOutbox().flush();
    const runId = activeRun.current;
    if (runId && acked.has(runId)) gate.current.markAcked(acked.get(runId)!);
  }, [getOutbox]);

  const scheduleFlush = useCallback(() => {
    if (!flushTimer.current) flushTimer.current = setTimeout(() => void flush(), FLUSH_MS);
  }, [flush]);

  /**
   * Journals a daemon frame for persistence. Returns false for duplicates —
   * dedupe happens here, before UI/memory/taste/accounting in handle().
   * A gap (1,3,2) keeps contiguous at 1 so reconnect replays from there.
   */
  const record = useCallback(
    (ev: Record<string, unknown>): boolean => {
      // Synthetic journal-gap (no journalHash; a durable tombstone gap is a
      // real seq-advancing frame and takes the normal path): anchored at
      // the cursor, so the seq gate would drop it as a duplicate. Surface
      // it once, never persist it under the durable frame's seq.
      if (ev.event === "journal-gap" && !ev.journalHash) {
        const key = JSON.stringify([ev.droppedSeq ?? null, ev.t ?? null, ev.gaps ?? null, ev.cursorAhead ?? null, ev.headSeq ?? null]);
        return !gate.current.acceptGap(key).duplicate;
      }
      const seq = typeof ev.seq === "number" ? ev.seq : ++runSeq.current;
      const verdict = gate.current.accept(seq);
      if (verdict.duplicate) return false;
      runSeq.current = gate.current.contiguous;
      const sid = persistSession.current;
      const runId = activeRun.current ?? "";
      if (sid && runId) {
        getOutbox().enqueue(sid, runId, [{ runId, seq, kind: String(ev.type ?? "event"), payload: ev }]);
      }
      if (ev.type === "winkit" && ev.event === "focus:verdict" && (ev.verdict === "PIVOT" || ev.verdict === "ESCALATE_TO_USER")) {
        const sid = persistSession.current;
        if (sid && ev.bury === true && typeof ev.approach === "string") void recordDeadEnd(sid, { approach: ev.approach, reason: Array.isArray(ev.reasons) ? ev.reasons.filter((r): r is string => typeof r === "string").join("; ") : "drift", alternative: typeof ev.alternative === "string" ? ev.alternative : "Try a different approach", at: new Date().toISOString() });
      }
      scheduleFlush();
      return true;
    },
    [scheduleFlush, getOutbox],
  );

  const onVmReset = useRef(options.onVmReset);
  useEffect(() => {
    onVmReset.current = options.onVmReset;
  }, [options.onVmReset]);

  /** Ephemeral mode: discards the VM once a task ends so the next run starts clean. */
  const resetVmAfterTask = useCallback(async (status: RunStatus | null) => {
    if (!status) return;
    const s = getSettings();
    if (!shouldResetAfterRun(s.vmPersistence, status)) return;
    const req = vmResetRequest({ persistence: s.vmPersistence, mode: getComputeRoute() });
    if (!req) return;
    await post(s, req.path, req.body);
    // Drop the stale "running" state immediately so the next send boots a fresh VM.
    onVmReset.current?.();
  }, []);

  const finishRun = useCallback(
    async (status: RunStatus, runId: string | null = activeRun.current) => {
      await flush();
      const sid = persistSession.current;
      if (sid && runId) await store().setRunStatus(sid, runId, status);
      // A running/paused run stays resumable: keep activeRun and the ACTIVE_SESSION_KEY.
      if (!isTerminalRunStatus(status)) return;
      activeRun.current = null;
      try {
        localStorage.removeItem(ACTIVE_SESSION_KEY);
      } catch {}
    },
    [flush],
  );

  /** Follows a detached run with replay + exponential backoff reconnects. */
  const follow = useCallback(
    async (runId: string, signal?: AbortSignal) => {
      let attempt = 0;
      for (;;) {
        try {
          for await (const ev of followRun(getSettings(), runId, gate.current.contiguous, signal)) {
            attempt = 0;
            if (record(ev)) handleRef.current(ev);
          }
          return;
        } catch (e) {
          if ((e as Error).name === "AbortError") return;
          if ((e as Error).message === "not-found") {
            const sid = persistSession.current;
            if (sid) await store().setRunStatus(sid, runId, "error");
            add({ kind: "error", tag: "replay", text: "run is no longer available on the daemon", err: true });
            return;
          }
          if (++attempt > MAX_RECONNECT_ATTEMPTS) {
            add({ kind: "error", tag: "replay", text: "lost connection to the run after " + MAX_RECONNECT_ATTEMPTS + " attempts", err: true });
            return;
          }
          add({ kind: "status", tag: "reconnect", text: "reconnecting (" + attempt + "/" + MAX_RECONNECT_ATTEMPTS + ")" });
          await sleep(Math.min(8000, 400 * 2 ** (attempt - 1)));
        }
      }
    },
    [add, record],
  );

  const send = useCallback(
    async (prompt: string, atts: Attachment[], quote?: Choice) => {
      const s = getSettings();
      const startSeq = seq.current;
      ledger.current = emptyTrajectory();
      const priorEntries = entriesRef.current;
      const priorCtx = ctxRef.current;
      add({ kind: "user", tag: "you", text: prompt });
      addCtx(
        atts.map((a) => ({
          id: `att:${a.id}`,
          kind: a.kind === "repo" ? "repo" : a.kind === "image" ? "image" : "file",
          label: a.name,
          source: "attached" as const,
        })),
      );
      const ac = new AbortController();
      abort.current = ac;
      // Compass: fresh watchdog per run (graveyard loaded async), retry = implicit taste signal.
      runGoal.current = prompt;
      runFilesChanged.current = 0;
      lastUsageTokens.current = 0;
      setWatchdogVerdict(null);
      watchdog.current = new FocusWatchdog({ goal: prompt, sessionId: persistSession.current });
      void tasteClient()
        .snapshot()
        .then((snap) => snap.graveyard.forEach((g) => watchdog.current?.addGraveyard(g)))
        .catch(() => {});
      const prev = lastPrompt.current;
      if (!prev.text || Date.now() - prev.at >= 600_000 || (prev.text !== prompt && memorySimilarity(prev.text, prompt) < 0.5)) escalation.current = null;
      if (prev.text && Date.now() - prev.at < 10 * 60_000 && (prev.status === "stopped" || prev.status === "error")) {
        if (memorySimilarity(prev.text, prompt) >= 0.5)
          recordCompassSignal({ kind: "repeated-retry", topic: tasteTopic(prompt), sessionId: persistSession.current });
      }
      setRunning(true);
      setStats((x) => ({ ...x, runStartedAt: Date.now() }));
      const t0 = Date.now();
      let endStatus: RunStatus | null = null;
      try {
        const files = atts.filter((a) => a.file);
        // Agent-managed capabilities: auto-install what this task needs
        // (signed, sandbox-scoped, journaled server-side). The user is only
        // prompted when a credential/profile is missing from the vault.
        // Fail-soft and before skill loading, so a just-installed skill is
        // visible to this run's JIT selection.
        const capResult = await autoInstallCapabilities(s, prompt);
        for (const line of capabilityTrajectoryLines(capResult)) {
          add({ kind: "status", tag: line.tag, text: line.text });
        }
        const hints = await connectorRunHints(s);
        const v2 = getSettingsV2();
        const rotation = rotationFromRouting(v2.routing);
        const sid = await ensureSession();
        const deadEnds = await loadGraveyard(sid);
        deadEnds.forEach((g) => watchdog.current?.addGraveyard(g));
        // Live brain: 4-tier context + retrieved memories + JIT skill/MCP plan.
        // The user's max-context-per-turn setting bounds the compiled plan/context.
        const prepared = await prepareBrainRun({
          prompt,
          graveyard: deadEnds.map((e) => `${e.approach}: ${e.reason ?? e.whyKilled ?? "drift"}; ${e.alternative ?? "try a different approach"}`),
          entries: priorEntries,
          ctx: priorCtx,
          attachmentNames: atts.map((a) => a.name),
          attributes: currentPlan.attributes,
          presetId: currentPresetId,
          maxContextTokens: s.maxContextTokens ?? undefined,
          budget: s.maxContextTokens ?? currentPlan.memory.maxContextPerTurn,
          mcpServers: mcpServers({ ...s, mcpCustom: hints.mcpCustom }),
          browserCloud: hints.browserCloud,
          rotation,
          loadMemories: () => brainMemoryClient().list({}),
          loadSkills: () => fetchCustomSkills(s),
          loadLibrary: () => fetchLibraryState(s),
        });
        const plan = prepared.plan;
        // Smart router: classify the task, resolve its tier, build the failover chain.
        const activeProfile = v2.activeProfileId ? v2.profiles[v2.activeProfileId] : null;
        const baselineModel = activeProfile?.model || providerConfig(s).model || null;
        // Producer = model that served the last assistant turn (daemon
        // badge); verifier-classified turns exclude it (step 55).
        const producerModel = [...priorEntries].reverse().find((e) => e.turn?.model)?.turn?.model;
        const excludeRefs = producerModel
          ? Object.values(v2.profiles).filter((p) => p.model === producerModel || (p.models ?? []).includes(producerModel))
              .map((p) => ({ profileId: p.id, model: producerModel }))
          : undefined;
        const brainRoute = resolveBrainRoute(v2, {
          prompt,
          excludeRefs,
          presetId: currentPresetId,
          hasImages: atts.some((a) => a.kind === "image"),
          baselineModel,
          escalationTier: escalation.current?.tier ?? null,
          fileCount: atts.length,
          // Real compiled context size (brain payload used + prompt), not a guess.
          contextTokens: (prepared.brainContext?.used ?? 0) + Math.ceil(prompt.length / 4),
        });
        if (brainRoute.decision) {
          recordRoutingDecision(brainRoute.decision);
          add({ kind: "status", tag: "router", text: routingDecisionLine(brainRoute.decision) });
        }
        // Rotation cursors advance once per turn so round-robin/random actually move.
        const cursorPatch = poolCursorPatch(v2.routing, { main: brainRoute.pool?.cursor, sub: brainRoute.subAgent?.cursor });
        if (cursorPatch) updateRouting(cursorPatch);
        const baselineFree = isFreeModel({ profileId: activeProfile?.id ?? "", model: baselineModel ?? "" }, activeProfile ?? undefined);
        brainRun.current = { role: brainRoute.role, tier: brainRoute.tier, taskKind: brainRoute.taskKind, baselineModel, baselineFree, confidence: brainRoute.decision?.confidence, startSeq, memories: prepared.memories };
        if (!escalation.current || tierRank(brainRoute.tier ?? "standard") > tierRank(escalation.current.tier)) escalation.current = newEscalationState(brainRoute.tier ?? "standard");
        const route = brainRoute.primary
          ? { profileId: brainRoute.primary.profileId, model: brainRoute.primary.model ?? v2.profiles[brainRoute.primary.profileId]?.model ?? "" }
          : resolveProviderRoute(v2, { presetId: currentPresetId, tier: plan.tier.model });
        const providerBody: Record<string, unknown> = { ...providerConfig(s) };
        // The daemon gateway orders candidates (tier assignment heads the chain) and
        // fails over on 429/5xx/timeout before any output streams.
        if (brainRoute.routing) providerBody.routing = brainRoute.routing;
        // Once keys live in the host vault, the browser sends only the profile id.
        if (route && v2.profiles[route.profileId]) {
          providerBody.profileId = route.profileId;
          if (route.model) providerBody.model = route.model;
          providerBody.apiKey = "";
        } else if (activeProfile) {
          providerBody.profileId = activeProfile.id;
          providerBody.apiKey = "";
        }
        const body = {
          prompt,
          sessionId: session.current,
          provider: providerBody,
          runtimePlan: planForTime(plan, { ...getLimits(), minutes: quote?.customize.minutes ?? getLimits().minutes }),
          // A quote already fixes the model, the limits and the price.
          ...(quote ? { quote } : { path: pathForRun(getLimits()) }),
          brainContext: prepared.brainContext,
          focusGraveyard: deadEnds.map((entry) => entry.approach).filter((value) => /^[^:\s]{1,80}:[a-f0-9]{16}$/.test(value)).slice(-100),
          brain: { role: brainRoute.role, taskKind: brainRoute.taskKind, source: brainRoute.source },
          maxContextTokens: plan.memory.maxContextPerTurn,
          browserUseKey: hints.browserUseKey,
          env: { ...hints.env, ...subAgentEnv(brainRoute.subAgent?.ref) },
          mcp: prepared.mcp,
          attachments: await Promise.all(files.map(async (a) => ({ name: a.name, data: await b64(a.file as File) }))),
          agentKeyImportConsent: agentKeyImportConsent(),
          repos: atts.filter((a) => a.kind === "repo").map((a) => a.url),
        };
        // Auto-title from the first prompt while the session still has its default name.
        if (titleRef.current === SESSION_TITLE_DEFAULT) {
          const title = autoTitle(prompt);
          if (title !== SESSION_TITLE_DEFAULT) {
            titleRef.current = title;
            setSessionTitle(title);
            void store().updateSession(sid, { title }).catch(() => {});
          }
        }
        runSeq.current = 0;
        gate.current = new SeqGate(0);
        projector.current = new TrajectoryProjector();
        const detached = await startDetachedRun(s, body, ac.signal);
        if (detached.status === 404 || detached.status === 405) {
          // Pre-Phase-B daemon: fall back to the attached NDJSON stream.
          const r = await runRequest(s, body, ac.signal);
          if (!r.ok) {
            const j = await r.json().catch(() => ({}));
            add({ kind: "error", tag: "error", text: String(j.error ?? r.status), err: true });
            endStatus = "error";
          } else {
            for await (const ev of ndjson(r)) handle(ev);
            endStatus = "completed";
          }
          return;
        }
        if (!detached.ok || !detached.runId) {
          add({ kind: "error", tag: "error", text: detached.error ?? String(detached.status), err: true });
          endStatus = "error";
          return;
        }
        activeRun.current = detached.runId;
        if (sid) {
          await store().startRun(sid, { id: detached.runId, prompt, configSnapshot: { fingerprint: plan.fingerprint, presetId: currentPresetId, route } });
          try {
            localStorage.setItem(ACTIVE_SESSION_KEY, JSON.stringify({ sessionId: sid, runId: detached.runId }));
          } catch {}
        }
        await follow(detached.runId, ac.signal);
        // Reconnect exhaustion or an abort never implies success: finalize only terminal daemon states.
        const st = await daemonRunStatus(s, detached.runId);
        endStatus = mapDaemonStatus(st?.status);
        await finishRun(endStatus, detached.runId);
      } catch (e) {
        if ((e as Error).name === "AbortError") {
          add({ kind: "status", tag: "stopped", text: "" });
          endStatus = "stopped";
        } else {
          add({ kind: "error", tag: "error", text: "daemon unreachable", err: true });
          endStatus = "error";
        }
      } finally {
        // Memory loop: auto-extract + persist after a completed run. Never fails the run.
        if (endStatus === "completed" && brainRun.current) {
          await sleep(0);
          const runEntries = entriesRef.current.filter((e) => e.id > brainRun.current!.startSeq);
          await extractAndPersistMemories(runEntries, brainMemoryClient(), persistSession.current, brainRun.current.memories).catch(() => {});
        }
        // diff-accepted is explicit endorsement only (ActivityLog button);
        // a completed run is never treated as acceptance.
        lastPrompt.current = { text: prompt, at: Date.now(), status: endStatus };
        brainRun.current = null;
        // Ephemeral mode: discard the VM before unlocking the input so the next task starts clean.
        await resetVmAfterTask(endStatus).catch(() => {});
        pending.current.clear();
        setLive([]);
        setRunning(false);
        setStats((x) => ({ ...x, elapsedMs: x.elapsedMs + (Date.now() - t0), runStartedAt: null }));
        abort.current = null;
      }
    },
    [add, addCtx, handle, finishRun, follow, resetVmAfterTask, ensureSession],
  );

  /** Says something to the running task. False when it could not be handed over; the text is then still the caller's. */
  const say = useCallback(async (text: string): Promise<boolean> => {
    const runId = activeRun.current;
    if (!runId) return false;
    const id = crypto.randomUUID();
    const entry = add({ kind: "user", tag: "you", text, aside: true, waiting: id });
    const r = await post(getSettings(), "/runs/" + runId + "/message", { text, id });
    if (r?.ok) return true;
    setEntries((l) => l.filter((e) => e.id !== entry));
    return false;
  }, [add]);

  /** Takes back messages that never reached the agent, so they can start the next task. */
  const takeWaiting = useCallback((): string => {
    const left = entries.filter((e) => e.waiting);
    if (left.length) setEntries((l) => l.filter((e) => !e.waiting));
    return left.map((e) => e.text).join("\n\n");
  }, [entries]);

  const stop = useCallback(() => {
    if (runGoal.current) recordCompassSignal({ kind: "run-canceled", topic: tasteTopic(runGoal.current), sessionId: persistSession.current });
    abort.current?.abort();
    // Stop only the selected run — never a workspace-wide stop that kills lanes.
    if (activeRun.current) void post(getSettings(), "/runs/" + activeRun.current + "/stop");
  }, []);

  /** Records a rollback performed from the UI so it shows in the log with its undo target. */
  const noteRollback = useCallback((rb: RollbackMeta) => {
    add(rollbackEntry(rb as unknown as Record<string, unknown>));
    recordCompassSignal({
      kind: "checkpoint-reverted",
      topic: tasteTopic(runGoal.current) || "workspace changes",
      detail: `${rb.filesRestored} restored, ${rb.filesDeleted} removed`,
      sessionId: persistSession.current,
    });
  }, [add]);

  /** Clears the local conversation view (kept as a helper for switching/reset). */
  const clearView = useCallback(() => {
    session.current = null;
    ledger.current = emptyTrajectory();
    pending.current.clear();
    activeRun.current = null;
    setEntries([]);
    setStats(ZERO);
    setUsed([]);
    setLive([]);
    setCtx([]);
    setMcpStatus([]);
  }, []);

  /** Starts a fresh session; the previous one stays in the history drawer (never orphaned). */
  const reset = useCallback(() => {
    // Detach from any detached run; it keeps running and stays resumable.
    abort.current?.abort();
    void flush().catch(() => {});
    switchAc.current?.abort();
    clearView();
    escalation.current = null;
    persistSession.current = null;
    setSessionId(null);
    titleRef.current = SESSION_TITLE_DEFAULT;
    setSessionTitle(SESSION_TITLE_DEFAULT);
    try {
      localStorage.removeItem(ACTIVE_SESSION_KEY);
    } catch {}
    void ensureSession().catch(() => {});
  }, [clearView, ensureSession, flush]);

  /** Loads a session into the log (and reattaches to a live run), abortable via signal. */
  const hydrate = useCallback(
    async (sid: string, signal: AbortSignal, resumeRun: string | null = null) => {
      const client = store();
      if (signal.aborted) return;
      persistSession.current = sid;
      setSessionId(sid);
      const bundle = await client.loadSession(sid);
      if (signal.aborted) return;
      if (bundle) {
        titleRef.current = bundle.session.title || SESSION_TITLE_DEFAULT;
        setSessionTitle(titleRef.current);
        if (bundle.session.claudeSessionId && /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(bundle.session.claudeSessionId)) session.current = bundle.session.claudeSessionId;
        // Same pure projection as live streaming: identity, daemon timestamps,
        // tool resolution, checkpoints, approvals, computer evidence. No
        // learning side effects run during hydration.
        const projected = projectEvents(bundle.runs, bundle.events, {
          classifyTool: (name, input) => classify(name, input),
        });
        projector.current = projected;
        const history = withPrompts(bundle.runs, projected.entries);
        if (history.length) {
          setEntries(
            history.map((e, i) => ({
              id: i + 1,
              kind: e.kind as EntryKind,
              tag: e.tag,
              text: e.text,
              detail: e.detail,
              err: e.err,
              at: e.at,
              checkpoint: e.checkpoint,
              rollback: e.rollback,
              ...(e.plan?.length ? { plan: e.plan } : {}),
              ...(e.fileEdit ? { fileEdit: e.fileEdit } : {}),
              ...(e.toolLatencyMs !== undefined ? { toolLatencyMs: e.toolLatencyMs } : {}),
              ...(e.settlement ? { settlement: e.settlement } : {}),
              ...(e.aside ? { aside: true } : {}),
              turn: e.turn,
              runId: e.identity.runId,
              seq: e.identity.seq,
              blockIndex: e.identity.blockIndex,
            })),
          );
          seq.current = history.length;
        }
        const usage = projected.usage();
        setStats((x) => ({ ...x, tools: usage.tools, tokens: usage.inputTokens + usage.outputTokens, cost: usage.cost, turns: usage.turns }));
      }
      const run = bundle?.activeRun ?? null;
      if (!run && !resumeRun) return;
      const runId = run?.id ?? resumeRun!;
      // Seed cursors from persisted seqs: contiguous, not max (gaps replay).
      gate.current = new SeqGate(0);
      for (const e of (bundle?.events ?? []).filter((x) => x.runId === runId).sort((a, b) => a.seq - b.seq)) {
        gate.current.accept(e.seq);
      }
      gate.current.markAcked((bundle?.events ?? []).filter((x) => x.runId === runId).map((x) => x.seq));
      runSeq.current = gate.current.contiguous;
      activeRun.current = runId;
      const status = await daemonRunStatus(getSettings(), runId);
      if (signal.aborted) return;
      const reconciled = reconcileTerminal(run?.status, status?.status);
      const mapped = mapDaemonStatus(reconciled.status);
      if (mapped !== "running") {
        // Missing terminal tail (finished while browser closed): replay the
        // gap once before finalizing, so history converges with the daemon.
        if (reconciled.missingTerminalFrame && status) {
          await follow(runId, signal).catch(() => {});
          await flush().catch(() => {});
        }
        await client.setRunStatus(sid, runId, mapped);
        if (isTerminalRunStatus(mapped)) {
          activeRun.current = null;
          try {
            localStorage.removeItem(ACTIVE_SESSION_KEY);
          } catch {}
        }
        return;
      }
      setRunning(true);
      try {
        await follow(runId, signal);
      } finally {
        if (!signal.aborted) {
          setRunning(false);
          const finalStatus = await daemonRunStatus(getSettings(), runId);
          const mappedFinal = mapDaemonStatus(finalStatus?.status);
          await finishRun(mappedFinal, runId);
          await resetVmAfterTask(mappedFinal).catch(() => {});
        }
      }
    },
    [follow, finishRun, resetVmAfterTask, flush],
  );

  /** Opens another persisted session, keeping the current one in history. */
  const switchSession = useCallback(
    async (id: string) => {
      if (id === persistSession.current) return;
      // Switching sessions detaches; it does not stop another execution.
      abort.current?.abort();
      void flush().catch(() => {});
      switchAc.current?.abort();
      const ac = new AbortController();
      switchAc.current = ac;
      clearView();
      try {
        localStorage.removeItem(ACTIVE_SESSION_KEY);
      } catch {}
      await hydrate(id, ac.signal);
    },
    [clearView, hydrate, flush],
  );


  useEffect(() => {
    handleRef.current = handle as unknown as (ev: Record<string, unknown>) => void;
  }, [handle]);

  // Hydrate from persistence and reattach to a still-running detached run (docs/notes/05).
  useEffect(() => {
    let cancelled = false;
    const ac = new AbortController();
    (async () => {
      let sid = initialSessionId ?? null;
      let resumeRun: string | null = null;
      try {
        const saved = JSON.parse(localStorage.getItem(ACTIVE_SESSION_KEY) || "null") as { sessionId: string; runId: string } | null;
        if (!sid && saved) sid = saved.sessionId;
        if (saved && saved.sessionId === sid) resumeRun = saved.runId;
      } catch {}
      if (!sid) sid = await ensureSession();
      if (cancelled || ac.signal.aborted) return;
      await hydrate(sid, ac.signal, resumeRun);
    })().catch(() => {});
    const onHide = () => {
      const sid = persistSession.current;
      if (sid && activeRun.current) {
        const pending = getOutbox().pendingFor(sid, activeRun.current);
        if (pending.length) client_beacon(sid, activeRun.current, pending);
      }
    };
    window.addEventListener("pagehide", onHide);
    // Leave-and-return: tab presence (never pauses work) + finish/approval
    // notifications with cursor catch-up after the tab was closed.
    const stopPresence = startTabPresence(getSettings());
    const stopNotifications = watchNotifications(getSettings(), (note) => {
      // Same toggle as the leave-and-return UI: off means no pop-ups from
      // either system (cursor still advances inside showWebNotification).
      if (showWebNotification(note, { enabled: getSettings().runNotifications })) return;
      if (note.kind === "approval-pending") add({ kind: "status", tag: "approval", text: note.title + (note.body ? ": " + note.body : "") });
      else if (note.kind === "run-paused" || note.kind === "run-resumed") add({ kind: "status", tag: "continuity", text: note.title });
    });
    return () => {
      cancelled = true;
      ac.abort();
      stopPresence();
      stopNotifications();
      window.removeEventListener("pagehide", onHide);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSessionId]);

  const usedSet = useMemo(() => new Set(used), [used]);
  const liveSet = useMemo(() => new Set(live), [live]);

  return { entries, running, stats, sessionId, sessionTitle, used: usedSet, live: liveSet, ctx, mcpStatus, watchdogVerdict, send, say, takeWaiting, stop, reset, switchSession, noteRollback };
}
