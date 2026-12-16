/**
 * Just-in-time skill & MCP tool selector.
 *
 * Dumping every installed skill body and MCP tool schema into every prompt is
 * expensive and degrades tool-calling accuracy. This module scores the
 * installed skills and MCP servers against the active prompt, the touched file
 * paths and inferred intents, mounts only the top matches, and keeps a tiny
 * one-line index of everything else so the agent can request any unmounted
 * skill on demand through the winkit-library MCP.
 *
 * Deterministic and dependency-free: the same input always yields the same
 * selection, which is what the compiler fingerprint and the tests rely on.
 */

import { normalizeTriggerList, type SkillDef, type SkillTrigger } from "./skills";

/* ───────────── types ───────────── */

export type SkillCandidate = {
  /** Stable id (workspace slug or library id). */
  id: string;
  name: string;
  description: string;
  tags?: string[];
  triggers?: SkillTrigger;
  /** Full workflow instructions, injected only when the skill is mounted. */
  body?: string;
  /** Pinned workspace defaults are mounted first. */
  pinned?: boolean;
  source?: "starter" | "custom" | "daemon" | string;
};

export type McpTool = {
  name: string;
  description?: string;
  /** JSON schema; its serialized size is part of the naive-dump accounting. */
  inputSchema?: Record<string, unknown>;
};

export type McpServerCandidate = {
  id: string;
  name?: string;
  description?: string;
  tags?: string[];
  triggers?: SkillTrigger;
  tools?: McpTool[];
  enabled?: boolean;
};

export type JitInput = {
  /** Active prompt text. */
  prompt?: string;
  /** File paths touched this turn (absolute or workspace-relative). */
  files?: string[];
  skills: SkillCandidate[];
  /** Verified Skill Pack candidates (see skillPacks/registry); routed exactly like skills. */
  skillPacks?: SkillCandidate[];
  mcpServers?: McpServerCandidate[];
  /** Max mounted skills (default 3). */
  maxSkills?: number;
  /** Max mounted MCP servers (default 2). */
  maxMcpServers?: number;
  /** Max tools injected per mounted MCP server (default 8). */
  maxToolsPerServer?: number;
  /** Minimum score to mount a non-always-on candidate (default 6). */
  minScore?: number;
  /** Per-skill body cap in characters (default 1400). */
  skillBodyChars?: number;
  /** Total rendered block cap in characters (default 3200). */
  maxChars?: number;
  /** Index line cap in characters (default 320). */
  indexMaxChars?: number;
};

export type Scored<T> = {
  item: T;
  score: number;
  reasons: string[];
  matchedFiles: string[];
};

export type MountedMcp = Scored<McpServerCandidate> & { tools: McpTool[] };

export type JitTokenStats = {
  /** Tokens of a naive dump: every skill body + every enabled MCP tool schema. */
  naive: number;
  /** Tokens actually injected (mounted skills/tools + the index line). */
  selected: number;
  saved: number;
  savedPct: number;
};

export type JitSelection = {
  skills: Scored<SkillCandidate>[];
  mcp: MountedMcp[];
  unmountedSkills: SkillCandidate[];
  unmountedMcp: McpServerCandidate[];
  /** One line: every unmounted skill id so the agent can request it explicitly. */
  index: string;
  tokens: JitTokenStats;
  /** Ready-to-inject block (empty when there is nothing to select from). */
  text: string;
};

export const JIT_DEFAULTS = {
  maxSkills: 3,
  maxMcpServers: 2,
  maxToolsPerServer: 8,
  minScore: 6,
  skillBodyChars: 1400,
  maxChars: 3200,
  indexMaxChars: 320,
} as const;

export type ResolvedJitOptions = { -readonly [K in keyof typeof JIT_DEFAULTS]: number };

export function resolveJitOptions(input: JitInput): ResolvedJitOptions {
  return {
    maxSkills: input.maxSkills ?? JIT_DEFAULTS.maxSkills,
    maxMcpServers: input.maxMcpServers ?? JIT_DEFAULTS.maxMcpServers,
    maxToolsPerServer: input.maxToolsPerServer ?? JIT_DEFAULTS.maxToolsPerServer,
    minScore: input.minScore ?? JIT_DEFAULTS.minScore,
    skillBodyChars: input.skillBodyChars ?? JIT_DEFAULTS.skillBodyChars,
    maxChars: input.maxChars ?? JIT_DEFAULTS.maxChars,
    indexMaxChars: input.indexMaxChars ?? JIT_DEFAULTS.indexMaxChars,
  };
}

