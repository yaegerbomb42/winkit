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

import { memoryPaths, normalizeMemoryText, normalizePath, retrieveMemories, type MemoryRecord } from "./memory";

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
export type ContextBucketId = "pinnedFiles" | "rules" | "memories" | "workspaceDiff" | "sessionSummary" | "activeWindow";

export const CONTEXT_BUCKET_IDS: ContextBucketId[] = ["pinnedFiles", "rules", "memories", "workspaceDiff", "sessionSummary", "activeWindow"];

export const CONTEXT_BUCKET_META: Record<ContextBucketId, { label: string; hint: string; color: string }> = {
  pinnedFiles: { label: "Pinned Files", hint: "Files, repos and attachments kept in the protected tier", color: "125 211 252" },
  rules: { label: "Rules", hint: "Pinned rules admitted before anything else", color: "251 191 36" },
  memories: { label: "Memories", hint: "Cross-session memories retrieved for this task", color: "167 139 250" },
  workspaceDiff: { label: "Workspace Diff", hint: "Newest file snapshots; superseded reads pruned", color: "253 224 71" },
  sessionSummary: { label: "Session Summary", hint: "Compacted summaries of older turns", color: "147 197 253" },
  activeWindow: { label: "Active Window", hint: "Task spec and newest raw turns", color: "94 234 212" },
};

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
  turns?: PromptTurn[];
  /** Rolling compacted summaries of older turns (oldest first). */
  summaries?: string[];
  topK?: number;
  tierShares?: Partial<Record<ContextTier, number>>;
  /** Injectable token counter (defaults to ~4 chars/token). */
  estimateTokens?: (text: string) => number;
  /** Clock for recency scoring (tests pass a fixed value). */
  now?: number;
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
    return lo;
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
export type AgentEntryLike = { id: number | string; kind: string; tag?: string; text: string; detail?: string; at?: number };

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
    const text = renderTurn(turn);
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
  const shares = normalizedShares(input.tierShares);
  const nominal = (tier: ContextTier) => Math.floor(shares[tier] * budget);

  /* Tier 1: protected (rules and files deduped so the pin set never spends twice) */
  const seenRules = new Set<string>();
  const rules: Array<{ text: string; id?: string }> = [];
  for (const rule of input.pinnedRules ?? []) {
    const text = String(typeof rule === "string" ? rule : rule.text ?? "").trim();
    const key = normalizeMemoryText(text);
    if (!text || seenRules.has(key)) continue;
    seenRules.add(key);
    rules.push({ text, ...(typeof rule !== "string" && rule.id ? { id: rule.id } : {}) });
  }
  const seenPaths = new Set<string>();
  const pinnedFiles: Array<{ label: string; text: string; ref: string }> = [];
  for (const file of input.pinnedFiles ?? []) {
    const path = typeof file === "string" ? file : file.path;
    const key = normalizePath(path);
    if (!key || seenPaths.has(key)) continue;
    seenPaths.add(key);
    pinnedFiles.push({
      label: shortPath(path),
      text: typeof file === "string" ? `Pinned file: ${path}` : `Pinned file: ${file.path}${file.content ? "\n" + file.content : ""}`,
      ref: key,
    });
  }
  const taskText = (input.task ?? "").trim();
  const t1Items: PackItem[] = [
    ...rules.map((rule, i) => ({ label: `rule ${i + 1}`, text: `Rule: ${rule.text}`, bucket: "rules" as const, ...(rule.id ? { ref: rule.id } : {}), pinned: true })),
    ...(taskText ? [{ label: "task", text: `Task: ${taskText}`, bucket: "activeWindow" as const }] : []),
    ...pinnedFiles.map((file) => ({ ...file, bucket: "pinnedFiles" as const, pinned: true })),
  ];
  const need1 = t1Items.reduce((n, it) => n + estimate(it.text), 0);
  const cap1 = Math.min(budget, Math.max(nominal("protected"), need1));
  const packed1 = packItems("protected", t1Items, cap1, estimate, 1);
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
  const topMemories = retrieveMemories(
    (input.memories ?? []).filter((m) => !pinnedRuleIds.has(m.id) && !pinnedRuleKeys.has(keyOf(m))),
    { text: queryText, paths: queryPaths, now: input.now },
    { topK: input.topK ?? 8 },
  ).filter((m) => {
    const key = keyOf(m);
    if (seenMemories.has(key)) return false;
    seenMemories.add(key);
    return true;
  });
  const t2Items: PackItem[] = topMemories.map((m) => ({ label: m.bucket, text: `- [${m.bucket}] ${m.text}`, bucket: "memories" as const, ref: m.id }));
  const cap2 = Math.min(remaining, nominal("retrieved") + carry1);
  const packed2 = packItems("retrieved", t2Items, cap2, estimate, MIN_PARTIAL_TURN);
  remaining -= packed2.used;
  const carry2 = Math.max(0, nominal("retrieved") + carry1 - packed2.used);

  /* Tier 3: compressed summaries + deduplicated file snapshots */
  const { kept: freshFiles, dropped: staleFiles } = dedupeFileSnapshots(turns.filter((t) => !!t.filePath));
  const dedupedFiles = [...new Set(staleFiles.map((t) => normalizePath(t.filePath as string)))];
  const summaries = [...new Set((input.summaries ?? []).map((s) => String(s).trim()).filter(Boolean))];
  const t3Items: PackItem[] = [
    ...summaries.map((s, i) => ({ label: `summary ${i + 1}`, text: `Summary: ${s}`, bucket: "sessionSummary" as const, ref: `summary:${i + 1}` })).reverse(),
    ...freshFiles
      // A pinned file already carries its content in tier 1; don't spend compressed budget twice.
      .filter((t) => !seenPaths.has(normalizePath(t.filePath as string)))
      .map((t) => ({ label: `file ${shortPath(t.filePath as string)}`, text: `File ${t.filePath} (latest):\n${t.text}`, bucket: "workspaceDiff" as const, ref: normalizePath(t.filePath as string) }))
      .reverse(),
  ];
  const cap3 = Math.min(remaining, nominal("compressed") + carry2);
  const packed3 = packItems("compressed", t3Items, cap3, estimate, MIN_PARTIAL_TURN);
  remaining -= packed3.used;

  /* Tier 4: live turns (file snapshots already live in tier 3) */
  const liveTurns = turns.filter((t) => !t.filePath);
  const cap4 = remaining;
  const packed4 = packLive(liveTurns, cap4, estimate);

  const tiers: TierReport[] = [
    { tier: "protected", label: TIER_META.protected.label, cap: cap1, used: packed1.used, kept: packed1.kept, trimmed: packed1.trimmed, dropped: packed1.dropped },
    { tier: "retrieved", label: TIER_META.retrieved.label, cap: cap2, used: packed2.used, kept: packed2.kept, trimmed: packed2.trimmed, dropped: packed2.dropped },
    { tier: "compressed", label: TIER_META.compressed.label, cap: cap3, used: packed3.used, kept: packed3.kept, trimmed: packed3.trimmed, dropped: packed3.dropped },
    { tier: "live", label: TIER_META.live.label, cap: cap4, used: packed4.used, kept: packed4.kept, trimmed: packed4.trimmed, dropped: packed4.dropped },
  ];

  const blocks = [...packed1.blocks, ...packed2.blocks, ...packed3.blocks, ...packed4.blocks];
  const used = tiers.reduce((n, t) => n + t.used, 0);
  const requested =
    t1Items.reduce((n, it) => n + estimate(it.text), 0) +
    t2Items.reduce((n, it) => n + estimate(it.text), 0) +
    t3Items.reduce((n, it) => n + estimate(it.text), 0) +
    liveTurns.reduce((n, t) => n + estimate(renderTurn(t)), 0);

  return {
    budget,
    used,
    requested,
    overflow: requested > budget,
    tiers,
    blocks,
    promptText: blocks.map((b) => b.text).join("\n\n"),
    dedupedFiles,
    droppedTurns: packed4.dropped,
    trimmedTurns: packed4.trimmed,
  };
}

/* ───────────── bucket view (UI bubbles) ───────────── */

/**
 * Groups the compiled prompt blocks into the six inspectable bubbles.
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
