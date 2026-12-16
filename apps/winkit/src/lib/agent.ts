"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { classify, mcpServers } from "./catalog";
import { connectorRunHints } from "./connectorsClient";
import { daemonRunStatus, fetchCustomSkills, fetchLibraryState, followRun, getComputeRoute, ndjson, post, runRequest, startDetachedRun, type LibraryState } from "./daemon";
import { shouldResetAfterRun, vmResetRequest } from "./vmPersistence";
import { compileAgentConfig, type CompiledRuntimePlan, type ModelRotationConfig } from "./agentConfigCompiler";
import { getSettingsV2, recordHealth, updateRouting } from "./settingsV2";
import { resolveProviderRoute, routingIsConfigured, type ModelRef, type RoutingHealth, type SettingsV2, type TierRole } from "./providers/router";
import { compilePromptContext, estimateTokens, summarizeTurns, turnsFromEntries, type CompiledContext } from "./contextEngine";
import { emptyTrajectory, reduceTrajectory, trajectoryDelta } from "./trajectory";
import { extractMemoryCandidates, MemoryClient, retrieveMemories, type MemoryRecord } from "./memory";
import { classifyTask, materializePool, poolCursorPatch, poolCursorsFromRouting, recordUsageTurn, roleForPrompt, rotationFromRouting, savingsForTurn, selectPoolModel, subAgentEnv, tierRoute, type RotationStyle, type TaskKind } from "./modelRouter";
import type { McpServerCandidate, SkillCandidate } from "./skillRouter";
import type { SkillDef } from "./skills";
import { WinkitPersistenceClient, type StoredEvent, type StoredSession } from "./storage";
import { autoTitle, SESSION_TITLE_DEFAULT } from "./sessionHistory";
import { getSettings, providerConfig } from "./settings";
import { formatErrorForLog } from "@/lib/errorInfo";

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
  /** Served-model badge for the turn that produced this entry; absent when unknown (older entries). */
  turn?: TurnBadge;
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

/* ───────────── structured multi-context stores (docs/notes/04 §contexts) ─────────────
 * The Contexts panel is a live manager over every context store the agent can
 * receive: short-term memory, long-term memory, conversation history, tool-use
 * history, plus the workspace repos/files/images. Each store is inspectable
 * (what would be sent), routable to one of the daemon's five planes, and can be
 * pinned (forced into the prompt) or pruned (kept readable but never sent).
 * The board is pure and isomorphic so the UI and tests share one interpretation
 * of state, routing and budgets.
 */

export type ContextStoreId = "shortMemory" | "longMemory" | "conversationHistory" | "toolHistory" | "repos" | "files" | "images";
export type ContextPlaneId = "system" | "ltm" | "stm" | "history" | "visual";
export type ContextStoreState = "auto" | "pinned" | "pruned";

export const CONTEXT_STORE_IDS: ContextStoreId[] = ["shortMemory", "longMemory", "conversationHistory", "toolHistory", "repos", "files", "images"];
export const CONTEXT_PLANE_IDS: ContextPlaneId[] = ["system", "ltm", "stm", "history", "visual"];
/** Must mirror CONTEXT_PLANES in public/winkit.mjs (docs/notes/04). */
export const CONTEXT_PLANE_SHARES: Record<ContextPlaneId, number> = { system: 0.08, ltm: 0.1, stm: 0.12, history: 0.45, visual: 0.25 };

export const CONTEXT_STORE_META: Record<ContextStoreId, { label: string; hint: string; color: string; plane: ContextPlaneId; kind?: CtxItem["kind"] }> = {
  shortMemory: { label: "Short-Term Memory", hint: "The rolling working set for the current task", color: "94 234 212", plane: "stm" },
  longMemory: { label: "Long-Term Memory", hint: "Durable cross-session memories retrieved for this turn", color: "167 139 250", plane: "ltm" },
  conversationHistory: { label: "Conversation History", hint: "User and assistant turns kept in the live window", color: "147 197 253", plane: "history" },
  toolHistory: { label: "Tool Use History", hint: "Tool, shell, file, browser and computer results", color: "125 211 252", plane: "history" },
  repos: { label: "Repositories", hint: "Attached repos available to the agent", color: "251 191 36", plane: "system", kind: "repo" },
  files: { label: "Files", hint: "Attached and agent-touched workspace files", color: "125 180 255", plane: "system", kind: "file" },
  images: { label: "Images", hint: "Screenshots and image attachments in the visual ring", color: "253 224 71", plane: "visual", kind: "image" },
};

export type ContextStoreItem = {
  id: string;
  label: string;
  text: string;
  tokens: number;
  pinned?: boolean;
  at?: number;
  /** Backing memory id / workspace path, for inspection and edits. */
  ref?: string;
};

/** Minimal log-entry shape the store board reads (compatible with AgentEntryLike). */
export type ContextStoreEntry = { id: number | string; kind: string; text: string; tag?: string; detail?: string; at?: number };

