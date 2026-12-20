/**
 * Adaptive 4-tier context compiler.
 *
 * Instead of truncating a prompt linearly, the available token budget is
 * compiled into four scored tiers:
 *
 *   1. protected  – pinned user rules, the active task spec, pinned files (never dropped silently)
 *   2. retrieved  – top-K cross-session memories matched by path / keyword / recency
 *   3. compressed – rolling compacted turn summaries + deduplicated file snapshots
 *                   (a superseded read of the same path is dropped, not re-sent)
 *   4. live       – the newest raw turns and tool outputs that still fit
 *
 * `used` never exceeds `budget`, for any budget (including 0) and any input size.
 * The compiler is pure and isomorphic so the same result can be shown in the
 * "Inspect Prompt Context" panel and used on the send path.
 */

import { isActiveMemory, memoryEvidenceClass, memoryPaths, normalizeMemoryText, normalizePath, retrieveMemories, type MemoryRecord, type MemoryScoreParts } from "./memory";
import { buildContextReceipt, type ContextReceipt } from "../../shared/context-receipt.mjs";

export type { ContextReceipt };

/* ───────────── tiers ───────────── */

export type ContextTier = "protected" | "retrieved" | "compressed" | "live";

export const CONTEXT_TIERS: ContextTier[] = ["protected", "retrieved", "compressed", "live"];

export const TIER_META: Record<ContextTier, { label: string; hint: string; color: string }> = {
  protected: { label: "Protected", hint: "Pinned rules, task spec, pinned files", color: "148 163 184" },
  retrieved: { label: "Retrieved", hint: "Cross-session memories matched to this task", color: "167 139 250" },
  compressed: { label: "Compressed", hint: "Rolling summaries + newest file snapshots", color: "253 224 71" },
  live: { label: "Live", hint: "Newest raw turns and tool output", color: "94 234 212" },
};

/** Nominal budget shares; unused capacity rolls forward to the next tier. */
export const DEFAULT_TIER_SHARES: Record<ContextTier, number> = {
  protected: 0.3,
  retrieved: 0.2,
  compressed: 0.25,
  live: 0.25,
};

/* ───────────── context buckets (UI bubbles) ───────────── */

/**
 * The six inspectable context bubbles. Every compiled block belongs to exactly
 * one bucket, so the bubble pane is a 1:1 view of what the agent receives.
 */
export type ContextBucketId = "pinnedFiles" | "rules" | "goals" | "memories" | "workspaceDiff" | "sessionSummary" | "activeWindow";

export const CONTEXT_BUCKET_IDS: ContextBucketId[] = ["pinnedFiles", "rules", "goals", "memories", "workspaceDiff", "sessionSummary", "activeWindow"];

export const CONTEXT_BUCKET_META: Record<ContextBucketId, { label: string; hint: string; color: string }> = {
  pinnedFiles: { label: "Pinned Files", hint: "Files, repos and attachments kept in the protected tier", color: "125 211 252" },
  rules: { label: "Rules", hint: "Pinned rules admitted before anything else", color: "251 191 36" },
  goals: { label: "Goals", hint: "Active goals, subgoals and due commitments", color: "52 211 153" },
  memories: { label: "Memories", hint: "Cross-session memories retrieved for this task", color: "167 139 250" },
  workspaceDiff: { label: "Workspace Diff", hint: "Newest file snapshots; superseded reads pruned", color: "253 224 71" },
  sessionSummary: { label: "Session Summary", hint: "Compacted summaries of older turns", color: "147 197 253" },
  activeWindow: { label: "Active Window", hint: "Task spec and newest raw turns", color: "94 234 212" },
};


/* ───────────── user context controls & profiles ───────────── */

/**
 * Per-context user controls. Every knob changes compilation for real:
 * - enabled=false excludes the bucket (the task itself always stays: it is
 *   the user's current ask, not a context);
 * - weight scales the budget share of the bucket's tier;
 * - pinned buckets pack first inside their tier;
 * - excludedRefs drops individual items by ref (memory id / path / turn id);
 * - editedTexts replaces an item's block text by ref (user edit wins).
 */
export type ContextControl = { enabled?: boolean; weight?: number; pinned?: boolean };
export type ContextControls = {
  buckets?: Partial<Record<ContextBucketId, ContextControl>>;
  excludedRefs?: string[];
  editedTexts?: Record<string, string>;
};

const BUCKET_TIER: Record<ContextBucketId, ContextTier> = {
  pinnedFiles: "protected", rules: "protected", goals: "retrieved", memories: "retrieved",
  workspaceDiff: "compressed", sessionSummary: "compressed", activeWindow: "live",
};

export function normalizeContextControls(raw: unknown): ContextControls {
  const out: ContextControls = { buckets: {}, excludedRefs: [], editedTexts: {} };
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Record<string, unknown>;
  const buckets = (r.buckets && typeof r.buckets === "object" ? r.buckets : {}) as Record<string, unknown>;
  for (const id of CONTEXT_BUCKET_IDS) {
    const c = buckets[id];
    if (!c || typeof c !== "object") continue;
    const cc = c as Record<string, unknown>;
    const weight = Number(cc.weight);
    out.buckets![id] = {
      ...(typeof cc.enabled === "boolean" ? { enabled: cc.enabled } : {}),
      ...(Number.isFinite(weight) && weight > 0 ? { weight: Math.min(4, Math.max(0.1, weight)) } : {}),
      ...(cc.pinned === true ? { pinned: true } : {}),
    };
  }
  if (Array.isArray(r.excludedRefs)) out.excludedRefs = [...new Set(r.excludedRefs.filter((x): x is string => typeof x === "string" && !!x))].slice(0, 500);
  if (r.editedTexts && typeof r.editedTexts === "object") {
    for (const [k, v] of Object.entries(r.editedTexts as Record<string, unknown>)) {
      if (typeof v === "string" && v.trim()) out.editedTexts![k] = v.slice(0, 8000);
    }
  }
  return out;
}

export type ContextProfile = { id: string; label: string; hint: string; controls: ContextControls; topK: number };
export const CONTEXT_PROFILES: ContextProfile[] = [
  { id: "balanced", label: "Balanced", hint: "Default shares, everything on", controls: {}, topK: 8 },
  { id: "coding", label: "Coding", hint: "Files + diff heavy, memories light", topK: 5,
    controls: { buckets: { pinnedFiles: { weight: 1.8, pinned: true }, workspaceDiff: { weight: 1.6 }, memories: { weight: 0.5 }, sessionSummary: { weight: 0.7 } } } },
  { id: "research", label: "Research", hint: "Memories + summaries heavy, diff off", topK: 14,
    controls: { buckets: { memories: { weight: 2 }, sessionSummary: { weight: 1.6 }, workspaceDiff: { enabled: false }, activeWindow: { weight: 0.8 } } } },
  { id: "personal", label: "Personal", hint: "Rules + memories first, files light", topK: 10,
    controls: { buckets: { rules: { weight: 1.6, pinned: true }, goals: { weight: 1.8, pinned: true }, memories: { weight: 1.6 }, pinnedFiles: { weight: 0.5 }, workspaceDiff: { weight: 0.5 } } } },
];
export const contextProfile = (id: string | null | undefined): ContextProfile =>
  CONTEXT_PROFILES.find((p) => p.id === id) ?? CONTEXT_PROFILES[0];

