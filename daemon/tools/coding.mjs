/**
 * Minimal efficient coding tools: AST-ish slice, exact patch, grep.
 * Goal vs Claude Code: send the model the smallest sufficient code slice,
 * not whole files. Slice = symbol definition + signature context, with
 * measured token savings. Pure functions; fs access is root-jailed.
 */
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomicSync } from "../core/atomic-files.mjs";
import { seekSequenceDetailed } from "./seek-sequence.mjs";

export const estimateTokens = (s) => Math.ceil(String(s).length / 4);

/** Jail a relative path inside root; throws on traversal/symlink escape. */
export function jailPath(root, rel) {
  const base = fs.realpathSync(root);
  const target = path.resolve(base, String(rel || ""));
  if (target !== base && !target.startsWith(base + path.sep)) throw new Error("path escapes workspace root");
  // A not-yet-existing target under a symlinked directory would be written
  // through the link, outside the jail. Resolve the nearest existing
  // ancestor (lstat, so a dangling final symlink is seen too) and require
  // its real path to stay inside; only the non-existing tail is lexical.
  let ancestor = target;
  const tail = [];
  for (;;) {
    let st = null;
    try { st = fs.lstatSync(ancestor); } catch { /* does not exist: keep walking up */ }
    if (st) {
      let real;
      try { real = fs.realpathSync(ancestor); }
      catch { throw new Error("symlink escapes workspace root"); } // dangling link
      if (real !== base && !real.startsWith(base + path.sep)) throw new Error("symlink escapes workspace root");
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    }
    const parent = path.dirname(ancestor);
    if (parent === ancestor) throw new Error("path escapes workspace root");
    tail.push(path.basename(ancestor));
    ancestor = parent;
  }
}

const JS_DEF = /^\s*(?:export\s+)?(?:async\s+)?(?:function\s+(\w+)|class\s+(\w+)|const\s+(\w+)\s*=\s*(?:async\s*)?\()/;
const PY_DEF = /^\s*(?:async\s+)?(?:def|class)\s+(\w+)/;

/** List top-level-ish symbols with line ranges (brace/indent bounded). */
export function listSymbols(source, lang = "js") {
  const lines = String(source).split("\n"), out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(lang === "py" ? PY_DEF : JS_DEF);
    if (!m) continue;
    const name = m[1] || m[2] || m[3];
    let end = i;
    if (lang === "py") {
      const indent = lines[i].match(/^\s*/)[0].length;
      while (end + 1 < lines.length && (lines[end + 1].trim() === "" || lines[end + 1].match(/^\s*/)[0].length > indent)) end++;
    } else {
      let depth = 0, seen = false;
      for (let j = i; j < lines.length; j++) {
        for (const ch of lines[j]) { if (ch === "{") { depth++; seen = true; } else if (ch === "}") depth--; }
        end = j;
        if (seen && depth <= 0) break;
        if (!seen && /;\s*$/.test(lines[j])) break;
      }
    }
    out.push({ name, startLine: i + 1, endLine: end + 1 });
  }
  return out;
}

/**
 * Slice one symbol (or line range) out of source.
 * Returns slice + token accounting vs whole file — the efficiency claim
 * is measured per call, never asserted globally.
 */
export function astSlice(source, { symbol = null, startLine = null, endLine = null, lang = "js", contextLines = 2 } = {}) {
  const lines = String(source).split("\n");
  let start, end, name = symbol;
  if (symbol) {
    const sym = listSymbols(source, lang).find((s) => s.name === symbol);
    if (!sym) throw new Error("symbol not found: " + symbol);
    start = sym.startLine; end = sym.endLine;
  } else if (startLine) { start = startLine; end = endLine || startLine; }
  else throw new Error("astSlice needs symbol or startLine");
  const from = Math.max(1, start - contextLines), to = Math.min(lines.length, end + contextLines);
  const slice = lines.slice(from - 1, to).join("\n");
  const fileTokens = estimateTokens(source), sliceTokens = estimateTokens(slice);
  return {
    symbol: name, startLine: from, endLine: to, slice,
    sliceTokens, fileTokens,
    tokenReductionPct: fileTokens ? Math.round((1 - sliceTokens / fileTokens) * 1000) / 10 : 0,
  };
}

/**
 * Locate and apply one patch. Exact unique-string match first (unchanged
 * behavior). If the anchor is absent, fall back to a whole-line fuzzy match
 * (ported from OpenAI Codex seek_sequence, Apache-2.0 — see seek-sequence.mjs):
 * trailing-space, indentation, then typographic-punctuation drift. The fuzzy
 * path still refuses ambiguity (a second match at any level) and reports
 * `match: "fuzzy:<level>"` so callers never mistake drift for an exact edit.
 */
