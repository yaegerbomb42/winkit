/**
 * Deterministic belief -> prompt projection under a hard token budget.
 *
 * Priority order (highest first):
 *   task > constraints > disputes > decisions > latest file states > recent window > history digest
 *
 * The recent window is *reserved* up front (default 30% of budget) so a large
 * belief store can never starve the model of the immediate conversation. Leftover
 * reserve flows back into the raw window. `used` never exceeds `budget`.
 */

import { effectiveValue, isDisputed, normalizeValue, staleValues, type Belief, type BeliefState } from "./beliefs";

export type TurnLike = {
  id: string;
  role: "user" | "assistant" | "tool" | "system";
  text: string;
  toolName?: string;
  filePath?: string;
  at?: number;
};

export type ProjectionSectionId = "task" | "constraints" | "disputes" | "decisions" | "files" | "recent" | "history";

export const PROJECTION_SECTION_ORDER: ProjectionSectionId[] = ["task", "constraints", "disputes", "decisions", "files", "recent", "history"];

export const PROJECTION_SECTION_META: Record<ProjectionSectionId, { label: string; hint: string }> = {
  task: { label: "Task", hint: "The active task and pinned rules; never dropped" },
  constraints: { label: "Constraints", hint: "Standing rules the agent must not violate" },
  disputes: { label: "Disputed", hint: "A decision and newer evidence disagree; resolve before proceeding" },
  decisions: { label: "Decisions", hint: "Current facts and choices, one line each" },
  files: { label: "Workspace", hint: "Newest snapshot per file; older reads are superseded" },
  recent: { label: "Recent turns", hint: "Reserved raw window for local narrative" },
  history: { label: "Superseded", hint: "Old values, clearly labelled, only when budget allows" },
};

export type ProjectionBlock = {
  section: ProjectionSectionId;
  label: string;
  text: string;
  tokens: number;
  ref?: string;
  pinned?: boolean;
};

export type ProjectionSectionReport = {
  section: ProjectionSectionId;
  label: string;
  cap: number;
  used: number;
  kept: number;
  trimmed: number;
  dropped: number;
};

export type Projection = {
  budget: number;
  used: number;
  requested: number;
  overflow: boolean;
  blocks: ProjectionBlock[];
  promptText: string;
  sections: ProjectionSectionReport[];
  recentTurns: number;
  historyLines: number;
};

export type ProjectionOptions = {
  budget: number;
  task?: string;
  pinnedRules?: string[];
  /** Full transcript; used for latest file snapshots and the recent window. */
  turns?: TurnLike[];
  /** Share of budget reserved for raw recent turns (default 0.3). */
  recentWindowShare?: number;
  /** Include the clearly-labelled superseded digest when budget is left over. */
  includeHistory?: boolean;
  estimateTokens?: (text: string) => number;
};

export const defaultEstimateTokens = (text: string): number => Math.ceil(String(text ?? "").length / 4);

const TRUNCATION_MARKER = "\n…[truncated]";

export function fitText(text: string, maxTokens: number, estimate: (text: string) => number = defaultEstimateTokens): { text: string; tokens: number; truncated: boolean } {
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
    const out = text.slice(0, longest(TRUNCATION_MARKER)) + TRUNCATION_MARKER;
    return { text: out, tokens: estimate(out), truncated: true };
  }
  const out = text.slice(0, longest(""));
  return { text: out, tokens: estimate(out), truncated: true };
}

type PackItem = { label: string; text: string; ref?: string; pinned?: boolean };

type Packed = { blocks: ProjectionBlock[]; used: number; kept: number; trimmed: number; dropped: number };

function packSection(section: ProjectionSectionId, items: PackItem[], cap: number, estimate: (text: string) => number, minPartial: number): Packed {
  const blocks: ProjectionBlock[] = [];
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
      blocks.push({ section, label: item.label, text: item.text, tokens: full, ...(item.ref ? { ref: item.ref } : {}), ...(item.pinned ? { pinned: true } : {}) });
      used += full;
      kept++;
      continue;
    }
    const fit = fitText(item.text, remaining, estimate);
    if (fit.tokens > 0 && fit.tokens >= minPartial) {
      blocks.push({ section, label: item.label, text: fit.text, tokens: fit.tokens, ...(item.ref ? { ref: item.ref } : {}), ...(item.pinned ? { pinned: true } : {}) });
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

const MIN_PARTIAL = 8;

const renderTurn = (turn: TurnLike): string => `${turn.role}${turn.toolName ? ` (${turn.toolName})` : ""}: ${turn.text}`;

const normalizePath = (path: string): string => String(path ?? "").replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "").trim().toLowerCase();