/** Profile controls under user controls (user wins per bucket/field). */
export function mergeContextControls(base: ContextControls, over: ContextControls): ContextControls {
  const buckets: ContextControls["buckets"] = { ...(base.buckets ?? {}) };
  for (const [id, c] of Object.entries(over.buckets ?? {})) buckets[id as ContextBucketId] = { ...buckets[id as ContextBucketId], ...c };
  return normalizeContextControls({
    buckets,
    excludedRefs: [...(base.excludedRefs ?? []), ...(over.excludedRefs ?? [])],
    editedTexts: { ...(base.editedTexts ?? {}), ...(over.editedTexts ?? {}) },
  });
}

const CONTROLS_KEY = "winkit-context-controls-v1";
export function loadContextControls(): { profileId: string; controls: ContextControls } {
  try {
    if (typeof window === "undefined") return { profileId: "balanced", controls: {} };
    const raw = JSON.parse(window.localStorage.getItem(CONTROLS_KEY) ?? "{}") as Record<string, unknown>;
    return { profileId: typeof raw.profileId === "string" ? raw.profileId : "balanced", controls: normalizeContextControls(raw.controls) };
  } catch { return { profileId: "balanced", controls: {} }; }
}
export function saveContextControls(profileId: string, controls: ContextControls): void {
  try {
    if (typeof window !== "undefined") window.localStorage.setItem(CONTROLS_KEY, JSON.stringify({ profileId, controls: normalizeContextControls(controls) }));
  } catch {}
}
/** Effective controls for the send path: profile merged under user overrides. */
export function effectiveContextControls(): { profile: ContextProfile; controls: ContextControls } {
  const { profileId, controls } = loadContextControls();
  const profile = contextProfile(profileId);
  return { profile, controls: mergeContextControls(profile.controls, controls) };
}

/* ───────────── input types ───────────── */

export type PromptTurn = {
  id: string;
  role: "user" | "assistant" | "tool" | "system";
  text: string;
  at?: number;
  toolName?: string;
  /** Set when the turn is a file snapshot: the workspace path it read/wrote. */
  filePath?: string;
};

/** A pinned rule; the optional id lets the UI map it back to its memory record. */
export type PinnedRule = string | { text: string; id?: string };

export type CompileInput = {
  budget: number;
  task?: string;
  pinnedRules?: PinnedRule[];
  pinnedFiles?: Array<string | { path: string; content?: string }>;
  memories?: MemoryRecord[];
  /** Active goals + due commitments (Goals bubble); one item per goal. */
  goals?: Array<{ id: string; title: string; text: string }>;
  turns?: PromptTurn[];
  /** Rolling compacted summaries of older turns (oldest first). */
  summaries?: string[];
  graveyard?: string[];
  topK?: number;
  tierShares?: Partial<Record<ContextTier, number>>;
  /** Injectable token counter (defaults to ~4 chars/token). */
  estimateTokens?: (text: string) => number;
  /** Clock for recency scoring (tests pass a fixed value). */
  now?: number;
  /** User per-context controls (pin/exclude/edit/weight); see ContextControls. */
  controls?: ContextControls;
  /** Memories already retrieved by the caller (retrieval happens exactly once). */
  preRetrieved?: boolean;
  /** Visible user-owned identity docs (USER.md / WINKIT.md); same pin/exclude/budget rules. */
  identityDocs?: Array<{ name: string; text: string }>;
};

/* ───────────── output types ───────────── */

export type ContextBlock = {
  tier: ContextTier;
  /** Which bubble this block belongs to. */
  bucket: ContextBucketId;
  label: string;
  text: string;
  tokens: number;
  /** Backing record (memory id, file path, turn id) for inspection and edits. */
  ref?: string;
  /** True when the block is part of the protected pin set. */
  pinned?: boolean;
};

/** One inspectable item inside a context bubble; exactly one per compiled block. */
export type ContextBucketItem = {
  id: string;
  label: string;
  text: string;
  tokens: number;
  tier: ContextTier;
  ref?: string;
  pinned?: boolean;
};

export type ContextBucket = {
  id: ContextBucketId;
  label: string;
  hint: string;
  color: string;
  count: number;
  tokens: number;
  items: ContextBucketItem[];
};

export type TierReport = {
  tier: ContextTier;
  label: string;
  /** Budget actually granted to this tier (share + rollover). */
  cap: number;
  used: number;
  kept: number;
  trimmed: number;
  dropped: number;
};

export type ContextRetentionPolicy = {
  version: "retention-v1";
  /** Facts/rules that may be retained as protected inputs for this turn. */
  protected: string[];
  /** Items retained as summaries or memories and therefore must be re-derived when stale. */
  rederive: string[];
  /** Volatile active-window items that are never promoted to durable memory by this compiler. */
  volatile: string[];
  instructions: string;
};

export type CompiledContext = {
  budget: number;
  used: number;
  /** Estimated tokens the full input would have needed. */
  requested: number;
  /** True when something did not fit (used is still <= budget). */
  overflow: boolean;
  tiers: TierReport[];
  blocks: ContextBlock[];
  promptText: string;
  /** Explicit retention/rederivation policy for the daemon and inspect panel. */
  retention: ContextRetentionPolicy;
  /** Paths whose older reads were superseded and dropped from the prompt. */
  dedupedFiles: string[];
  droppedTurns: number;
  trimmedTurns: number;
};

/* ───────────── token estimation & fitting ───────────── */

/** Cheap default estimate: ~4 characters per token. */
export function estimateTokens(text: string): number {
  return Math.ceil(String(text ?? "").length / 4);
}

const TRUNCATION_MARKER = "\n…[truncated]";

/**
 * Longest prefix of `text` that fits `maxTokens`, preferring room for an
 * explicit truncation marker. Assumes `estimate` is monotonic in length.
 */
