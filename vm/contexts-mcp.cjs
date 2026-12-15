#!/usr/bin/env node
// winkit-contexts MCP (built-in). Lets Claude Code discover the workspace's contexts and read
// all or part of each one on demand, so context bodies never have to be inlined into the prompt.
//
// The host daemon writes <workspace>/.winkit/contexts/index.json before every run: metadata plus a
// workspace-relative `source` path per context. Content is read from those files at call time, and
// every read is capped at the user's configured max-context-per-turn budget (maxContextTokens).
"use strict";
const fs = require("fs");
const path = require("path");

const WORKSPACE = process.env.WINKIT_WORKSPACE || "/workspace";
const INDEX_FILE = process.env.WINKIT_CONTEXTS_FILE || path.join(WORKSPACE, ".winkit", "contexts", "index.json");
const STATE_FILE = process.env.WINKIT_CONTEXTS_STATE_FILE || path.join(WORKSPACE, ".winkit", "contexts", "state.json");
const CHARS_PER_TOKEN = 4;
const CONTEXT_STATES = ["pinned", "auto", "pruned"];
const DANGEROUS_IDS = new Set(["__proto__", "constructor", "prototype"]);
const DEFAULT_MAX_CONTEXT_TOKENS = 200000;
const MIN_MAX_CONTEXT_TOKENS = 1000;
const MAX_MAX_CONTEXT_TOKENS = 1000000;
const MAX_CONTEXT_BYTES = 64 * 1024 * 1024;
const MAX_SECTIONS = 200;
const MAX_SEARCH_RESULTS = 100;
const MAX_QUERY_LENGTH = 200;
const SNIPPET_CHARS = 240;

const estimateTokens = (chars) => Math.ceil(Math.max(0, chars) / CHARS_PER_TOKEN);

function normalizeBudget(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_MAX_CONTEXT_TOKENS;
  return Math.round(Math.min(MAX_MAX_CONTEXT_TOKENS, Math.max(MIN_MAX_CONTEXT_TOKENS, n)));
}

/** Resolves a workspace-relative source path, refusing anything that escapes the workspace. */
function resolveSource(root, source) {
  if (typeof source !== "string" || !source || path.isAbsolute(source) || source.includes("\0")) return null;
  const base = path.resolve(root);
  const full = path.resolve(base, source);
  if (full !== base && !full.startsWith(base + path.sep)) return null;
  try {
    const real = fs.realpathSync(full);
    const realBase = fs.realpathSync(base);
    if (real !== realBase && !real.startsWith(realBase + path.sep)) return null;
    if (!fs.statSync(real).isFile()) return null;
    return real;
  } catch (e) {
    return null;
  }
}

function loadIndex(indexFile = INDEX_FILE, workspace = WORKSPACE) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(indexFile, "utf8"));
  } catch (e) {
    return { version: 1, maxContextTokens: DEFAULT_MAX_CONTEXT_TOKENS, contexts: [], workspace, missing: true };
  }
  const contexts = Array.isArray(raw && raw.contexts) ? raw.contexts.filter((c) => c && typeof c.id === "string") : [];
  return {
    version: 1,
    workspaceId: raw && typeof raw.workspaceId === "string" ? raw.workspaceId : undefined,
    maxContextTokens: normalizeBudget(raw && raw.maxContextTokens),
    generatedAt: raw && raw.generatedAt,
    contexts,
    workspace,
  };
}

function isSafeContextId(id) {
  return typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,199}$/.test(id) && !DANGEROUS_IDS.has(id);
}

/** Defensive read of the state sidecar; corrupt or hostile content becomes an empty state. */
function normalizeState(raw) {
  const out = { version: 1, states: {} };
  const states = raw && typeof raw === "object" && raw.states && typeof raw.states === "object" && !Array.isArray(raw.states) ? raw.states : null;
  if (!states) return out;
  for (const [id, value] of Object.entries(states)) {
    if (!isSafeContextId(id)) continue;
    if (value === "pinned" || value === "pruned") out.states[id] = value;
  }
  return out;
}