export type ContextStore = {
  id: ContextStoreId;
  label: string;
  hint: string;
  color: string;
  /** Plane this store is routed to (user override or its default). */
  plane: ContextPlaneId;
  defaultPlane: ContextPlaneId;
  state: ContextStoreState;
  items: ContextStoreItem[];
  count: number;
  tokens: number;
  /** Budget granted by the routed plane (share of the per-turn budget). */
  budget: number;
};

export type ContextStoresView = {
  budget: number;
  stores: ContextStore[];
  totalTokens: number;
  pinned: number;
  pruned: number;
};

/** Persisted per-user store routing/pin choices (localStorage). */
export type ContextStorePrefs = {
  states: Partial<Record<ContextStoreId, ContextStoreState>>;
  planes: Partial<Record<ContextStoreId, ContextPlaneId>>;
};

const isStoreId = (v: unknown): v is ContextStoreId => typeof v === "string" && (CONTEXT_STORE_IDS as readonly string[]).includes(v);
const isPlaneId = (v: unknown): v is ContextPlaneId => typeof v === "string" && (CONTEXT_PLANE_IDS as readonly string[]).includes(v);
const isStoreState = (v: unknown): v is ContextStoreState => v === "auto" || v === "pinned" || v === "pruned";

const safeObject = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/**
 * Defensive read of persisted prefs: unknown store ids, planes and states are
 * dropped so a corrupt localStorage entry can never panic the panel. "auto"
 * and the default plane are represented by absence.
 */
export function normalizeContextStorePrefs(raw: unknown): ContextStorePrefs {
  const src = safeObject(raw);
  const states: ContextStorePrefs["states"] = {};
  const planes: ContextStorePrefs["planes"] = {};
  for (const [id, value] of Object.entries(safeObject(src.states))) {
    if (isStoreId(id) && (value === "pinned" || value === "pruned")) states[id] = value;
  }
  for (const [id, value] of Object.entries(safeObject(src.planes))) {
    if (isStoreId(id) && isPlaneId(value) && value !== CONTEXT_STORE_META[id].plane) planes[id] = value;
  }
  return { states, planes };
}

/** Applies a pin/prune and/or plane change to a pref object (pure). */
export function applyContextStorePref(prefs: ContextStorePrefs, id: ContextStoreId, patch: { state?: ContextStoreState; plane?: ContextPlaneId }): ContextStorePrefs {
  const next = normalizeContextStorePrefs(prefs);
  if (patch.state !== undefined) {
    if (!isStoreState(patch.state)) throw new Error("state must be auto, pinned or pruned");
    if (patch.state === "auto") delete next.states[id];
    else next.states[id] = patch.state;
  }
  if (patch.plane !== undefined) {
    if (!isPlaneId(patch.plane)) throw new Error("unknown context plane");
    if (patch.plane === CONTEXT_STORE_META[id].plane) delete next.planes[id];
    else next.planes[id] = patch.plane;
  }
  return next;
}

const PREFS_KEY = "winkit.contextStores.v1";

/** Reads persisted prefs from localStorage; safe on the server / in tests. */
export function readContextStorePrefs(): ContextStorePrefs {
  if (typeof window === "undefined") return { states: {}, planes: {} };
  try {
    return normalizeContextStorePrefs(JSON.parse(window.localStorage.getItem(PREFS_KEY) || "null"));
  } catch {
    return { states: {}, planes: {} };
  }
}

/** Persists prefs; a storage failure (private mode, quota) is never fatal. */
export function writeContextStorePrefs(prefs: ContextStorePrefs): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(normalizeContextStorePrefs(prefs)));
  } catch (e) { console.warn("[b3:writeContextStorePrefs]", formatErrorForLog(e)); }
}

const CLIP_ITEM_TEXT = 2000;
const clipItem = (text: string) => (text.length > CLIP_ITEM_TEXT ? text.slice(0, CLIP_ITEM_TEXT) + "…" : text);

const isConversationKind = (kind: string) => kind === "user" || kind === "assistant" || kind === "thought" || kind === "thinking";
const isToolKind = (kind: string) => kind === "tool" || kind === "bash" || kind === "file" || kind === "computer" || kind === "browser";

/** The rolling working set: the newest 12 conversational + tool entries. */
const SHORT_TERM_SLICE = 12;
const shortTermSlice = <T extends ContextStoreEntry>(entries: ReadonlyArray<T>): T[] =>
  entries.filter((e) => isConversationKind(e.kind) || isToolKind(e.kind)).slice(-SHORT_TERM_SLICE);

function entryItem(e: ContextStoreEntry, prefix: string): ContextStoreItem | null {
  const text = [e.text, e.detail].filter(Boolean).join("\n").trim();
  if (!text) return null;
  return { id: `${prefix}:${e.id}`, label: e.tag || e.kind, text: clipItem(text), tokens: estimateTokens(text), at: e.at };
}

/**
 * Builds the seven stores from the live inputs. Every item records the tokens it
 * would spend on the routed plane; the store budget mirrors the daemon's 5-plane
 * split so the panel shows the same ceilings the run is compacted against.
 */