export function fitText(text: string, maxTokens: number, estimate: (text: string) => number = estimateTokens): { text: string; tokens: number; truncated: boolean } {
  if (maxTokens <= 0 || !text) return { text: "", tokens: 0, truncated: !!text };
  if (estimate(text) <= maxTokens) return { text, tokens: estimate(text), truncated: false };

  const longest = (suffix: string) => {
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (estimate(text.slice(0, mid) + suffix) <= maxTokens) lo = mid;
      else hi = mid - 1;
    }
    // Never cut between the UTF-16 halves of a supplementary character.
    return /[\uD800-\uDBFF]/.test(text.charAt(lo - 1)) ? lo - 1 : lo;
  };

  if (estimate(TRUNCATION_MARKER) <= maxTokens) {
    const n = longest(TRUNCATION_MARKER);
    const out = text.slice(0, n) + TRUNCATION_MARKER;
    return { text: out, tokens: estimate(out), truncated: true };
  }
  const n = longest("");
  const out = text.slice(0, n);
  return { text: out, tokens: estimate(out), truncated: true };
}

/* ───────────── file-snapshot dedupe ───────────── */

/**
 * Keeps only the newest snapshot per file path. Turns keep their original
 * order; superseded reads are returned separately so the UI can report them.
 */
export function dedupeFileSnapshots(turns: PromptTurn[]): { kept: PromptTurn[]; dropped: PromptTurn[] } {
  const newest = new Map<string, PromptTurn>();
  for (const turn of turns) if (turn.filePath) newest.set(normalizePath(turn.filePath), turn);
  const freshest = new Set(newest.values());
  const kept: PromptTurn[] = [];
  const dropped: PromptTurn[] = [];
  for (const turn of turns) {
    if (!turn.filePath || freshest.has(turn)) kept.push(turn);
    else dropped.push(turn);
  }
  return { kept, dropped };
}

/* ───────────── helpers ───────────── */

const oneLine = (text: string, max = 140) => {
  const line = String(text ?? "").split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  return line.length > max ? line.slice(0, max) + "…" : line;
};

/** Rolling one-line summary of the given turns, capped at `maxChars`. */
export function summarizeTurns(turns: PromptTurn[], maxChars = 600): string {
  const kept: string[] = [];
  let size = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = turns[i];
    const line = `${t.role}${t.toolName ? `(${t.toolName})` : ""}: ${oneLine(t.text, 120)}`;
    const need = line.length + (kept.length ? 1 : 0);
    if (size + need > maxChars) break;
    kept.push(line);
    size += need;
  }
  return kept.reverse().join("\n");
}

const renderTurn = (turn: PromptTurn) => `${turn.role}${turn.toolName ? ` (${turn.toolName})` : ""}: ${turn.text}`;

const shortPath = (path: string) => {
  const parts = normalizePath(path).split("/").filter(Boolean);
  return parts.slice(-2).join("/") || path;
};

/** Structural slice of an agent log entry, so this module never imports React code. */
export type AgentEntryLike = { id: number | string; kind: string; tag?: string; text: string; detail?: string; err?: boolean; at?: number };

/** Maps the agent's log entries onto compiler turns. */
export function turnsFromEntries(entries: AgentEntryLike[]): PromptTurn[] {
  const out: PromptTurn[] = [];
  for (const entry of entries) {
    const role: PromptTurn["role"] =
      entry.kind === "user"
        ? "user"
        : entry.kind === "assistant" || entry.kind === "thought" || entry.kind === "thinking"
          ? "assistant"
          : entry.kind === "error" || entry.kind === "status" || entry.kind === "checkpoint" || entry.kind === "rollback"
            ? "system"
            : "tool";
    const text = [entry.text, entry.detail].filter(Boolean).join("\n").trim();
    if (!text) continue;
    out.push({
      id: `e${entry.id}`,
      role,
      text,
      at: entry.at,
      toolName: entry.tag,
      filePath: role === "tool" || entry.kind === "file" ? memoryPaths(text)[0] : undefined,
    });
  }
  return out;
}

function normalizedShares(partial?: Partial<Record<ContextTier, number>>): Record<ContextTier, number> {
  const raw = { ...DEFAULT_TIER_SHARES, ...(partial ?? {}) };
  const sum = CONTEXT_TIERS.reduce((n, t) => n + Math.max(0, raw[t]), 0);
  if (sum <= 0) return { ...DEFAULT_TIER_SHARES };
  const out = {} as Record<ContextTier, number>;
  for (const t of CONTEXT_TIERS) out[t] = Math.max(0, raw[t]) / sum;
  return out;
}

/* ───────────── packing ───────────── */

type PackItem = { label: string; text: string; bucket: ContextBucketId; ref?: string; pinned?: boolean };

type Packed = { blocks: ContextBlock[]; used: number; kept: number; trimmed: number; dropped: number };

function packItems(tier: ContextTier, items: PackItem[], cap: number, estimate: (text: string) => number, minPartial: number): Packed {
  const blocks: ContextBlock[] = [];
  let used = 0;
  let kept = 0;
  let trimmed = 0;
  let dropped = 0;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const remaining = cap - used;
    if (remaining <= 0) {
      dropped += items.length - i;
      break;
    }
    const full = estimate(item.text);
    if (full <= remaining) {
      blocks.push({ tier, bucket: item.bucket, label: item.label, text: item.text, tokens: full, ...(item.ref ? { ref: item.ref } : {}), ...(item.pinned ? { pinned: true } : {}) });
      used += full;
      kept++;
      continue;
    }
    const fit = fitText(item.text, remaining, estimate);
    if (fit.tokens > 0 && fit.tokens >= minPartial) {
      blocks.push({ tier, bucket: item.bucket, label: item.label, text: fit.text, tokens: fit.tokens, ...(item.ref ? { ref: item.ref } : {}), ...(item.pinned ? { pinned: true } : {}) });
      used += fit.tokens;
      trimmed++;
      dropped += items.length - i - 1;
    } else {
      dropped += items.length - i;
    }
    break;
  }
  return { blocks, used, kept, trimmed, dropped };
}

const MIN_PARTIAL_TURN = 8;

/** Newest-first packing that preserves the chronological order of what it keeps. */
function packLive(turns: PromptTurn[], cap: number, estimate: (text: string) => number): Packed {
  const kept: Array<{ turn: PromptTurn; text: string; tokens: number }> = [];
  let used = 0;
  let trimmed = 0;
  let dropped = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    const text = renderTurn(turn).trimEnd();
    const remaining = cap - used;
    if (remaining <= 0) {
      dropped = i + 1;
      break;
    }
    const full = estimate(text);
    if (full <= remaining) {
      kept.unshift({ turn, text, tokens: full });
      used += full;
      continue;
    }
    const fit = fitText(text, remaining, estimate);
    if (fit.tokens >= MIN_PARTIAL_TURN) {
      kept.unshift({ turn, text: fit.text, tokens: fit.tokens });
      used += fit.tokens;
      trimmed++;
      dropped = i;
    } else {
      dropped = i + 1;
    }
    break;
  }
  return {
    blocks: kept.map((k) => ({ tier: "live", bucket: "activeWindow", label: k.turn.role + (k.turn.toolName ? ":" + k.turn.toolName : ""), text: k.text, tokens: k.tokens, ref: k.turn.id })),
    used,
    kept: kept.length - (trimmed ? 1 : 0),
    trimmed,
    dropped,
  };
}