function loadState(file = STATE_FILE) {
  try {
    return normalizeState(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch (e) {
    return normalizeState(null);
  }
}

function stateOf(state, id) {
  const value = state && state.states ? state.states[id] : null;
  return value === "pinned" || value === "pruned" ? value : "auto";
}

/** Atomic sidecar write (tmp + rename) so a crash never leaves a half-written state. */
function writeState(state, file = STATE_FILE) {
  const normalized = normalizeState(state);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, states: normalized.states }, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return normalized;
}

/** Applies pin/prune/auto to an id from the current index and persists it. */
function setContextState(id, next, index = loadIndex()) {
  if (!CONTEXT_STATES.includes(next)) throw new Error("state must be pinned, auto or pruned");
  const entry = findContext(index, id);
  if (!entry) throw new Error("unknown context " + JSON.stringify(id) + "; available: " + (index.contexts.map((c) => c.id).join(", ") || "(none)"));
  const state = loadState();
  if (next === "auto") delete state.states[entry.id];
  else state.states[entry.id] = next;
  writeState(state);
  return { id: entry.id, name: entry.name || entry.id, state: next, states: state.states };
}

function pinContext(args = {}) {
  return setContextState(args.id, args.on === false ? "auto" : "pinned");
}

function pruneContext(args = {}) {
  return setContextState(args.id, args.on === false ? "auto" : "pruned");
}

function readContent(index, entry) {
  const file = resolveSource(index.workspace, entry.source);
  if (!file) return { text: "", available: false };
  try {
    const st = fs.statSync(file);
    if (st.size > MAX_CONTEXT_BYTES) {
      const fd = fs.openSync(file, "r");
      try {
        const buf = Buffer.alloc(MAX_CONTEXT_BYTES);
        const n = fs.readSync(fd, buf, 0, MAX_CONTEXT_BYTES, 0);
        return { text: buf.subarray(0, n).toString("utf8"), available: true, oversized: true };
      } finally {
        fs.closeSync(fd);
      }
    }
    return { text: fs.readFileSync(file, "utf8"), available: true };
  } catch (e) {
    return { text: "", available: false };
  }
}

function splitLines(text) {
  if (!text) return [];
  const lines = text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Markdown ATX headings outside fenced code blocks, with 1-based inclusive line ranges. */
function markdownSections(lines) {
  const heads = [];
  let fence = null;
  lines.forEach((line, i) => {
    const f = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (fence === f[1][0]) fence = null;
      return;
    }
    if (fence) return;
    const m = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (m) heads.push({ title: m[2].trim(), level: m[1].length, startLine: i + 1 });
  });
  return heads.map((h, i) => {
    let endLine = lines.length;
    for (let j = i + 1; j < heads.length; j++) {
      if (heads[j].level <= h.level) {
        endLine = heads[j].startLine - 1;
        break;
      }
    }
    return { ...h, endLine };
  });
}

function preview(text, max = 200) {
  const flat = String(text || "").replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max - 1) + "…" : flat;
}

function describe(index, entry, state = null) {
  const { text, available } = readContent(index, entry);
  const lines = splitLines(text);
  const sections = markdownSections(lines);
  const budget = index.maxContextTokens;
  return {
    id: entry.id,
    name: entry.name || entry.id,
    kind: entry.kind || "file",
    state: stateOf(state, entry.id),
    description: entry.description || preview(text),
    preview: preview(text),
    available,
    charCount: text.length,
    estimatedTokens: estimateTokens(text.length),
    lineCount: lines.length,
    sections: sections.slice(0, MAX_SECTIONS).map((s) => ({ title: s.title, level: s.level, startLine: s.startLine, endLine: s.endLine })),
    sectionsTruncated: sections.length > MAX_SECTIONS || undefined,
    maxContextTokens: budget,
    fitsInBudget: estimateTokens(text.length) <= budget,
  };
}