/** Rough token estimate shared with the daemon: four characters per token. */
export const estimateTokens = (text: string): number => Math.ceil(Math.max(0, String(text ?? "").length) / 4);

/* ───────────── glob matching ───────────── */

/** Compiled pattern per glob: matching recompiles nothing across candidates or files. */
const globReCache = new Map<string, RegExp>();

const globToRegex = (glob: string): RegExp => {
  const key = String(glob ?? "");
  const cached = globReCache.get(key);
  if (cached) return cached;
  let g = key.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const ch = g[i];
    if (ch === "*") {
      if (g[i + 1] === "*") {
        // `**/` matches zero or more directories; a trailing `**` matches everything.
        if (g[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else re += "[^/]*";
    } else if (ch === "?") re += "[^/]";
    else if (ch === "{") {
      const end = g.indexOf("}", i + 1);
      if (end > i) {
        const alts = g
          .slice(i + 1, end)
          .split(",")
          .map((a) => a.trim())
          .filter(Boolean)
          .map((a) => a.replace(/[.+^${}[\]|()]/g, "\\$&").replace(/\*/g, "[^/]*"));
        re += alts.length ? "(?:" + alts.join("|") + ")" : "";
        i = end;
      } else re += "\\{";
    } else re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  const compiled = new RegExp("^" + re + "$");
  if (globReCache.size > 2048) globReCache.clear();
  globReCache.set(key, compiled);
  return compiled;
};

/** Normalizes a workspace path: forward slashes, no leading `/workspace/` or `./`. */
export function normalizeWorkspacePath(file: string): string {
  return String(file ?? "")
    .replace(/\\/g, "/")
    .replace(/^\/workspace\/?/, "")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "");
}

/**
 * Glob match against a workspace-relative path. Patterns without a slash also
 * match the basename anywhere (`*.md` hits `docs/readme.md`), which is what
 * users expect from skill triggers.
 */
export function matchGlob(glob: string, filePath: string): boolean {
  const g = String(glob || "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
  const p = normalizeWorkspacePath(filePath);
  if (!g || !p) return false;
  const re = globToRegex(g);
  if (re.test(p)) return true;
  if (!g.includes("/")) return re.test(p.split("/").pop() || "");
  return false;
}

export function matchAnyGlob(globs: string[] | undefined, files: string[] | undefined): { matched: string[]; files: string[] } {
  const matched: string[] = [];
  const hitFiles: string[] = [];
  if (!globs?.length || !files?.length) return { matched, files: hitFiles };
  for (const g of globs) {
    let hit = false;
    for (const f of files) {
      if (matchGlob(g, f)) {
        hit = true;
        if (!hitFiles.includes(f)) hitFiles.push(f);
      }
    }
    if (hit) matched.push(g);
  }
  return { matched, files: hitFiles };
}

/* ───────────── tokenization & intent ───────────── */

const STOPWORDS = new Set(
  ("a an and are as at be but by can could do does for from had has have how if in into is it its just like make me more most my no not of on or our out over " +
    "please same should so some such than that the their them then there these they this to too up use used using very was we what when where which while who why will with would you your")
    .split(" "),
);

/** Lowercase content words (length >= 2, stopwords removed). */
export function tokenize(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of String(text ?? "").toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 2 || STOPWORDS.has(raw) || seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
  }
  return out;
}

type IntentHint = { id: string; re: RegExp; tags: string[] };

const INTENT_HINTS: IntentHint[] = [
  { id: "review", re: /\b(review|diff|pull request|pr)\b/i, tags: ["review", "git", "pull-request"] },
  { id: "test", re: /\b(tests?|testing|spec|coverage|qa)\b/i, tags: ["testing", "test", "qa"] },
  { id: "debug", re: /\b(bugs?|debug|error|trace|repro|regression|crash)\b/i, tags: ["debug", "reproduction", "testing"] },
  { id: "browser", re: /\b(browser|playwright|screenshot|click|page|ui)\b/i, tags: ["browser", "ui", "playwright", "accessibility"] },
  { id: "data", re: /\b(csv|json|extract|scrape|dataset|data)\b/i, tags: ["data", "csv", "json", "extraction"] },
  { id: "security", re: /\b(security|audit|vulnerab\w*|secrets?|injection|exploit)\b/i, tags: ["security", "audit", "review"] },
  { id: "docs", re: /\b(readme|docs?|documentation|release notes|changelog|writing)\b/i, tags: ["writing", "docs", "git"] },
  { id: "refactor", re: /\b(refactor|rename|extract|cleanup|restructure)\b/i, tags: ["code", "refactor"] },
  { id: "memory", re: /\b(summar\w+|memory|compact\w*|recap|extract facts)\b/i, tags: ["memory", "summary", "compaction"] },
  { id: "travel", re: /\b(travel|trip|vacation|holiday|itinerary|flight|hotel|destination)\b/i, tags: ["travel", "planning", "itinerary", "vacation"] },
];

export function matchedIntents(prompt: string): IntentHint[] {
  const p = String(prompt ?? "");
  return p ? INTENT_HINTS.filter((h) => h.re.test(p)) : [];
}

/** Word-boundary regex per term: scoring hundreds of candidates stops recompiling it. */
const termReCache = new Map<string, RegExp>();

/** Word-boundary-ish containment: multi-word phrases use plain includes. */
function hasTerm(haystack: string, term: string): boolean {
  const t = term.toLowerCase().trim();
  if (!t) return false;
  if (/[^a-z0-9]/.test(t)) return haystack.includes(t);
  let re = termReCache.get(t);
  if (!re) {
    re = new RegExp("(^|[^a-z0-9])" + t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "($|[^a-z0-9])");
    if (termReCache.size > 4096) termReCache.clear();
    termReCache.set(t, re);
  }
  return re.test(haystack);
}

/* ───────────── scoring ───────────── */

type Scorable = {
  id: string;
  name: string;
  description: string;
  tags?: string[];
  triggers?: SkillTrigger;
  pinned?: boolean;
};

export type ScoreContext = { prompt: string; promptTokens: string[]; files: string[]; intents: IntentHint[] };

export function buildScoreContext(input: Pick<JitInput, "prompt" | "files">): ScoreContext {
  const prompt = String(input.prompt ?? "").toLowerCase();
  return { prompt, promptTokens: tokenize(prompt), files: (input.files ?? []).map(normalizeWorkspacePath).filter(Boolean), intents: matchedIntents(prompt) };
}

/** Scores one skill/MCP server. Zero means "no signal" (never mounted). */
export function scoreCandidate(item: Scorable, ctx: ScoreContext): { score: number; reasons: string[]; matchedFiles: string[] } {
  const reasons: string[] = [];
  let score = 0;
  const tagList = (tags: unknown): string[] => (Array.isArray(tags) ? tags.filter((t): t is string => typeof t === "string") : typeof tags === "string" ? tags.split(",").map((t) => t.trim()).filter(Boolean) : []);
  const tags = tagList(item.tags);
  if (item.triggers?.always) {
    score += 100;
    reasons.push("always-on");
  }
  if (item.pinned) {
    score += 12;
    reasons.push("pinned");
  }

  // Explicit trigger keywords beat derived metadata.
  let keywordHits = 0;
  for (const kw of item.triggers?.keywords ?? []) {
    if (!hasTerm(ctx.prompt, kw)) continue;
    keywordHits++;
    if (keywordHits <= 4) {
      score += 8;
      reasons.push("keyword:" + kw);
    }
  }
  if (keywordHits > 4) score += (keywordHits - 4) * 2;

  // Touched files against explicit globs (and tags written as globs).
  const explicit = matchAnyGlob(item.triggers?.globs, ctx.files);
  const tagGlobs = tags.filter((t) => t.includes("*") || t.includes("/"));
  const tagMatches = matchAnyGlob(tagGlobs, ctx.files);
  const matchedFiles = [...new Set([...explicit.files, ...tagMatches.files])].slice(0, 8);
  if (explicit.matched.length) {
    score += Math.min(36, 12 * explicit.matched.length + 4 * explicit.files.length);
    reasons.push("glob:" + explicit.matched.slice(0, 3).join(","));
  }

  // Tag/token overlap with the prompt.
  let tagHits = 0;
  for (const tag of tags) {
    const t = tag.toLowerCase();
    if (ctx.promptTokens.some((tok) => tok === t || t.includes(tok) || tok.includes(t))) {
      tagHits++;
      if (tagHits <= 4) score += 4;
    }
  }
  if (tagHits) reasons.push("tags:" + tagHits);

  // Intent inference: prompt says "review a PR" -> review-ish skills get a boost.
  let intentHits = 0;
  for (const intent of ctx.intents) {
    if (!intent.tags.some((tag) => tags.includes(tag))) continue;
    intentHits++;
    if (intentHits <= 3) {
      score += 5;
      reasons.push("intent:" + intent.id);
    }
  }

  // Name/description term overlap as a weak last signal.
  const metaTokens = new Set(tokenize(item.name + " " + item.description));
  let overlap = 0;
  for (const tok of ctx.promptTokens) if (metaTokens.has(tok)) overlap++;
  if (overlap) {
    score += Math.min(10, overlap * 2);
    reasons.push("terms:" + overlap);
  }

  // A file-extension tag like "typescript" should not outrank real evidence, but a
  // prompt that literally names the skill should.
  if (ctx.prompt.includes(item.name.toLowerCase())) {
    score += 6;
    reasons.push("name-in-prompt");
  }

  return { score, reasons, matchedFiles };
}

const byScoreThenId = <T extends { id: string }>(a: Scored<T>, b: Scored<T>) => b.score - a.score || a.item.id.localeCompare(b.item.id);

/* ───────────── selection ───────────── */

function cap(list: string[], max: number): string[] {
  return list.length > max ? list.slice(0, max) : list;
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, Math.max(0, max - 1)).trimEnd() + "…";
}

function oneLine(text: string, max: number): string {
  return truncate(String(text ?? "").replace(/\s+/g, " ").trim(), max);
}

function toolText(tool: McpTool): string {
  return tool.name + " " + (tool.description ?? "") + " " + JSON.stringify(tool.inputSchema ?? {});
}

export function normalizeSkillCandidate(skill: SkillCandidate | SkillDef): SkillCandidate {
  const def = skill as SkillDef;
  if (def.slug && !(skill as SkillCandidate).id) {
    return { id: def.slug, name: def.name, description: def.description, tags: def.tags, triggers: def.triggers, body: def.body, source: "custom" };
  }
  const s = skill as SkillCandidate;
  return { ...s, id: s.id || s.name, name: s.name || s.id, description: s.description ?? "" };
}

/**
 * Selects the skills and MCP tools worth injecting this turn. Always returns
 * every unmounted id in a single index line, and the token accounting for the
 * comparison against a naive full dump.
 */
export function selectJitContext(input: JitInput): JitSelection {
  const opts = resolveJitOptions(input);
  const ctx = buildScoreContext(input);
  const skills = [...(input.skills ?? []), ...(input.skillPacks ?? [])].map(normalizeSkillCandidate);
  const mcpServers = (input.mcpServers ?? []).filter((m) => m.enabled !== false);

  const scoredSkills = skills.map((s) => ({ item: s, ...scoreCandidate(s, ctx) })).sort(byScoreThenId);
  const mountSkills = scoredSkills.filter((s) => s.item.triggers?.always || s.score >= opts.minScore).slice(0, Math.max(1, opts.maxSkills));
  const mountedSkillIds = new Set(mountSkills.map((s) => s.item.id));
  const unmountedSkills = scoredSkills.filter((s) => !mountedSkillIds.has(s.item.id)).map((s) => s.item);

  const scoredMcp = mcpServers
    .map((m) => {
      const meta = { ...m, name: m.name ?? m.id, description: m.description ?? "" };
      return { item: m, ...scoreCandidate(meta, ctx) };
    })
    .sort(byScoreThenId);
  const mountMcp = scoredMcp
    .filter((s) => s.item.triggers?.always || s.score >= opts.minScore || (s.item.tools ?? []).some((t) => hasTerm(ctx.prompt, t.name)))
    .slice(0, Math.max(1, opts.maxMcpServers))
    .map((s) => {
      // Score each tool once, then sort the decorated pairs: a comparator would
      // rescore both sides on every comparison (O(n log n) scores instead of n).
      const ranked = (s.item.tools ?? [])
        .map((tool) => ({ tool, score: toolScore(tool, ctx) }))
        .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));
      return { ...s, tools: ranked.slice(0, Math.max(1, opts.maxToolsPerServer)).map((r) => r.tool) };
    });
  const mountedMcpIds = new Set(mountMcp.map((m) => m.item.id));
  const unmountedMcp = scoredMcp.filter((s) => !mountedMcpIds.has(s.item.id)).map((s) => s.item);

  const indexIds = cap(unmountedSkills.map((s) => s.id), 40);
  let index = indexIds.length ? "Other skills on request (activate via winkit-library): " + indexIds.join(", ") + (unmountedSkills.length > indexIds.length ? " +" + (unmountedSkills.length - indexIds.length) + " more" : "") : "";
  index = truncate(index, opts.indexMaxChars);

  // Naive dump: every skill body + every enabled MCP tool schema.
  const naiveText = [
    ...skills.map((s) => (s.body ?? "") + " " + s.description),
    ...mcpServers.flatMap((m) => (m.tools ?? []).map(toolText)),
  ].join("\n");
  const naive = estimateTokens(naiveText);

  const text = renderJitBlock({ mountedSkills: mountSkills, mountedMcp: mountMcp, index, opts });
  const selected = estimateTokens(text);
  const saved = Math.max(0, naive - selected);

  return {
    skills: mountSkills,
    mcp: mountMcp,
    unmountedSkills,
    unmountedMcp,
    index,
    tokens: { naive, selected, saved, savedPct: naive ? Math.round((saved / naive) * 1000) / 10 : 0 },
    text,
  };
}