/* ───────────── the compiler ───────────── */

/**
 * Compiles a prompt context into the four tiers under a hard token budget.
 * Protected content is admitted first (it may borrow from lower tiers), then
 * retrieved memories, compressed summaries/snapshots, and finally live turns.
 */
export function compilePromptContext(input: CompileInput): CompiledContext {
  const estimate = input.estimateTokens ?? estimateTokens;
  const budget = Math.max(0, Math.floor(Number(input.budget) || 0));
  const turns = input.turns ?? [];
  const controls = normalizeContextControls(input.controls);
  const weightedShares = { ...(input.tierShares ?? {}) } as Partial<Record<ContextTier, number>>;
  for (const id of CONTEXT_BUCKET_IDS) {
    const w = controls.buckets?.[id]?.weight;
    if (w) { const t = BUCKET_TIER[id]; weightedShares[t] = (weightedShares[t] ?? DEFAULT_TIER_SHARES[t]) * w; }
  }
  const shares = normalizedShares(weightedShares);
  const excludedRefs = new Set(controls.excludedRefs ?? []);
  // Exact rendered bytes, not a normalized fingerprint: retain evidence labels.
  const seenBlocks = new Set<string>();
  const priority = (bucket: ContextBucketId) =>
    (controls.buckets?.[bucket]?.pinned ? 10 : 0) + (controls.buckets?.[bucket]?.weight ?? 1);
  const applyControls = (items: PackItem[]): PackItem[] => {
    const kept = items.filter((it) => {
      if (it.label === "task" && it.bucket === "activeWindow") return true; // the ask itself is never a context to exclude
      if (controls.buckets?.[it.bucket]?.enabled === false) return false;
      if (it.ref && excludedRefs.has(it.ref)) return false;
      return true;
    }).map((it) => {
      const edited = it.ref && it.bucket !== "memories" ? controls.editedTexts?.[it.ref] : undefined;
      const text = (typeof edited === "string" ? edited : it.text).trim();
      return { ...it, text, pinned: it.pinned || controls.buckets?.[it.bucket]?.pinned };
    });
    return kept.sort((a, b) => priority(b.bucket) - priority(a.bucket)).filter(({ text }) => {
      if (!text || seenBlocks.has(text)) return false;
      seenBlocks.add(text);
      return true;
    });
  };
  const nominal = (tier: ContextTier) => Math.floor(shares[tier] * budget);

  /* Tier 1: protected (rules and files deduped so the pin set never spends twice) */
  const seenRules = new Set<string>();
  const rules: Array<{ text: string; id?: string }> = [];
  for (const rule of input.pinnedRules ?? []) {
    if (typeof rule !== "string" && rule.id && excludedRefs.has(rule.id)) continue;
    const text = String(typeof rule === "string" ? rule : rule.text ?? "").trim();
    const key = normalizeMemoryText(text);
    if (!text || seenRules.has(key)) continue;
    seenRules.add(key);
    rules.push({ text, ...(typeof rule !== "string" && rule.id ? { id: rule.id } : {}) });
  }
  const seenPaths = new Set<string>();
  const pinnedWithContent = new Set<string>();
  const pinnedFiles: Array<{ label: string; text: string; ref: string }> = [];
  for (const file of input.pinnedFiles ?? []) {
    const path = typeof file === "string" ? file : file.path;
    const key = normalizePath(path);
    if (!key || seenPaths.has(key)) continue;
    seenPaths.add(key);
    if (typeof file !== "string" && file.content) pinnedWithContent.add(key);
    pinnedFiles.push({
      label: shortPath(path),
      text: typeof file === "string" ? `Pinned file: ${path}` : `Pinned file: ${file.path}${file.content ? "\n" + file.content : ""}`,
      ref: key,
    });
  }
  const taskText = (input.task ?? "").trim();
  const ruleItems: PackItem[] = rules.map((rule, i) => ({ label: `rule ${i + 1}`, text: `Rule: ${rule.text}`, bucket: "rules" as const, ...(rule.id ? { ref: rule.id } : {}), pinned: true }));
  const t1Items: PackItem[] = [
    ...ruleItems,
    ...(taskText ? [{ label: "task", text: `Task: ${taskText}`, bucket: "activeWindow" as const }] : []),
    ...[...new Set((input.graveyard ?? []).map((g) => String(g).replace(/\s+/g, " ").trim()).filter(Boolean))].slice(-20).map((g) => ({ label: "failed approach", text: `Avoid failed approach: ${g}`, bucket: "rules" as const })),
    ...pinnedFiles.map((file) => ({ ...file, bucket: "pinnedFiles" as const, pinned: true })),
    ...(input.identityDocs ?? []).filter((d) => d.text?.trim()).map((d) => ({
      label: d.name, text: `${d.name}:\n${d.text.trim()}`, bucket: "rules" as const, ref: `identity:${d.name}`, pinned: true,
    })),
  ];
  const t1Controlled = applyControls(t1Items);
  // Reserve admission for the ask even if a very large pin sorts first.
  const task = t1Controlled.find((it) => it.label === "task" && it.bucket === "activeWindow");
  const need1 = t1Controlled.reduce((n, it) => n + estimate(it.text), 0);
  const cap1 = Math.min(budget, Math.max(nominal("protected"), need1));
  const reserve = task && budget > 2 && t1Controlled.length > 1
    ? Math.min(estimate(task.text), Math.floor(budget / 2)) : 0;
  // Admission order is not wire order. Keep stable pins ahead of the volatile ask.
  const pins = t1Controlled.filter((it) => it !== task);
  const packed1 = packItems("protected", pins, cap1 - reserve, estimate, 1);
  if (task) {
    const ask = packItems("protected", [task], cap1 - packed1.used, estimate, 1);
    packed1.blocks.push(...ask.blocks);
    packed1.used += ask.used;
    packed1.kept += ask.kept;
    packed1.dropped += ask.dropped;
    packed1.trimmed += ask.trimmed;
  }
  let remaining = budget - packed1.used;
  const carry1 = Math.max(0, nominal("protected") - packed1.used);

  /* Tier 2: retrieved memories (pinned rules already sit in tier 1, normalized duplicates pruned) */
  const queryText = [taskText, ...turns.slice(-6).map((t) => t.text)].join("\n").trim();
  const queryPaths = [
    ...new Set([
      ...(input.pinnedFiles ?? []).map((f) => (typeof f === "string" ? f : f.path)),
      ...turns.map((t) => t.filePath).filter((p): p is string => !!p),
    ]),
  ];
  const pinnedRuleKeys = new Set(rules.map((r) => normalizeMemoryText(r.text)));
  const pinnedRuleIds = new Set(rules.map((r) => r.id).filter((id): id is string => !!id));
  // Normalize each memory once: the pin filter and the dedupe below both need the key.
  const memoryKeys = new Map((input.memories ?? []).map((m) => [m.id, normalizeMemoryText(m.text)]));
  const keyOf = (m: MemoryRecord) => memoryKeys.get(m.id) ?? normalizeMemoryText(m.text);
  const seenMemories = new Set<string>();
  const candidates = (input.memories ?? []).filter((m) => isActiveMemory(m) && !excludedRefs.has(m.id) && !pinnedRuleIds.has(m.id) && !pinnedRuleKeys.has(keyOf(m)));
  const topMemories = (input.preRetrieved
    ? candidates.slice(0, Math.max(0, input.topK ?? 8))
    : retrieveMemories(candidates, { text: queryText, paths: queryPaths, now: input.now ?? 0 }, { topK: input.topK ?? 8 })
  ).filter((m) => {
    const key = keyOf(m);
    if (seenMemories.has(key)) return false;
    seenMemories.add(key);
    return true;
  });
  const goalItems: PackItem[] = (input.goals ?? []).slice(0, 18).map((g) => ({ label: `goal: ${g.title}`.slice(0, 80), text: g.text, bucket: "goals" as const, ref: g.id }));
  const memoryItems: PackItem[] = topMemories.map((m) => {
    const stale = "scoreParts" in m && (m.scoreParts as MemoryScoreParts).evidence < 0.6 ? ", stale — verify before relying on it" : "";
    const label = m.source === "auto:taste" ? "latent preference, inferred"
      : memoryEvidenceClass(m) === "inferred" ? `${m.bucket}, inferred${stale}` : m.bucket;
    const edit = controls.editedTexts?.[m.id];
    return { label: m.bucket, text: `- [${label}] ${typeof edit === "string" ? edit : m.text}`, bucket: "memories", ref: m.id };
  });
  const t2Items: PackItem[] = [...goalItems, ...memoryItems];
  const cap2 = Math.min(remaining, nominal("retrieved") + carry1);
  const t2Controlled = applyControls(t2Items);
  const packed2 = packItems("retrieved", t2Controlled, cap2, estimate, MIN_PARTIAL_TURN);
  remaining -= packed2.used;
  const carry2 = Math.max(0, nominal("retrieved") + carry1 - packed2.used);

  /* Tier 3: compressed summaries + deduplicated file snapshots */
  const { kept: freshFiles, dropped: staleFiles } = dedupeFileSnapshots(turns.filter((t) => !!t.filePath && !excludedRefs.has(t.id)));
  const dedupedFiles = [...new Set(staleFiles.map((t) => normalizePath(t.filePath as string)))];
  const summaries = [...new Set((input.summaries ?? []).map((s) => String(s).trim()).filter(Boolean))];
  // A summary marks a phase boundary. Carry forward only explicit paths and
  // selected rules; never promote chat assertions to verified facts.
  // Do not echo the task, excluded files, or inferred memories via another bucket.
  const phaseHandoff = summaries.length && taskText ? "Prior discussion is unverified; follow the current task and rules." : "";
  const t3Items: PackItem[] = [
    ...(phaseHandoff ? [{ label: "phase handoff", text: `Fresh-slate handoff:\n${phaseHandoff}`, bucket: "sessionSummary" as const, ref: "phase-handoff" }] : []),
    ...summaries.map((s, i) => ({ label: `summary ${i + 1}`, text: `Summary: ${s}`, bucket: "sessionSummary" as const, ref: `summary:${i + 1}` })).reverse(),
    ...freshFiles
      // A pinned file already carries its content in tier 1; don't spend compressed budget twice.
      .filter((t) => !pinnedWithContent.has(normalizePath(t.filePath as string)))
      .map((t) => ({ label: `file ${shortPath(t.filePath as string)}`, text: `File ${t.filePath} (latest):\n${t.text}`, bucket: "workspaceDiff" as const, ref: normalizePath(t.filePath as string) }))
      .reverse(),
  ];
  const cap3 = Math.min(remaining, nominal("compressed") + carry2);
  const t3Controlled = applyControls(t3Items);
  const packed3 = packItems("compressed", t3Controlled, cap3, estimate, MIN_PARTIAL_TURN);
  remaining -= packed3.used;

  /* Tier 4: live turns (file snapshots already live in tier 3) */
  const history = controls.buckets?.activeWindow?.enabled === false ? [] :
    turns.filter((t) => !t.filePath && !excludedRefs.has(t.id))
      .map((t) => typeof controls.editedTexts?.[t.id] === "string" ? { ...t, text: controls.editedTexts[t.id] } : t);
  // Collapse repeated scaffolding and consecutive identical tool observations
  // only. Never merge user/assistant actions or alter the source trajectory.
  const liveTurns: PromptTurn[] = [];
  for (const turn of history) {
    if (turn.role === "system") {
      if (seenBlocks.has(renderTurn(turn))) continue;
      seenBlocks.add(renderTurn(turn));
    }
    const prev = liveTurns.at(-1);
    if (turn.role === "tool" && prev?.role === "tool" && prev.toolName === turn.toolName && prev.text === turn.text) liveTurns.pop();
    liveTurns.push(turn);
  }
  const cap4 = remaining;
  const packed4 = packLive(liveTurns, cap4, estimate);

  const blocks = [...packed1.blocks, ...packed2.blocks, ...packed3.blocks, ...packed4.blocks];
  // Block separators are prompt tokens too: trim/drop trailing blocks until
  // the joined promptText itself fits the budget, not just the block sum.
  const separatorAdjust = new Map<ContextTier, { trimmed: number; dropped: number }>();
  const bumpAdjust = (tier: ContextTier, kind: "trimmed" | "dropped") => {
    const a = separatorAdjust.get(tier) ?? { trimmed: 0, dropped: 0 };
    a[kind]++;
    separatorAdjust.set(tier, a);
  };
  while (blocks.length && estimate(blocks.map((b) => b.text).join("\n\n")) > budget) {
    // Pay separator overhead from the lowest-priority block, oldest live first.
    const rank = (b: ContextBlock) => (b.tier === "protected" ? 100 : 0) + (b.label === "task" ? 20 : 0) + priority(b.bucket);
    let index = blocks.length - 1;
    for (let i = index - 1; i >= 0; i--) {
      if (rank(blocks[i]) < rank(blocks[index]) || (blocks[i].tier === "live" && rank(blocks[i]) === rank(blocks[index]))) index = i;
    }
    const last = blocks[index];
    const over = estimate(blocks.map((b) => b.text).join("\n\n")) - budget;
    const fit = fitText(last.text, Math.max(0, last.tokens - over), estimate);
    if (fit.tokens > 0 && fit.tokens < last.tokens) {
      last.text = fit.text;
      last.tokens = fit.tokens;
      bumpAdjust(last.tier, "trimmed");
    } else {
      blocks.splice(index, 1);
      bumpAdjust(last.tier, "dropped");
    }
  }
  // Match daemon boundary normalization, including unmarked tiny truncations.
  const tail = blocks.at(-1);
  if (tail) {
    tail.text = tail.text.trimEnd();
    tail.tokens = estimate(tail.text);
  }
  const used = blocks.reduce((n, b) => n + b.tokens, 0);
  const tierUsed = (tier: ContextTier) => blocks.filter((b) => b.tier === tier).reduce((n, b) => n + b.tokens, 0);
  // Trim/drop counts are recalculated after separator fitting, not before.
  const tierReport = (tier: ContextTier, cap: number, packed: Packed): TierReport => {
    const adj = separatorAdjust.get(tier) ?? { trimmed: 0, dropped: 0 };
    const keptBlocks = blocks.filter((b) => b.tier === tier).length;
    return {
      tier, label: TIER_META[tier].label, cap, used: tierUsed(tier),
      kept: Math.max(0, keptBlocks - packed.trimmed - adj.trimmed),
      trimmed: Math.min(keptBlocks, packed.trimmed + adj.trimmed),
      dropped: packed.dropped + adj.dropped,
    };
  };
  const tiers: TierReport[] = [
    tierReport("protected", cap1, packed1),
    tierReport("retrieved", cap2, packed2),
    tierReport("compressed", cap3, packed3),
    tierReport("live", cap4, packed4),
  ];

  const requested =
    t1Controlled.reduce((n, it) => n + estimate(it.text), 0) +
    t2Controlled.reduce((n, it) => n + estimate(it.text), 0) +
    t3Controlled.reduce((n, it) => n + estimate(it.text), 0) +
    liveTurns.reduce((n, t) => n + estimate(renderTurn(t)), 0);

  const promptText = blocks.map((b) => b.text).join("\n\n");
  const retention: ContextRetentionPolicy = {
    version: "retention-v1",
    protected: blocks.filter((b) => b.tier === "protected").map((b) => b.ref || b.label).slice(0, 120),
    rederive: blocks.filter((b) => b.tier === "retrieved" || b.tier === "compressed").map((b) => b.ref || b.label).slice(0, 160),
    volatile: blocks.filter((b) => b.tier === "live").map((b) => b.ref || b.label).slice(0, 160),
    instructions: "Protected rules and pinned files may be retained for this turn. Retrieved memories, summaries and workspace snapshots are evidence, not facts: re-derive or verify them when stale. Live turns are volatile and are never promoted by this compiler without an explicit memory write.",
  };
  return {
    budget,
    used,
    requested,
    overflow: requested > budget,
    tiers,
    blocks,
    promptText,
    retention,
    dedupedFiles,
    droppedTurns: packed4.dropped + (separatorAdjust.get("live")?.dropped ?? 0),
    trimmedTurns: tiers[3].trimmed,
  };
}