function listContexts(index = loadIndex(), state = loadState()) {
  const contexts = index.contexts.map((e) => describe(index, e, state));
  return {
    maxContextTokens: index.maxContextTokens,
    count: contexts.length,
    pinned: contexts.filter((c) => c.state === "pinned").length,
    pruned: contexts.filter((c) => c.state === "pruned").length,
    states: state.states,
    contexts,
    hint: "Use read_context with an id to read a whole context (returned up to maxContextTokens) or a slice via section, startLine/endLine or offset/limit. Use search_context to locate relevant lines first. pin_context/prune_context set a context's state: pinned bodies are inlined in the system prompt (capped), pruned ones are omitted until read explicitly.",
    ...(index.missing ? { note: "no contexts index has been written for this workspace yet" } : {}),
  };
}

function findContext(index, ref) {
  const key = String(ref ?? "").trim();
  if (!key) return null;
  return (
    index.contexts.find((c) => c.id === key) ||
    index.contexts.find((c) => String(c.name || "").toLowerCase() === key.toLowerCase()) ||
    index.contexts.find((c) => c.id.toLowerCase() === key.toLowerCase()) ||
    null
  );
}

const intOr = (v, d) => {
  if (v === undefined || v === null || v === "") return d;
  const n = Number(v);
  return Number.isFinite(n) ? Math.floor(n) : d;
};