export function applyPatchDetailed(source, { find, replace }, { fuzzy = true } = {}) {
  if (typeof find !== "string" || !find) throw new Error("patch find required");
  const first = source.indexOf(find);
  if (first >= 0) {
    if (source.indexOf(find, first + 1) >= 0) throw new Error("patch anchor not unique");
    return { text: source.slice(0, first) + replace + source.slice(first + find.length), match: "exact" };
  }
  if (!fuzzy) throw new Error("patch anchor not found");
  const lines = source.split("\n");
  const pattern = find.split("\n");
  const trailingNl = find.endsWith("\n");
  if (trailingNl) pattern.pop();
  const hit = seekSequenceDetailed(lines, pattern, 0, false);
  if (!hit || pattern.every((l) => l.trim() === "")) throw new Error("patch anchor not found");
  if (seekSequenceDetailed(lines, pattern, hit.index + 1, false)) throw new Error("patch anchor not unique");
  const repl = String(replace).split("\n");
  if (trailingNl && repl[repl.length - 1] === "") repl.pop();
  const out = [...lines.slice(0, hit.index), ...repl, ...lines.slice(hit.index + pattern.length)];
  return { text: out.join("\n"), match: `fuzzy:${hit.level}` };
}

// Fuzzy whole-line matching ignores indentation, which is semantic in these files:
// a re-indented replacement could silently change meaning, so they stay exact-only.
export const WHITESPACE_SIGNIFICANT = /(^|\/)(Makefile|GNUmakefile|Dockerfile)$|\.(py|pyi|ya?ml|mk|coffee|haml|pug|slim)$/i;

/** Unique-anchor patch (exact, then fuzzy whole-line). Refuses ambiguous or absent anchors. */
export function applyPatch(source, patch) {
  return applyPatchDetailed(source, patch).text;
}

/**
 * Apply one or more unique-anchor patches as a single transaction.
 * All anchors are validated in memory first; any failure writes nothing.
 * Writes use temp+rename. If a later write fails, earlier files are restored.
 */
export function applyPatchesAtomic(root, patches) {
  if (!Array.isArray(patches) || patches.length === 0) throw new Error("patches required");
  const planned = [];
  const seen = new Map();
  for (const p of patches) {
    const file = String(p.file || "");
    const abs = jailPath(root, file);
    const before = seen.has(abs) ? seen.get(abs).after : fs.readFileSync(abs, "utf8");
    const { text: after, match } = applyPatchDetailed(before, { find: p.find, replace: p.replace }, { fuzzy: !WHITESPACE_SIGNIFICANT.test(file) });
    const rec = { file, abs, before: seen.has(abs) ? seen.get(abs).before : before, after, match };
    seen.set(abs, rec);
  }
  for (const rec of seen.values()) planned.push(rec);
  const written = [];
  try {
    for (const rec of planned) {
      writeFileAtomicSync(rec.abs, rec.after, { mode: 0o644 });
      written.push(rec);
    }
  } catch (e) {
    for (const rec of written) {
      try { writeFileAtomicSync(rec.abs, rec.before, { mode: 0o644 }); } catch { /* restore best-effort */ }
    }
    throw e;
  }
  return planned.map((rec) => ({
    file: rec.file,
    bytesBefore: rec.before.length,
    bytesAfter: rec.after.length,
    match: rec.match,
  }));
}

// Grep ceilings. The tool schema declares maxResults <= 200, but the handler
// passes agent input straight through, so the caps must be enforced here —
// a caller-supplied maxFileBytes/maxResults used to lift them entirely
// (measured: 3MiB file read whole, 300 hits vs the declared 200 maximum).
// Scan budget is an estimate: grep runs synchronously on the daemon event
// loop, so total files/bytes read per call are bounded and truncation is
// reported instead of silently returning a partial "no matches".
export const GREP_MAX_RESULTS = 200;
export const GREP_MAX_FILE_BYTES = 512 * 1024;
export const GREP_MAX_PATTERN_CHARS = 512;
export const GREP_MAX_SCAN_FILES = 2000;
export const GREP_MAX_SCAN_BYTES = 8 * 1024 * 1024;

const clampCap = (value, fallback, ceiling) =>
  Number.isFinite(value) && value > 0 ? Math.min(Math.floor(value), ceiling) : fallback;