/* ───────────── bucket view (UI bubbles) ───────────── */

/**
 * Groups the compiled prompt blocks into the inspectable bubbles.
 * The mapping is exactly 1:1 with `compiled.blocks`, so a bubble never shows
 * something the running agent would not receive and never hides something it would.
 */
export function contextBuckets(compiled: CompiledContext): ContextBucket[] {
  const grouped = new Map<ContextBucketId, ContextBucketItem[]>();
  for (const id of CONTEXT_BUCKET_IDS) grouped.set(id, []);
  compiled.blocks.forEach((block, index) => {
    const items = grouped.get(block.bucket);
    if (!items) return;
    items.push({
      id: `${block.bucket}:${block.ref ?? block.label}:${index}`,
      label: block.label,
      text: block.text,
      tokens: block.tokens,
      tier: block.tier,
      ...(block.ref ? { ref: block.ref } : {}),
      ...(block.pinned ? { pinned: true } : {}),
    });
  });
  return CONTEXT_BUCKET_IDS.map((id) => {
    const items = grouped.get(id) ?? [];
    return {
      id,
      ...CONTEXT_BUCKET_META[id],
      count: items.length,
      tokens: items.reduce((n, item) => n + item.tokens, 0),
      items,
    };
  });
}

/**
 * Legacy string handoff (origin main): phase-boundary packet with only
 * supplied verified facts, never raw conversation, hard-capped by chars.
 * buildHandoffPacket below is the structured core; this adapter keeps the
 * exact section labels/maxChars contract /api/taste/handoff and the
 * in-compiler phase handoff rely on.
 */