/** 1-based line number at a character offset. */
function lineAtOffset(text, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

function readContext(args = {}, index = loadIndex()) {
  const entry = findContext(index, args.id ?? args.context ?? args.name);
  if (!entry) {
    const ids = index.contexts.map((c) => c.id);
    throw new Error("unknown context " + JSON.stringify(args.id ?? args.context ?? args.name ?? null) + "; available: " + (ids.join(", ") || "(none)"));
  }
  const { text, available } = readContent(index, entry);
  const lines = splitLines(text);
  const budget = index.maxContextTokens;
  const budgetChars = budget * CHARS_PER_TOKEN;

  let mode = "whole";
  let startLine = 1;
  let endLine = lines.length;
  let slice = text;
  let sliceStartChar = 0;
  let sectionTitle;

  if (args.section !== undefined && args.section !== null && String(args.section).trim()) {
    const wanted = String(args.section).trim().replace(/^#+\s*/, "").toLowerCase();
    const sections = markdownSections(lines);
    const hit = sections.find((s) => s.title.toLowerCase() === wanted) || sections.find((s) => s.title.toLowerCase().includes(wanted));
    if (!hit) throw new Error("section not found: " + JSON.stringify(args.section) + "; sections: " + (sections.map((s) => s.title).slice(0, 50).join(" | ") || "(none)"));
    mode = "section";
    sectionTitle = hit.title;
    startLine = hit.startLine;
    endLine = hit.endLine;
  }
  const hasLines = args.startLine !== undefined || args.endLine !== undefined;
  if (hasLines) {
    const lo = mode === "section" ? startLine : 1;
    const hi = mode === "section" ? endLine : lines.length;
    const s = Math.max(lo, Math.min(hi, intOr(args.startLine, lo)));
    const e = Math.max(s, Math.min(hi, intOr(args.endLine, hi)));
    mode = mode === "section" ? "section+lines" : "lines";
    startLine = s;
    endLine = e;
  }
  if (mode !== "whole") {
    const before = lines.slice(0, startLine - 1);
    sliceStartChar = before.length ? before.join("\n").length + 1 : 0;
    slice = lines.slice(startLine - 1, endLine).join("\n");
  }
  const hasChars = args.offset !== undefined || args.limit !== undefined;
  if (hasChars) {
    const off = Math.max(0, Math.min(slice.length, intOr(args.offset, 0)));
    const lim = Math.max(0, intOr(args.limit, slice.length - off));
    slice = slice.slice(off, off + lim);
    sliceStartChar += off;
    mode = mode === "whole" ? "chars" : mode + "+chars";
  }

  const totalChars = slice.length;
  const truncated = totalChars > budgetChars;
  const content = truncated ? slice.slice(0, budgetChars) : slice;
  const out = {
    id: entry.id,
    name: entry.name || entry.id,
    state: stateOf(loadState(), entry.id),
    mode,
    available,
    section: sectionTitle,
    range: {
      startLine: mode === "whole" ? 1 : lineAtOffset(text, sliceStartChar),
      endLine: lineAtOffset(text, sliceStartChar + Math.max(0, content.length - 1)),
      startOffset: sliceStartChar,
      endOffset: sliceStartChar + content.length,
    },
    totalLines: lines.length,
    totalChars: text.length,
    selectedChars: totalChars,
    returnedChars: content.length,
    estimatedTokens: estimateTokens(content.length),
    maxContextTokens: budget,
    truncated,
    content,
  };
  if (truncated) {
    out.truncation = {
      reason: "selection exceeds the configured max context per turn budget",
      maxContextTokens: budget,
      maxChars: budgetChars,
      omittedChars: totalChars - content.length,
      omittedTokens: estimateTokens(totalChars - content.length),
      nextOffset: (hasChars ? Math.max(0, intOr(args.offset, 0)) : 0) + content.length,
      nextLine: out.range.endLine + 1 <= lines.length ? out.range.endLine + 1 : null,
      hint: "Continue with offset=nextOffset (relative to this selection) or startLine=nextLine, or narrow the selection with section/startLine/endLine.",
    };
  }
  return out;
}

/** Builds a matcher; regex mode rejects over-long or backtracking-prone patterns. */
function buildMatcher(query, { regex = false, caseSensitive = false } = {}) {
  if (typeof query !== "string" || !query.trim()) throw new Error("query is required");
  if (query.length > MAX_QUERY_LENGTH) throw new Error("query is too long (max " + MAX_QUERY_LENGTH + " chars)");
  if (regex) {
    if (/(\([^)]*[+*][^)]*\))\s*[+*{]/.test(query) || /[+*]\s*[+*]/.test(query)) throw new Error("regex rejected: nested or repeated quantifiers can hang the search");
    try {
      return new RegExp(query, caseSensitive ? "" : "i");
    } catch (e) {
      throw new Error("invalid regex: " + e.message);
    }
  }
  const needle = caseSensitive ? query : query.toLowerCase();
  return { test: (line) => (caseSensitive ? line : line.toLowerCase()).includes(needle) };
}

function searchContext(args = {}, index = loadIndex()) {
  const matcher = buildMatcher(args.query, { regex: !!args.regex, caseSensitive: !!args.caseSensitive });
  const contextLines = Math.max(0, Math.min(5, intOr(args.contextLines, 0)));
  const maxResults = Math.max(1, Math.min(MAX_SEARCH_RESULTS, intOr(args.maxResults, 20)));
  let targets = index.contexts;
  const ref = args.id ?? args.context;
  if (ref !== undefined && ref !== null && String(ref).trim() && String(ref).trim() !== "*") {
    const entry = findContext(index, ref);
    if (!entry) throw new Error("unknown context " + JSON.stringify(ref));
    targets = [entry];
  }
  const results = [];
  let totalMatches = 0;
  for (const entry of targets) {
    const { text } = readContent(index, entry);
    const lines = splitLines(text);
    for (let i = 0; i < lines.length; i++) {
      if (matcher instanceof RegExp) matcher.lastIndex = 0;
      if (!matcher.test(lines[i])) continue;
      totalMatches++;
      if (results.length >= maxResults) continue;
      const from = Math.max(0, i - contextLines);
      const to = Math.min(lines.length - 1, i + contextLines);
      let snippet = lines.slice(from, to + 1).join("\n");
      if (snippet.length > SNIPPET_CHARS * (1 + 2 * contextLines)) snippet = snippet.slice(0, SNIPPET_CHARS * (1 + 2 * contextLines)) + "…";
      results.push({ contextId: entry.id, name: entry.name || entry.id, line: i + 1, startLine: from + 1, endLine: to + 1, snippet });
    }
  }
  return {
    query: args.query,
    regex: !!args.regex,
    searched: targets.map((t) => t.id),
    totalMatches,
    returned: results.length,
    truncated: totalMatches > results.length,
    maxContextTokens: index.maxContextTokens,
    results,
    hint: "Read a match with read_context { id, startLine, endLine } (add surrounding lines as needed).",
  };
}

const TOOLS = [
  {
    name: "list_contexts",
    description: "List every context available in this workspace: id, name, description/preview, charCount, estimatedTokens, lineCount, markdown sections, and the active maxContextTokens (max context per turn) budget.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "read_context",
    description: "Read a context in full (capped at the user's maxContextTokens budget, with truncation metadata) or only a part of it: a markdown section by heading, a line range (startLine/endLine, 1-based inclusive), or a character range (offset/limit).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Context id (or name) from list_contexts." },
        section: { type: "string", description: "Markdown heading to read (includes its subsections)." },
        startLine: { type: "integer", minimum: 1, description: "First line to read (1-based)." },
        endLine: { type: "integer", minimum: 1, description: "Last line to read (inclusive)." },
        offset: { type: "integer", minimum: 0, description: "Character offset within the selection." },
        limit: { type: "integer", minimum: 0, description: "Maximum characters to return from offset." },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "search_context",
    description: "Search one context (id) or all contexts for a literal query or regex; returns matching line numbers and snippets so you can jump straight to the relevant part.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Literal text, or a regex when regex=true." },
        id: { type: "string", description: "Restrict to one context id; omit to search all contexts." },
        regex: { type: "boolean" },
        caseSensitive: { type: "boolean" },
        contextLines: { type: "integer", minimum: 0, maximum: 5 },
        maxResults: { type: "integer", minimum: 1, maximum: 100 },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "pin_context",
    description: "Pin a context so its body is inlined in the system prompt under a hard cap (or clear the state with on:false). Pinned contexts always list first.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Context id from list_contexts." },
        on: { type: "boolean", description: "true pins (default); false returns the context to auto." },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "prune_context",
    description: "Prune a context so it is omitted from the system prompt summary entirely (it is still readable with read_context). Use on:false to return it to auto.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Context id from list_contexts." },
        on: { type: "boolean", description: "true prunes (default); false returns the context to auto." },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
];