function toolScore(tool: McpTool, ctx: ScoreContext): number {
  const name = tool.name.toLowerCase();
  let score = 0;
  for (const tok of ctx.promptTokens) {
    if (hasTerm(name, tok)) score += 4;
    else if (tool.description && hasTerm(tool.description.toLowerCase(), tok)) score += 1;
  }
  return score;
}

type RenderInput = {
  mountedSkills: Scored<SkillCandidate>[];
  mountedMcp: MountedMcp[];
  index: string;
  opts: ResolvedJitOptions;
};

function renderJitBlock({ mountedSkills, mountedMcp, index, opts }: RenderInput): string {
  if (!mountedSkills.length && !mountedMcp.length && !index) return "";
  const lines: string[] = ["<jit_context>"];
  if (mountedSkills.length) {
    lines.push("Mounted skills (selected for this turn; instructions apply immediately):");
    for (const s of mountedSkills) {
      lines.push("### " + s.item.name + " [" + s.item.id + "]");
      if (s.item.description) lines.push(oneLine(s.item.description, 240));
      if (s.item.body) lines.push(truncate(s.item.body.trim(), opts.skillBodyChars));
      else if (s.item.source === "daemon") lines.push("(full workflow available through winkit-library)");
    }
  }
  if (mountedMcp.length) {
    lines.push("MCP servers mounted: " + mountedMcp.map((m) => m.item.id + " (" + m.tools.map((t) => t.name).join(", ") + ")").join("; "));
  }
  if (index) lines.push(index);
  lines.push("</jit_context>");
  return truncate(lines.join("\n"), opts.maxChars);
}

/** Convenience for the compiler: selection plus a compact summary. */
export function jitSummary(selection: JitSelection): { mountedSkills: string[]; mountedMcp: string[]; mountedTools: string[]; indexed: string[]; tokens: JitTokenStats } {
  return {
    mountedSkills: selection.skills.map((s) => s.item.id),
    mountedMcp: selection.mcp.map((m) => m.item.id),
    mountedTools: selection.mcp.flatMap((m) => m.tools.map((t) => m.item.id + ":" + t.name)),
    indexed: selection.unmountedSkills.map((s) => s.id),
    tokens: selection.tokens,
  };
}

/** Re-export for callers that build candidates from raw drafts. */
export { normalizeTriggerList };