const shortPath = (path: string): string => {
  const parts = normalizePath(path).split("/").filter(Boolean);
  return parts.slice(-2).join("/") || path;
};

/** Newest snapshot per file path, newest path first. */
export function latestFileSnapshots(turns: TurnLike[]): TurnLike[] {
  const newest = new Map<string, { turn: TurnLike; index: number }>();
  turns.forEach((turn, index) => {
    if (!turn.filePath) return;
    newest.set(normalizePath(turn.filePath), { turn, index });
  });
  return [...newest.values()].sort((a, b) => b.index - a.index).map((x) => x.turn);
}

const beliefLine = (belief: Belief): string => {
  const value = effectiveValue(belief);
  const via = belief.active ? belief.active.source : `${belief.observed?.source ?? "tool"} observation`;
  return `- [${belief.subject}.${belief.attribute}] ${value} (${via})`;
};

const disputeLine = (belief: Belief): string => {
  const decided = belief.active?.value ?? "(none)";
  const observed = belief.observed?.value ?? "(none)";
  return `- DISPUTE [${belief.subject}.${belief.attribute}]: decided "${decided}" (${belief.active?.source ?? "agent"}) vs observed "${observed}" (${belief.observed?.source ?? "tool"}) → resolve before proceeding`;
};

const historyLine = (belief: Belief): string[] => {
  const current = effectiveValue(belief);
  return staleValues(belief).map((value) => `- [${belief.subject}.${belief.attribute}] superseded "${value}"${current ? ` → now "${current}"` : ""}`);
};

/**
 * Projects the belief state (plus a small raw window) into a prompt under a
 * hard budget. Pure and deterministic: no clock, no RNG, no I/O.
 */