export function buildContextStores(input: {
  entries?: ReadonlyArray<ContextStoreEntry>;
  ctx?: ReadonlyArray<CtxItem>;
  memories?: ReadonlyArray<MemoryRecord>;
  budget?: number;
  prefs?: ContextStorePrefs;
}): ContextStoresView {
  const budget = Math.max(1000, Math.round(Number(input.budget) || 0) || 200_000);
  const prefs = normalizeContextStorePrefs(input.prefs);
  const entries = input.entries ?? [];
  const ctx = input.ctx ?? [];
  const memories = input.memories ?? [];

  // Short-term memory is the newest slice of the working conversation + tools;
  // the full stores below keep everything so nothing is hidden from inspection.
  const shortItems = shortTermSlice(entries)
    .map((e) => entryItem(e, "stm"))
    .filter((i): i is ContextStoreItem => !!i);
  const conversationItems = entries
    .filter((e) => isConversationKind(e.kind))
    .map((e) => entryItem(e, "conv"))
    .filter((i): i is ContextStoreItem => !!i);
  const toolItems = entries
    .filter((e) => isToolKind(e.kind))
    .map((e) => entryItem(e, "tool"))
    .filter((i): i is ContextStoreItem => !!i);
  const memoryItems: ContextStoreItem[] = memories
    .filter((m) => !m.supersededAt)
    .map((m) => ({ id: `mem:${m.id}`, label: m.bucket, text: clipItem(m.text), tokens: estimateTokens(m.text), pinned: m.pinned, ref: m.id }));
  const ctxItems = (kind: CtxItem["kind"]) =>
    ctx
      .filter((c) => c.kind === kind)
      .map((c) => ({ id: `ctx:${kind}:${c.id}`, label: c.label, text: `Attached ${kind}: ${c.label}`, tokens: estimateTokens(c.label), at: undefined, ref: c.label }));

  const itemsFor: Record<ContextStoreId, ContextStoreItem[]> = {
    shortMemory: shortItems,
    longMemory: memoryItems,
    conversationHistory: conversationItems,
    toolHistory: toolItems,
    repos: ctxItems("repo"),
    files: ctxItems("file"),
    images: ctxItems("image"),
  };

  const stores = CONTEXT_STORE_IDS.map((id) => {
    const meta = CONTEXT_STORE_META[id];
    const plane = prefs.planes[id] ?? meta.plane;
    const items = itemsFor[id];
    return {
      id,
      label: meta.label,
      hint: meta.hint,
      color: meta.color,
      plane,
      defaultPlane: meta.plane,
      state: prefs.states[id] ?? "auto",
      items,
      count: items.length,
      tokens: items.reduce((n, item) => n + item.tokens, 0),
      budget: Math.max(0, Math.floor(budget * CONTEXT_PLANE_SHARES[plane])),
    } satisfies ContextStore;
  });
  return {
    budget,
    stores,
    totalTokens: stores.reduce((n, s) => n + s.tokens, 0),
    pinned: stores.filter((s) => s.state === "pinned").length,
    pruned: stores.filter((s) => s.state === "pruned").length,
  };
}

/**
 * Applies the store board to the compiler inputs: pruned stores are hard-
 * excluded, pinned ctx stores become protected pinned files, and a pinned
 * long-term store promotes its newest memories to protected rules. Pruning the
 * short-term store drops only the rolling working set, leaving older history
 * that the conversation/tool stores still own. Returns the exact inputs the
 * send path would compile.
 */
export function routeContextStoreInputs<T extends ContextStoreEntry = ContextStoreEntry>(
  input: { entries?: ReadonlyArray<T>; ctx?: ReadonlyArray<CtxItem>; memories?: ReadonlyArray<MemoryRecord> },
  view: ContextStoresView,
): { entries: T[]; ctx: CtxItem[]; memories: MemoryRecord[]; pinnedFiles: string[]; pinnedRules: string[]; excluded: ContextStoreId[] } {
  const state = new Map(view.stores.map((s) => [s.id, s.state]));
  const ctxState = (kind: CtxItem["kind"]) => {
    const id = CONTEXT_STORE_IDS.find((sid) => CONTEXT_STORE_META[sid].kind === kind);
    return id ? state.get(id) ?? "auto" : "auto";
  };
  const prunedKinds = new Set<CtxItem["kind"]>((["repo", "file", "image"] as const).filter((kind) => ctxState(kind) === "pruned"));
  const prunedConv = state.get("conversationHistory") === "pruned";
  const prunedTool = state.get("toolHistory") === "pruned";
  const prunedMemory = state.get("longMemory") === "pruned";
  const prunedShort = state.get("shortMemory") === "pruned";
  const shortIds = prunedShort ? new Set(shortTermSlice(input.entries ?? []).map((e) => e.id)) : null;

  const entries = (input.entries ?? []).filter(
    (e) =>
      !(prunedConv && isConversationKind(e.kind)) &&
      !(prunedTool && isToolKind(e.kind)) &&
      !(shortIds?.has(e.id) ?? false),
  );
  const ctx = (input.ctx ?? []).filter((c) => !prunedKinds.has(c.kind));
  const memories = prunedMemory ? [] : (input.memories ?? []).filter((m) => !m.supersededAt);

  const pinnedFiles = [...new Set(ctx.filter((c) => ctxState(c.kind) === "pinned").map((c) => c.label))];
  const pinnedRules = state.get("longMemory") === "pinned" ? memories.slice(0, 8).map((m) => m.text) : [];
  const excluded = view.stores.filter((s) => s.state === "pruned").map((s) => s.id);
  return { entries: [...entries], ctx: [...ctx], memories: [...memories], pinnedFiles, pinnedRules, excluded };
}