export function freshSlateHandoff(input: { goal: string; facts?: string[]; paths?: string[]; tasteRules?: string[]; graveyard?: string[]; maxChars?: number }): string {
  const cap = Number.isFinite(input.maxChars) ? Math.max(0, Math.floor(input.maxChars as number)) : 2400;
  const clean = (values: string[]) => [...new Set(values.map((v) => String(v).replace(/\s+/g, " ").trim()).filter(Boolean))];
  const sections: [string, string[]][] = [
    ["Goal", clean([input.goal])], ["Avoid failed approaches", clean(input.graveyard ?? [])],
    ["Verified facts", clean(input.facts ?? [])], ["Active paths", clean((input.paths ?? []).map(normalizePath))],
    ["Taste rules", clean(input.tasteRules ?? [])],
  ];
  let result = "";
  for (const [label, values] of sections) {
    for (const value of values) {
      const prefix = `${result ? "\n" : ""}${label}: `;
      const available = cap - result.length - prefix.length;
      if (available <= 0) continue;
      const clipped = value.slice(0, Math.min(300, available));
      result += prefix + clipped;
    }
  }
  return result;
}

/* ───────────── context gravity breaker: fresh-slate handoff ───────────── */

/**
 * Long sessions calcify: stale turns, superseded reads and sunk-cost
 * reasoning exert "context gravity" on every new prompt. The gravity
 * breaker distills a fresh-slate handoff packet — verified facts, active
 * file paths, taste rules, graveyard constraints — that the existing
 * compiler consumes directly (protected rules + compressed summary +
 * pinned paths), so a phase boundary can restart lean without losing
 * what was actually proven.
 */

export type HandoffTrigger = "token-pressure" | "phase-change" | "watchdog-pivot" | "manual" | "none";