export function projectBeliefs(state: BeliefState, options: ProjectionOptions): Projection {
  const estimate = options.estimateTokens ?? defaultEstimateTokens;
  const budget = Math.max(0, Math.floor(Number(options.budget) || 0));
  const turns = options.turns ?? [];
  const share = Math.min(0.9, Math.max(0, options.recentWindowShare ?? 0.3));
  const recentReserve = Math.floor(budget * share);
  const mainCap = budget - recentReserve;

  const reports: ProjectionSectionReport[] = [];
  const blocks: ProjectionBlock[] = [];
  let used = 0;
  let requested = 0;

  const run = (section: ProjectionSectionId, items: PackItem[], cap: number, minPartial = MIN_PARTIAL) => {
    const room = Math.max(0, Math.min(cap, budget - used));
    requested += items.reduce((n, item) => n + estimate(item.text), 0);
    const packed = packSection(section, items, room, estimate, minPartial);
    blocks.push(...packed.blocks);
    used += packed.used;
    reports.push({ section, label: PROJECTION_SECTION_META[section].label, cap: room, used: packed.used, kept: packed.kept, trimmed: packed.trimmed, dropped: packed.dropped });
  };

  /* 1. Task + rules: protected, admitted first. */
  const taskText = String(options.task ?? "").trim();
  const taskItems: PackItem[] = [
    ...(taskText ? [{ label: "task", text: `Task: ${taskText}` }] : []),
    ...(options.pinnedRules ?? []).map((rule, i) => ({ label: `rule ${i + 1}`, text: `Rule: ${String(rule).trim()}`, pinned: true })),
  ];
  run("task", taskItems, mainCap, 1);

  /* 2. Constraints, 3. disputes, 4. decisions: all active beliefs, cheap lines. */
  const all = [...state.beliefs.values()];
  const byPriority = (a: Belief, b: Belief) => Number(b.pinned) - Number(a.pinned) || (b.active?.seq ?? b.observed?.seq ?? 0) - (a.active?.seq ?? a.observed?.seq ?? 0) || a.key.localeCompare(b.key);

  run("constraints", all.filter((b) => b.active?.kind === "constraint").sort(byPriority).map((b) => ({ label: b.attribute, text: beliefLine(b), ref: b.key, pinned: b.pinned })), mainCap);

  run("disputes", all.filter(isDisputed).sort(byPriority).map((b) => ({ label: b.attribute, text: disputeLine(b), ref: b.key })), mainCap);

  run("decisions", all.filter((b) => b.active && b.active.kind !== "constraint").sort(byPriority).map((b) => ({ label: b.attribute, text: beliefLine(b), ref: b.key, pinned: b.pinned })), mainCap);

  /* 5. Latest file state per path (older reads never spend budget twice). */
  const files = latestFileSnapshots(turns);
  run("files", files.map((turn) => ({ label: shortPath(turn.filePath as string), text: `File ${turn.filePath} (latest):\n${turn.text}`, ref: normalizePath(turn.filePath as string) })), mainCap);

  /* 6. Recent raw window: reserved up front, filled newest-first, order preserved. */
  const liveTurns = turns.filter((t) => !t.filePath);
  const recentCap = budget - used;
  const kept: Array<{ turn: TurnLike; text: string; tokens: number }> = [];
  let recentUsed = 0;
  let recentTrimmed = 0;
  let recentDropped = 0;
  for (let i = liveTurns.length - 1; i >= 0; i--) {
    const turn = liveTurns[i];
    const text = renderTurn(turn);
    const remaining = recentCap - recentUsed;
    if (remaining <= 0) {
      recentDropped = i + 1;
      break;
    }
    const full = estimate(text);
    if (full <= remaining) {
      kept.unshift({ turn, text, tokens: full });
      recentUsed += full;
      continue;
    }
    const fit = fitText(text, remaining, estimate);
    if (fit.tokens >= MIN_PARTIAL) {
      kept.unshift({ turn, text: fit.text, tokens: fit.tokens });
      recentUsed += fit.tokens;
      recentTrimmed++;
      recentDropped = i;
    } else {
      recentDropped = i + 1;
    }
    break;
  }
  for (const item of kept) blocks.push({ section: "recent", label: `${item.turn.role}${item.turn.toolName ? ":" + item.turn.toolName : ""}`, text: item.text, tokens: item.tokens, ref: String(item.turn.id) });
  used += recentUsed;
  requested += liveTurns.reduce((n, t) => n + estimate(renderTurn(t)), 0);
  reports.push({ section: "recent", label: PROJECTION_SECTION_META.recent.label, cap: recentCap, used: recentUsed, kept: kept.length - (recentTrimmed ? 1 : 0), trimmed: recentTrimmed, dropped: recentDropped });

  /* 7. Superseded digest: only with explicit opt-in and leftover budget. */
  if (options.includeHistory) {
    const lines = all.sort(byPriority).flatMap(historyLine);
    run("history", lines.map((text, i) => ({ label: `history ${i + 1}`, text })), budget - used);
  }

  const promptText = renderPrompt(blocks);
  return {
    budget,
    used,
    requested,
    overflow: requested > budget,
    blocks,
    promptText,
    sections: reports,
    recentTurns: kept.length,
    historyLines: reports.find((r) => r.section === "history")?.kept ?? 0,
  };
}

const SECTION_HEADERS: Record<ProjectionSectionId, string> = {
  task: "## Task",
  constraints: "## Constraints",
  disputes: "## Disputed (needs resolution)",
  decisions: "## Decisions (current)",
  files: "## Workspace (latest per file)",
  recent: "## Recent turns",
  history: "## Superseded (do not use)",
};

function renderPrompt(blocks: ProjectionBlock[]): string {
  const out: string[] = [];
  let section: ProjectionSectionId | null = null;
  for (const block of blocks) {
    if (block.section !== section) {
      section = block.section;
      out.push(SECTION_HEADERS[section]);
    }
    out.push(block.text);
  }
  return out.join("\n");
}

/** Convenience for callers that only need to know whether a value made it. */
export function promptContains(prompt: string, value: string): boolean {
  const needle = normalizeValue(value);
  if (!needle) return false;
  return normalizeValue(prompt).includes(needle);
}