/** Per-plane token load of the store board, for the 5-plane readout. */
export function contextStorePlaneLoad(view: ContextStoresView): Record<ContextPlaneId, { tokens: number; budget: number; stores: ContextStoreId[] }> {
  const out = Object.fromEntries(CONTEXT_PLANE_IDS.map((p) => [p, { tokens: 0, budget: Math.floor(view.budget * CONTEXT_PLANE_SHARES[p]), stores: [] as ContextStoreId[] }])) as Record<ContextPlaneId, { tokens: number; budget: number; stores: ContextStoreId[] }>;
  for (const store of view.stores) {
    out[store.plane].tokens += store.tokens;
    out[store.plane].stores.push(store.id);
  }
  return out;
}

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

/** Minimal replay rendering used when hydrating persisted daemon frames. */
function collectHydrated(ev: Record<string, unknown> | null, out: Omit<Entry, "id">[]) {
  if (!ev || typeof ev !== "object") return;
  if (ev.type === "assistant") {
    const msg = (ev.message ?? {}) as { content?: { type: string; text?: string; thinking?: string; id?: string; name?: string }[] };
    const badge = turnBadgeFromEvent(ev);
    let badgePending = !!badge;
    const turn = () => {
      if (!badgePending || !badge) return undefined;
      badgePending = false;
      return badge;
    };
    for (const b of msg.content ?? []) {
      const mapped = assistantBlockEntry(b);
      if (mapped) out.push({ ...mapped, turn: turn() });
      else if (b.type === "tool_use") {
        const c = classify(b.name ?? "", ((b as { input?: Record<string, unknown> }).input ?? {}) as Record<string, unknown>);
        out.push({ kind: c.kind === "tool" ? "tool" : c.kind, tag: c.tag, text: c.text, turn: turn() });
      }
    }
  } else if (ev.type === "result" && ev.is_error) {
    out.push({ kind: "error", tag: "error", text: oneLine(String(ev.result ?? ev.subtype ?? "failed"), 300), err: true });
  } else if (ev.type === "winkit") {
    if (ev.event === "stderr" && ev.text) out.push({ kind: "error", tag: "error", text: oneLine(String(ev.text), 300), err: true });
    if (ev.event === "loop_nudge") out.push({ kind: "status", tag: "loop guard", text: oneLine(String(ev.text ?? "Stuck loop detected — course-correction nudge sent to the agent."), 300) });
    if (ev.event === "checkpoint") {
      const cp = checkpointEntry(ev);
      if (cp) out.push(cp);
    }
  }
}

function client_beacon(sid: string, runId: string, events: StoredEvent[]) {
  try {
    navigator.sendBeacon?.("/api/sessions/" + encodeURIComponent(sid) + "/events", new Blob([JSON.stringify({ runId, events: events.map((e) => ({ seq: e.seq, kind: e.kind, payload: e.payload })) })], { type: "application/json" }));
  } catch (e) { console.warn("[b3:client_beacon]", formatErrorForLog(e)); }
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
};

export type BrainMemoryStore = Pick<MemoryClient, "list" | "saveMany">;