export function shouldHandoff(input: {
  usedTokens?: number;
  budget?: number;
  turnCount?: number;
  phaseChanged?: boolean;
  verdict?: string | null;
  manual?: boolean;
  /** Fraction of budget at which token pressure triggers (default 0.8). */
  thresholdPct?: number;
}): { handoff: boolean; trigger: HandoffTrigger; reason: string } {
  if (input.manual) return { handoff: true, trigger: "manual", reason: "manual clean-context handoff requested" };
  if (input.verdict === "PIVOT" || input.verdict === "ESCALATE_TO_USER")
    return { handoff: true, trigger: "watchdog-pivot", reason: `watchdog verdict ${input.verdict}: restart from verified facts only` };
  if (input.phaseChanged) return { handoff: true, trigger: "phase-change", reason: "phase boundary: distill before the next phase calcifies" };
  const budget = Number(input.budget) || 0;
  const used = Number(input.usedTokens) || 0;
  const threshold = Math.min(1, Math.max(0.1, input.thresholdPct ?? 0.8));
  if (budget > 0 && used >= budget * threshold)
    return { handoff: true, trigger: "token-pressure", reason: `context at ${Math.round((used / budget) * 100)}% of budget` };
  return { handoff: false, trigger: "none", reason: "context is still lean" };
}

export type HandoffInput = {
  goal: string;
  turns?: PromptTurn[];
  summaries?: string[];
  /** Pre-verified facts (checkpoint results, passing tests, decisions). */
  facts?: string[];
  memories?: MemoryRecord[];
  /** Steering taste rule texts. */
  tasteRules?: string[];
  /** Graveyard constraints ("do not repeat …" lines or raw approach summaries). */
  graveyard?: string[];
  activePaths?: string[];
  /** Token budget for the packet itself (default 1200). */
  budget?: number;
  estimateTokens?: (text: string) => number;
};

export type HandoffPacket = {
  goal: string;
  verifiedFacts: string[];
  activePaths: string[];
  tasteRules: string[];
  constraints: string[];
  /** Rendered packet text (the compressed summary the compiler carries). */
  text: string;
  tokens: number;
  /** Estimated tokens of the raw turns/summaries this packet replaces. */
  replacedTokens: number;
  droppedTurns: number;
  /** Ready to hand to compilePromptContext for the fresh-slate session. */
  compileInput: CompileInput;
};

const FACT_LINE = /\b(pass(ed|ing)?|verified|checkpoint|restored|fixed|root cause|decision|shipped|merged|green|✓)\b/i;

function verifiedFactsFrom(input: HandoffInput): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const line = oneLine(String(raw ?? ""), 200);
    const key = normalizeMemoryText(line);
    if (!line || line.length < 8 || seen.has(key)) return;
    seen.add(key);
    out.push(line);
  };
  for (const fact of input.facts ?? []) push(fact);
  for (const summary of input.summaries ?? []) for (const line of String(summary).split("\n")) if (FACT_LINE.test(line)) push(line);
  for (const turn of input.turns ?? []) {
    if (turn.role === "system" || FACT_LINE.test(turn.text)) push(turn.text);
  }
  for (const memory of input.memories ?? []) if (memory.pinned) push(memory.text);
  return out.slice(0, 24);
}

/**
 * Builds the fresh-slate handoff packet. Sections are capped and deduped;
 * the rendered text is fitted to `budget` (constraints and taste rules are
 * never trimmed first — facts yield). `compileInput` plugs straight into
 * compilePromptContext: taste rules + constraints ride the protected tier,
 * the packet rides compressed, active paths are pinned.
 */
export function buildHandoffPacket(input: HandoffInput): HandoffPacket {
  const estimate = input.estimateTokens ?? estimateTokens;
  const budget = Math.max(200, Math.floor(Number(input.budget) || 1200));
  const turns = input.turns ?? [];
  const replacedTokens =
    turns.reduce((n, t) => n + estimate(renderTurn(t)), 0) +
    (input.summaries ?? []).reduce((n, s) => n + estimate(String(s)), 0);

  const activePaths = [
    ...new Set([
      ...(input.activePaths ?? []),
      ...turns.map((t) => t.filePath).filter((p): p is string => !!p),
      ...(input.memories ?? []).flatMap((m) => m.paths ?? []),
    ].map(normalizePath).filter(Boolean)),
  ].slice(0, 24);

  const tasteRules = [...new Set((input.tasteRules ?? []).map((r) => oneLine(r, 240)).filter(Boolean))].slice(0, 8);
  const constraints = [...new Set((input.graveyard ?? []).map((g) => {
    const line = oneLine(g, 220);
    return /^do not repeat/i.test(line) ? line : `Do not repeat: ${line}`;
  }).filter((g) => g.length > 15))].slice(0, 8);

  let verifiedFacts = verifiedFactsFrom(input);
  const render = (facts: string[]) =>
    [
      `Goal: ${oneLine(input.goal, 240) || "(unspecified)"}`,
      ...(facts.length ? ["Verified facts:", ...facts.map((f) => `- ${f}`)] : []),
      ...(activePaths.length ? [`Active paths: ${activePaths.join(", ")}`] : []),
      ...(tasteRules.length ? ["Taste rules:", ...tasteRules.map((r) => `- ${r}`)] : []),
      ...(constraints.length ? ["Constraints (graveyard):", ...constraints.map((c) => `- ${c}`)] : []),
      "Fresh slate: trust verified facts above; re-derive anything else instead of assuming it.",
    ].join("\n");

  let text = render(verifiedFacts);
  // Facts yield first; goal/taste/constraints are the last to go.
  while (estimate(text) > budget && verifiedFacts.length > 1) {
    verifiedFacts = verifiedFacts.slice(0, -1);
    text = render(verifiedFacts);
  }
  if (estimate(text) > budget) text = fitText(text, budget, estimate).text;

  return {
    goal: input.goal,
    verifiedFacts,
    activePaths,
    tasteRules,
    constraints,
    text,
    tokens: estimate(text),
    replacedTokens,
    droppedTurns: turns.length,
    compileInput: {
      budget: Math.max(budget * 4, 4000),
      task: input.goal,
      pinnedRules: [...tasteRules, ...constraints],
      pinnedFiles: activePaths,
      summaries: [text],
      turns: [],
    },
  };
}

/* ───────────── 1:1 identity proof + context diff ───────────── */

/**
 * Verifies the bubble↔prompt identity: promptText is exactly the blocks
 * joined by separators, bubble items are exactly the blocks (multiset),
 * token sums agree, and the joined prompt fits the budget. Returns
 * violations (empty = perfect 1:1). Used by property tests and the UI
 * honesty badge.
 */