/** Bounded grep over a jailed tree. Skips node_modules/.git, caps results. */
export function grepTree(root, { pattern, maxResults = 50, maxFileBytes = GREP_MAX_FILE_BYTES } = {}) {
  if (typeof pattern !== "string" || !pattern) throw new Error("pattern required");
  if (pattern.length > GREP_MAX_PATTERN_CHARS) throw new Error("pattern too long (max " + GREP_MAX_PATTERN_CHARS + " chars)");
  // A nested quantifier like (a+)+ backtracks exponentially on a long line
  // and a synchronous RegExp test cannot be interrupted once started.
  if (/\([^()]*[+*][^()]*\)\s*(?:[+*]|\{\d)/.test(pattern)) throw new Error("nested quantifier in pattern refused (catastrophic backtracking risk)");
  const resultCap = clampCap(maxResults, 50, GREP_MAX_RESULTS);
  const fileCap = clampCap(maxFileBytes, GREP_MAX_FILE_BYTES, GREP_MAX_FILE_BYTES);
  const re = new RegExp(pattern), base = fs.realpathSync(root), hits = [];
  let scannedFiles = 0, scannedBytes = 0, truncatedReason = null;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (truncatedReason) return;
      if (hits.length >= resultCap) { truncatedReason = "result cap " + resultCap; return; }
      if (e.name === "node_modules" || e.name === ".git") continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        const size = fs.statSync(p).size;
        if (size > fileCap) continue;
        if (scannedFiles >= GREP_MAX_SCAN_FILES || scannedBytes + size > GREP_MAX_SCAN_BYTES) {
          truncatedReason = "scan budget (" + GREP_MAX_SCAN_FILES + " files / " + GREP_MAX_SCAN_BYTES + " bytes)";
          return;
        }
        scannedFiles++;
        scannedBytes += size;
        const text = fs.readFileSync(p, "utf8");
        text.split("\n").forEach((line, i) => {
          if (hits.length < resultCap && re.test(line))
            hits.push({ file: path.relative(base, p), line: i + 1, text: line.trim().slice(0, 200) });
        });
      }
    }
  };
  walk(base);
  if (!truncatedReason && hits.length >= resultCap) truncatedReason = "result cap " + resultCap;
  return { hits, truncated: !!truncatedReason, truncatedReason, scannedFiles, scannedBytes };
}

export function codingTools(root) {
  const langOf = (f) => (f.endsWith(".py") ? "py" : "js");
  return [
    {
      id: "code.ast_slice", category: "coding", status: "implemented", version: "1.0.0",
      description: "Extract one symbol/line-range slice from a workspace file with measured token savings vs whole file.",
      permissions: ["fs:read"], costCredits: 0, latencyP50Ms: 5, latencyP95Ms: 50, reliability: 0.98,
      verification: "slice bounds + token accounting returned",
      input: { type: "object", required: ["file"], properties: { file: { type: "string" }, symbol: { type: "string" }, startLine: { type: "integer", minimum: 1 }, endLine: { type: "integer", minimum: 1 } } },
      output: { type: "object", required: ["slice", "sliceTokens", "fileTokens"] },
      handler: ({ file, ...rest }) => astSlice(fs.readFileSync(jailPath(root, file), "utf8"), { ...rest, lang: langOf(file) }),
    },
    {
      id: "code.symbols", category: "coding", status: "implemented", version: "1.0.0",
      description: "List symbols with line ranges in a workspace file so the agent slices instead of reading whole files.",
      permissions: ["fs:read"], costCredits: 0, latencyP50Ms: 5, latencyP95Ms: 50, reliability: 0.97,
      verification: "symbol ranges within file bounds",
      input: { type: "object", required: ["file"], properties: { file: { type: "string" } } },
      output: { type: "object", required: ["symbols"] },
      handler: ({ file }) => ({ symbols: listSymbols(fs.readFileSync(jailPath(root, file), "utf8"), langOf(file)) }),
    },
    {
      id: "code.patch", category: "coding", status: "implemented", version: "1.0.0",
      description: "Apply an exact unique-anchor patch inside the workspace; refuses ambiguous anchors, writes atomically.",
      permissions: ["fs:read", "fs:write"], costCredits: 0, latencyP50Ms: 10, latencyP95Ms: 100, reliability: 0.96,
      verification: "anchor uniqueness pre-check; caller runs tests after",
      input: { type: "object", required: ["file", "find", "replace"], properties: { file: { type: "string" }, find: { type: "string", minLength: 1 }, replace: { type: "string" } } },
      output: { type: "object", required: ["file", "bytesBefore", "bytesAfter"] },
      handler: ({ file, find, replace }) => applyPatchesAtomic(root, [{ file, find, replace }])[0],
    },
    {
      id: "code.grep", category: "coding", status: "implemented", version: "1.0.0",
      description: "Bounded regex grep over the jailed workspace tree, skipping node_modules and .git, capped results.",
      permissions: ["fs:read"], costCredits: 0, latencyP50Ms: 20, latencyP95Ms: 500, reliability: 0.97,
      verification: "hits carry file+line provenance",
      input: { type: "object", required: ["pattern"], properties: { pattern: { type: "string", minLength: 1 }, maxResults: { type: "integer", minimum: 1, maximum: 200 } } },
      output: { type: "object", required: ["hits"] },
      handler: ({ pattern, maxResults } = {}) => grepTree(root, { pattern, maxResults }),
    },
  ];
}