const SUPPORTED_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
function negotiateProtocolVersion(requested) {
  return typeof requested === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[SUPPORTED_PROTOCOL_VERSIONS.length - 1];
}
const out = (m) => process.stdout.write(JSON.stringify(Object.assign({ jsonrpc: "2.0" }, m)) + "\n");

async function handle(msg) {
  if (msg.id === undefined || msg.id === null) return;
  const id = msg.id;
  if (msg.method === "initialize") return out({ id, result: { protocolVersion: negotiateProtocolVersion(msg.params && msg.params.protocolVersion), capabilities: { tools: {} }, serverInfo: { name: "winkit-contexts", version: "1.0.0" } } });
  if (msg.method === "tools/list") return out({ id, result: { tools: TOOLS } });
  if (msg.method === "ping") return out({ id, result: {} });
  if (msg.method === "tools/call") {
    const p = msg.params || {};
    const a = p.arguments && typeof p.arguments === "object" ? p.arguments : {};
    try {
      let r;
      if (p.name === "list_contexts") r = listContexts();
      else if (p.name === "read_context") r = readContext(a);
      else if (p.name === "search_context") r = searchContext(a);
      else if (p.name === "pin_context") r = pinContext(a);
      else if (p.name === "prune_context") r = pruneContext(a);
      else throw new Error("unknown tool " + p.name);
      return out({ id, result: { content: [{ type: "text", text: JSON.stringify(r) }] } });
    } catch (e) {
      return out({ id, result: { isError: true, content: [{ type: "text", text: String((e && e.message) || e) }] } });
    }
  }
  out({ id, error: { code: -32601, message: "method not found" } });
}

let buf = "";
if (require.main === module) process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line) {
      try {
        Promise.resolve(handle(JSON.parse(line))).catch(() => {});
      } catch (e) {}
    }
  }
});

module.exports = { listContexts, readContext, searchContext, loadIndex, markdownSections, negotiateProtocolVersion, normalizeBudget, resolveSource, TOOLS, loadState, normalizeState, stateOf, setContextState, pinContext, pruneContext };