export function verifyContextIdentity(compiled: CompiledContext, estimate: (t: string) => number = estimateTokens): string[] {
  const violations: string[] = [];
  const joined = compiled.blocks.map((b) => b.text).join("\n\n");
  if (joined !== compiled.promptText) violations.push("promptText is not exactly the joined blocks");
  if (estimate(compiled.promptText) > compiled.budget) violations.push("promptText exceeds budget");
  const blockSum = compiled.blocks.reduce((n, b) => n + b.tokens, 0);
  if (blockSum !== compiled.used) violations.push(`used ${compiled.used} != block token sum ${blockSum}`);
  const buckets = contextBuckets(compiled);
  const items = buckets.flatMap((b) => b.items);
  if (items.length !== compiled.blocks.length) violations.push("bubble item count != block count");
  if (buckets.reduce((n, b) => n + b.tokens, 0) !== compiled.used) violations.push("bubble token sum != used");
  const key = (t: string, tok: number, tier: string) => `${tier}\u0000${tok}\u0000${t}`;
  const counts = new Map<string, number>();
  for (const b of compiled.blocks) counts.set(key(b.text, b.tokens, b.tier), (counts.get(key(b.text, b.tokens, b.tier)) ?? 0) + 1);
  for (const it of items) {
    const k = key(it.text, it.tokens, it.tier);
    const n = counts.get(k) ?? 0;
    if (n <= 0) violations.push(`bubble item has no matching block: ${it.label}`);
    else counts.set(k, n - 1);
  }
  for (const [k, n] of counts) if (n > 0) violations.push(`block missing from bubbles: ${k.split("\u0000")[2]?.slice(0, 60)}`);
  for (const b of compiled.blocks) if (estimate(b.text) !== b.tokens && !b.text.endsWith("…[truncated]")) {
    // Trimmed blocks keep their fitted token count; only flag wild drift.
    if (Math.abs(estimate(b.text) - b.tokens) > 2) violations.push(`block token count drift: ${b.label}`);
  }
  return violations;
}

export type ContextDiffEntry = { bucket: ContextBucketId; label: string; ref?: string; tokens: number; reason: string };
export type ContextDiff = {
  added: ContextDiffEntry[]; removed: ContextDiffEntry[]; changed: ContextDiffEntry[];
  tokenDelta: number; bucketDeltas: Record<ContextBucketId, number>;
  summary: string;
};

const REASON: Record<ContextBucketId, string> = {
  pinnedFiles: "pinned file set changed", rules: "rule/pin/taste/graveyard changed",
  goals: "goal/commitment state changed", memories: "memory retrieval changed for this prompt", workspaceDiff: "newer file snapshot superseded",
  sessionSummary: "compaction/summary changed", activeWindow: "conversation window moved",
};

/** What changed between two compilations and why (by bucket semantics). */
export function diffCompiledContext(prev: CompiledContext | null, next: CompiledContext): ContextDiff {
  const bucketDeltas = Object.fromEntries(CONTEXT_BUCKET_IDS.map((id) => [id, 0])) as Record<ContextBucketId, number>;
  if (!prev) {
    for (const b of next.blocks) bucketDeltas[b.bucket] += b.tokens;
    return { added: next.blocks.map((b) => ({ bucket: b.bucket, label: b.label, ref: b.ref, tokens: b.tokens, reason: "first compilation" })),
      removed: [], changed: [], tokenDelta: next.used, bucketDeltas, summary: `first compilation · ${next.blocks.length} blocks · ${next.used} tok` };
  }
  const idOf = (b: ContextBlock) => `${b.bucket}\u0000${b.ref ?? b.label}`;
  const prevMap = new Map(prev.blocks.map((b) => [idOf(b), b]));
  const nextMap = new Map(next.blocks.map((b) => [idOf(b), b]));
  const added: ContextDiffEntry[] = [], removed: ContextDiffEntry[] = [], changed: ContextDiffEntry[] = [];
  for (const [id, b] of nextMap) {
    const old = prevMap.get(id);
    if (!old) added.push({ bucket: b.bucket, label: b.label, ref: b.ref, tokens: b.tokens, reason: REASON[b.bucket] });
    else if (old.text !== b.text) changed.push({ bucket: b.bucket, label: b.label, ref: b.ref, tokens: b.tokens - old.tokens, reason: REASON[b.bucket] });
  }
  for (const [id, b] of prevMap) if (!nextMap.has(id)) removed.push({ bucket: b.bucket, label: b.label, ref: b.ref, tokens: -b.tokens, reason: REASON[b.bucket] });
  for (const id of CONTEXT_BUCKET_IDS) {
    bucketDeltas[id] = next.blocks.filter((b) => b.bucket === id).reduce((n, b) => n + b.tokens, 0)
      - prev.blocks.filter((b) => b.bucket === id).reduce((n, b) => n + b.tokens, 0);
  }
  const tokenDelta = next.used - prev.used;
  const summary = !added.length && !removed.length && !changed.length
    ? "no context change"
    : `+${added.length} added · −${removed.length} removed · ${changed.length} changed · ${tokenDelta >= 0 ? "+" : ""}${tokenDelta} tok`;
  return { added, removed, changed, tokenDelta, bucketDeltas, summary };
}

/* ───────────── context receipts + identity docs (W07) ───────────── */

/** Compiled-stage receipt for one compilation: metadata only, no bodies. */
export function receiptForCompiled(
  compiled: CompiledContext,
  opts: { runId?: string | null; requestId?: string | null } = {},
): ContextReceipt {
  return buildContextReceipt({
    runId: opts.runId ?? null,
    requestId: opts.requestId ?? null,
    stage: "compiled",
    text: compiled.promptText,
    blocks: compiled.blocks.map((b) => ({
      id: `${b.bucket}:${b.ref ?? b.label}`,
      bucket: b.bucket,
      source: b.ref ?? b.label,
      text: b.text,
      estimatedTokens: b.tokens,
      disposition: b.text.endsWith("…[truncated]") ? "trimmed" : "included",
      ...(b.text.endsWith("…[truncated]") ? { reason: "budget fit" } : {}),
    })),
  });
}

export const IDENTITY_DOC_NAMES = ["USER.md", "WINKIT.md"] as const;
const identityKey = (name: string) => `winkit.identity.${name}`;

/** Visible, user-editable identity docs. No hidden personality prompt: empty = absent. */
export function loadIdentityDocs(): Array<{ name: string; text: string }> {
  if (typeof localStorage === "undefined") return [];
  return IDENTITY_DOC_NAMES
    .map((name) => ({ name, text: localStorage.getItem(identityKey(name)) ?? "" }))
    .filter((d) => d.text.trim());
}

export function saveIdentityDoc(name: string, text: string): void {
  if (typeof localStorage === "undefined") return;
  if (!IDENTITY_DOC_NAMES.includes(name as (typeof IDENTITY_DOC_NAMES)[number])) return;
  if (text.trim()) localStorage.setItem(identityKey(name), text.slice(0, 8000));
  else localStorage.removeItem(identityKey(name));
}