let sharedMemoryClient: MemoryClient | null = null;
export function brainMemoryClient(): MemoryClient {
  return (sharedMemoryClient ??= new MemoryClient());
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
  budget: number;
  now?: number;
  /** Extra protected rules/files promoted by pinned context stores. */
  pinnedRules?: string[];
  pinnedFiles?: string[];
}): { payload: BrainContextPayload | null; compiled: CompiledContext; retrieved: MemoryRecord[] } {
  const budget = Math.max(1000, Math.min(Math.round(input.budget) || BRAIN_CONTEXT_BUDGET_CAP, BRAIN_CONTEXT_BUDGET_CAP));
  const pinned = input.memories.filter((m) => m.pinned);
  const paths = [...input.ctx.map((c) => c.label), ...(input.attachmentNames ?? []), ...(input.pinnedFiles ?? [])];
  const retrieved = retrieveMemories(input.memories.filter((m) => !m.pinned), { text: input.prompt, paths }, { topK: 8, minScore: 1 });
  const turns = [...turnsFromEntries(input.entries.slice(-160)), { id: "current", role: "user" as const, text: input.prompt }];
  const older = turns.length > 28 ? turns.slice(0, turns.length - 24) : [];
  const compiled = compilePromptContext({
    budget,
    task: input.prompt,
    pinnedRules: [...pinned.map((m) => m.text), ...(input.pinnedRules ?? [])],
    pinnedFiles: [...new Set(paths)].slice(0, 24),
    memories: retrieved,
    turns: older.length ? turns.slice(older.length) : turns,
    summaries: older.length ? [summarizeTurns(older)] : [],
    topK: 8,
    now: input.now,
  });
  const payload = compiled.promptText.trim()
    ? { text: compiled.promptText, budget: compiled.budget, used: compiled.used, memories: retrieved.length + pinned.length, dedupedFiles: compiled.dedupedFiles }
    : null;
  return { payload, compiled, retrieved };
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
  opts: { prompt: string; presetId?: string; hasImages?: boolean; explicit?: ModelRef | null; baselineModel?: string | null },
): BrainRoute {
  const taskKind = classifyTask(opts.prompt);
  const role = roleForPrompt(opts.prompt);
  const baselineModel = opts.baselineModel ?? null;
  const rotation = rotationFromRouting(v2.routing);
  const cursors = poolCursorsFromRouting(v2.routing);
  const mainPool = materializePool(v2, rotation.main);
  const subPool = materializePool(v2, rotation.sub);
  const subPick = subPool.length ? selectPoolModel(subPool, rotation.style, { cursor: cursors.sub, health: v2.health }) : null;
  const subAgent = subPick?.ref ? { ref: subPick.ref, order: subPick.order, cursor: subPick.cursor } : null;
  if (opts.explicit?.profileId) {
    return { role, taskKind, primary: opts.explicit, candidates: [opts.explicit], source: "override", routing: null, baselineModel, rotation: rotation.style, pool: null, subAgent };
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
    return { role, taskKind, primary, candidates: mainPick.order, source: "pool", routing, baselineModel, rotation: rotation.style, pool: { ref: primary, order: mainPick.order, cursor: mainPick.cursor }, subAgent };
  }
  const tier = tierRoute(v2, role, { health: v2.health, hasImages: opts.hasImages });
  if (!tier) return { role, taskKind, primary: null, candidates: [], source: "none", routing: null, baselineModel, rotation: rotation.style, pool: null, subAgent };
  const assigned = !!v2.routing?.tiers?.[role];
  let primary: ModelRef = tier.primary;
  let source: BrainRoute["source"] = assigned ? "tier" : "routing";
  if (!assigned) {
    // No tier assignment: the configured strategy / preset / active profile picks
    // the primary (existing precedence), tierRoute supplies the failover chain.
    const route = resolveProviderRoute(v2, { presetId: opts.presetId, tier: ROLE_TIER[role], hasImages: opts.hasImages });
    if (route) {
      primary = { profileId: route.profileId, model: route.model };
      source = routingIsConfigured(v2.routing) ? "routing" : route.source === "preset" ? "preset" : route.source === "fallback" ? "fallback" : "active";
    }
  }
  const key = (r: ModelRef) => r.profileId + ":" + (r.model ?? "");
  const candidates = [primary, ...tier.candidates.filter((c) => key(c) !== key(primary))];
  const routing = routingIsConfigured(v2.routing)
    ? { ...(v2.routing as unknown as Record<string, unknown>), role, health: v2.health ?? {}, maxAttempts: 5 }
    : { strategy: "fallback", priority: [primary], fallback: candidates.slice(1), agentOverride: null, tiers: {}, role, health: v2.health ?? {}, maxAttempts: 5 };
  return { role, taskKind, primary, candidates, source, routing, baselineModel, rotation: rotation.style, pool: null, subAgent };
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
  /** Context-store pin/prune/route prefs; defaults to the persisted board. */
  storePrefs?: ContextStorePrefs;
  loadMemories: () => Promise<MemoryRecord[]>;
  loadSkills: () => Promise<SkillDef[]>;
  loadLibrary: () => Promise<LibraryState | null>;
}): Promise<PreparedBrainRun> {
  const [memories, customSkills, library] = await Promise.all([
    input.loadMemories().catch(() => [] as MemoryRecord[]),
    input.loadSkills().catch(() => [] as SkillDef[]),
    input.loadLibrary().catch((e) => { console.warn("[b3:loadLibrary]", formatErrorForLog(e)); return null; }),
  ]);
  // Apply the user's context-store board (pin/prune/plane prefs) so the prompt
  // the run receives matches the Contexts panel exactly.
  const board = buildContextStores({ entries: input.entries, ctx: input.ctx, memories, budget: input.budget, prefs: input.storePrefs ?? readContextStorePrefs() });
  const routed = routeContextStoreInputs({ entries: input.entries, ctx: input.ctx, memories }, board);
  const touchedFiles = [...new Set([...routed.ctx.map((c) => c.label), ...(input.attachmentNames ?? []), ...routed.pinnedFiles])];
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
  const { payload } = compileBrainContext({
    prompt: input.prompt,
    entries: routed.entries,
    ctx: routed.ctx,
    attachmentNames: input.attachmentNames,
    memories: routed.memories,
    budget: Math.min(input.budget, plan.memory.maxContextPerTurn),
    pinnedRules: routed.pinnedRules,
    pinnedFiles: routed.pinnedFiles,
  });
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

  const session = useRef<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const seq = useRef(0);
  const pending = useRef(new Map<string, { entry: number; ids: string[]; kind: EntryKind }>());
  const ledger = useRef(emptyTrajectory());
  const persistence = useRef<WinkitPersistenceClient | null>(null);
  const persistSession = useRef<string | null>(null);
  const titleRef = useRef(SESSION_TITLE_DEFAULT);
  const pendingCreate = useRef<Promise<string> | null>(null);
  const switchAc = useRef<AbortController | null>(null);
  const activeRun = useRef<string | null>(null);
  const runSeq = useRef(0);
  const outbox = useRef<StoredEvent[]>([]);
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleRef = useRef<(ev: Record<string, unknown>) => void>(() => {});
  const entriesRef = useRef<Entry[]>([]);
  const ctxRef = useRef<CtxItem[]>([]);
  useEffect(() => { entriesRef.current = entries; }, [entries]);
  useEffect(() => { ctxRef.current = ctx; }, [ctx]);
  // Live-brain state for the in-flight run: router role, savings baseline, memory snapshot.
  const brainRun = useRef<{ role: TierRole; baselineModel: string | null; startSeq: number; memories: MemoryRecord[] } | null>(null);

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

  const handle = useCallback(
    (ev: any) => {
      const isNewMessage = ev?.type === "assistant" && !!ev.message?.id && !ledger.current.messages.has(ev.message.id);
      consume(ev);
      if (ev.type === "system" && ev.subtype === "init") {
        session.current = ev.session_id ?? session.current;
        const m = (ev.mcp_servers ?? []) as { name: string; status: string }[];
        setMcpStatus(m);
        for (const x of m) if (x.status !== "connected") add({ kind: "error", tag: "mcp", text: `${x.name} ${x.status}`, err: true });
        return;
      }
      if (ev.type === "assistant") {
        const msg = ev.message ?? {};
        // Per-turn $ saved: actual served model (daemon stamp) vs the model that
        // would have served without tier routing, at approximate list prices
        // (modelRouter PRICE_TABLE). Recorded once per assistant message.
        const badge = turnBadgeFromEvent(ev);
        if (badge && msg.id && msg.usage && isNewMessage) {
          const u = msg.usage;
          const turn = {
            model: badge.model,
            role: brainRun.current?.role,
            inputTokens: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
            outputTokens: u.output_tokens ?? 0,
            cacheReadTokens: u.cache_read_input_tokens ?? 0,
            cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
          };
          const baseline = brainRun.current?.baselineModel;
          const { saved } = baseline ? savingsForTurn(turn, baseline) : savingsForTurn(turn);
          recordUsageTurn(turn);
          if (saved) setStats((x) => ({ ...x, savedUsd: x.savedUsd + saved }));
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
            const entry = add({ kind: c.kind === "tool" ? "tool" : c.kind, tag: c.tag, text: c.text, turn: turn() });
            pending.current.set(b.id, { entry, ids: c.ids, kind: c.kind });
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
          setEntries((l) => l.map((e) => (e.id === p.entry ? { ...e, detail, err: !!b.is_error } : e)));
        }
        return;
      }
      if (ev.type === "result") {
        session.current = ev.session_id ?? session.current;
        if (ev.is_error) add({ kind: "error", tag: "error", text: oneLine(String(ev.result ?? ev.subtype ?? "failed"), 300), err: true });
        return;
      }
      if (ev.type === "winkit") {
        if (ev.event === "stderr" && ev.text) add({ kind: "error", tag: "error", text: oneLine(String(ev.text), 300), err: true });
        if (ev.event === "checkpoint") {
          const cp = checkpointEntry(ev);
          if (cp) add(cp);
        }
        if (ev.event === "checkpoint-error" && ev.message) add({ kind: "error", tag: "checkpoint", text: oneLine(String(ev.message), 300), err: true });
        if (ev.event === "loop_nudge") add({ kind: "status", tag: "loop guard", text: oneLine(String(ev.text ?? "Stuck loop detected — course-correction nudge sent to the agent."), 300) });
        if (ev.event === "rollback") add(rollbackEntry(ev));
        if (ev.event === "routing_health" && ev.health && typeof ev.health === "object") {
          try { recordHealth({ ...(getSettingsV2().health ?? {}), ...(ev.health as RoutingHealth) }); } catch (e) { console.warn("[b3:site1037]", formatErrorForLog(e)); }
        }
        const lifecycle = lifecycleEntry(ev);
        if (lifecycle) add(lifecycle);
      }
    },
    [add, addCtx, markUsed, consume],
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

  const flush = useCallback(async () => {
    if (flushTimer.current) {
      clearTimeout(flushTimer.current);
      flushTimer.current = null;
    }
    const sid = persistSession.current;
    const runId = activeRun.current;
    if (!sid || !runId || !outbox.current.length) return;
    const batch = outbox.current.splice(0);
    await store().appendEvents(sid, runId, batch, { claudeSessionId: session.current });
  }, []);

  const scheduleFlush = useCallback(() => {
    if (!flushTimer.current) flushTimer.current = setTimeout(() => void flush(), FLUSH_MS);
  }, [flush]);

  /** Journals a daemon frame (which carries a monotonic seq) for persistence. */
  const record = useCallback(
    (ev: Record<string, unknown>) => {
      const seq = typeof ev.seq === "number" ? ev.seq : ++runSeq.current;
      runSeq.current = Math.max(runSeq.current, seq);
      outbox.current.push({ runId: activeRun.current ?? "", seq, kind: String(ev.type ?? "event"), payload: ev });
      scheduleFlush();
    },
    [scheduleFlush],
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
      } catch (e) { console.warn("[b3:site1130]", formatErrorForLog(e)); }
    },
    [flush],
  );

  /** Follows a detached run with replay + exponential backoff reconnects. */
  const follow = useCallback(
    async (runId: string, signal?: AbortSignal) => {
      let attempt = 0;
      for (;;) {
        try {
          for await (const ev of followRun(getSettings(), runId, runSeq.current, signal)) {
            attempt = 0;
            record(ev);
            handleRef.current(ev);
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
    async (prompt: string, atts: Attachment[]) => {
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
      setRunning(true);
      setStats((x) => ({ ...x, runStartedAt: Date.now() }));
      const t0 = Date.now();
      let endStatus: RunStatus | null = null;
      try {
        const files = atts.filter((a) => a.file);
        const hints = await connectorRunHints(s);
        const v2 = getSettingsV2();
        const rotation = rotationFromRouting(v2.routing);
        // Live brain: 4-tier context + retrieved memories + JIT skill/MCP plan.
        // The user's max-context-per-turn setting bounds the compiled plan/context.
        const prepared = await prepareBrainRun({
          prompt,
          entries: priorEntries,
          ctx: priorCtx,
          attachmentNames: atts.map((a) => a.name),
          attributes: currentPlan.attributes,
          presetId: currentPresetId,
          maxContextTokens: s.maxContextTokens ?? undefined,
          budget: s.maxContextTokens ?? currentPlan.memory.maxContextPerTurn,
          mcpServers: mcpServers({ ...s, mcpCustom: hints.mcpCustom }),
          browserCloud: !!hints.browserUseKey,
          rotation,
          loadMemories: () => brainMemoryClient().list({}),
          loadSkills: () => fetchCustomSkills(s),
          loadLibrary: () => fetchLibraryState(s),
        });
        const plan = prepared.plan;
        // Smart router: classify the task, resolve its tier, build the failover chain.
        const activeProfile = v2.activeProfileId ? v2.profiles[v2.activeProfileId] : null;
        const baselineModel = activeProfile?.model || providerConfig(s).model || null;
        const brainRoute = resolveBrainRoute(v2, {
          prompt,
          presetId: currentPresetId,
          hasImages: atts.some((a) => a.kind === "image"),
          baselineModel,
        });
        // Rotation cursors advance once per turn so round-robin/random actually move.
        const cursorPatch = poolCursorPatch(v2.routing, { main: brainRoute.pool?.cursor, sub: brainRoute.subAgent?.cursor });
        if (cursorPatch) updateRouting(cursorPatch);
        brainRun.current = { role: brainRoute.role, baselineModel, startSeq, memories: prepared.memories };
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
          runtimePlan: plan,
          brainContext: prepared.brainContext,
          brain: { role: brainRoute.role, taskKind: brainRoute.taskKind, source: brainRoute.source },
          maxContextTokens: plan.memory.maxContextPerTurn,
          browserUseKey: hints.browserUseKey,
          env: { ...hints.env, ...subAgentEnv(brainRoute.subAgent?.ref) },
          mcp: prepared.mcp,
          attachments: await Promise.all(files.map(async (a) => ({ name: a.name, data: await b64(a.file as File) }))),
          repos: atts.filter((a) => a.kind === "repo").map((a) => a.url),
        };
        const sid = await ensureSession();
        // Auto-title from the first prompt while the session still has its default name.
        if (titleRef.current === SESSION_TITLE_DEFAULT) {
          const title = autoTitle(prompt);
          if (title !== SESSION_TITLE_DEFAULT) {
            titleRef.current = title;
            setSessionTitle(title);
            void store().updateSession(sid, { title }).catch((e) => { console.warn("[b3:site1263]", formatErrorForLog(e)); });
          }
        }
        runSeq.current = 0;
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
          } catch (e) { console.warn("[b3:site1291]", formatErrorForLog(e)); }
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
          await extractAndPersistMemories(runEntries, brainMemoryClient(), persistSession.current, brainRun.current.memories).catch((e) => { console.warn("[b3:site1311]", formatErrorForLog(e)); });
        }
        brainRun.current = null;
        // Ephemeral mode: discard the VM before unlocking the input so the next task starts clean.
        await resetVmAfterTask(endStatus).catch((e) => { console.warn("[b3:site1315]", formatErrorForLog(e)); });
        pending.current.clear();
        setLive([]);
        setRunning(false);
        setStats((x) => ({ ...x, elapsedMs: x.elapsedMs + (Date.now() - t0), runStartedAt: null }));
        abort.current = null;
      }
    },
    [add, addCtx, handle, finishRun, follow, resetVmAfterTask, ensureSession],
  );

  const stop = useCallback(() => {
    abort.current?.abort();
    if (activeRun.current) void post(getSettings(), "/runs/" + activeRun.current + "/stop");
    post(getSettings(), "/run/stop");
  }, []);

  /** Records a rollback performed from the UI so it shows in the log with its undo target. */
  const noteRollback = useCallback((rb: RollbackMeta) => {
    add(rollbackEntry(rb as unknown as Record<string, unknown>));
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
    abort.current?.abort();
    post(getSettings(), "/run/stop");
    switchAc.current?.abort();
    clearView();
    persistSession.current = null;
    setSessionId(null);
    titleRef.current = SESSION_TITLE_DEFAULT;
    setSessionTitle(SESSION_TITLE_DEFAULT);
    try {
      localStorage.removeItem(ACTIVE_SESSION_KEY);
    } catch (e) { console.warn("[b3:site1363]", formatErrorForLog(e)); }
    void ensureSession().catch((e) => { console.warn("[b3:site1364]", formatErrorForLog(e)); });
  }, [clearView, ensureSession]);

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
        if (bundle.session.claudeSessionId) session.current = bundle.session.claudeSessionId;
        const hydrated: Omit<Entry, "id">[] = [];
        for (const e of bundle.events) collectHydrated(e.payload as Record<string, unknown>, hydrated);
        if (hydrated.length) {
          setEntries(hydrated.map((h, i) => ({ ...h, id: i + 1 })));
          seq.current = hydrated.length;
        }
      }
      const run = bundle?.activeRun ?? null;
      if (!run && !resumeRun) return;
      const runId = run?.id ?? resumeRun!;
      const status = await daemonRunStatus(getSettings(), runId);
      if (signal.aborted) return;
      const mapped = mapDaemonStatus(status?.status);
      if (mapped !== "running") {
        // Paused runs hydrate as paused; unknown/unreachable runs are errors, never completed.
        await client.setRunStatus(sid, runId, mapped);
        if (isTerminalRunStatus(mapped)) {
          try {
            localStorage.removeItem(ACTIVE_SESSION_KEY);
          } catch (e) { console.warn("[b3:site1399]", formatErrorForLog(e)); }
        }
        return;
      }
      activeRun.current = runId;
      runSeq.current = (bundle?.events ?? []).filter((e) => e.runId === runId).reduce((m, e) => Math.max(m, e.seq), 0);
      setRunning(true);
      try {
        await follow(runId, signal);
      } finally {
        if (!signal.aborted) {
          setRunning(false);
          const finalStatus = await daemonRunStatus(getSettings(), runId);
          const mappedFinal = mapDaemonStatus(finalStatus?.status);
          await finishRun(mappedFinal, runId);
          await resetVmAfterTask(mappedFinal).catch((e) => { console.warn("[b3:site1414]", formatErrorForLog(e)); });
        }
      }
    },
    [follow, finishRun, resetVmAfterTask],
  );

  /** Opens another persisted session, keeping the current one in history. */
  const switchSession = useCallback(
    async (id: string) => {
      if (id === persistSession.current) return;
      abort.current?.abort();
      post(getSettings(), "/run/stop");
      switchAc.current?.abort();
      const ac = new AbortController();
      switchAc.current = ac;
      clearView();
      try {
        localStorage.removeItem(ACTIVE_SESSION_KEY);
      } catch (e) { console.warn("[b3:site1433]", formatErrorForLog(e)); }
      await hydrate(id, ac.signal);
    },
    [clearView, hydrate],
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
      } catch (e) { console.warn("[b3:site1455]", formatErrorForLog(e)); }
      if (!sid) sid = await ensureSession();
      if (cancelled || ac.signal.aborted) return;
      await hydrate(sid, ac.signal, resumeRun);
    })().catch((e) => { console.warn("[b3:site1459]", formatErrorForLog(e)); });
    const onHide = () => {
      const sid = persistSession.current;
      if (sid && activeRun.current && outbox.current.length) client_beacon(sid, activeRun.current, outbox.current.splice(0));
    };
    window.addEventListener("pagehide", onHide);
    return () => {
      cancelled = true;
      ac.abort();
      window.removeEventListener("pagehide", onHide);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSessionId]);

  const usedSet = useMemo(() => new Set(used), [used]);
  const liveSet = useMemo(() => new Set(live), [live]);

  return { entries, running, stats, sessionId, sessionTitle, used: usedSet, live: liveSet, ctx, mcpStatus, send, stop, reset, switchSession, noteRollback };
}
