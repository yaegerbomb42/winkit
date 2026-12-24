// Repo-map context (Step 67, 2026-12-22): symbol graph + PageRank
// token-budgeted repository map for agent context.
//
// Concept attribution: the "repo map" idea — rank files by a reference
// graph and render only the top definitions that fit a token budget —
// follows Aider's repo-map design (Aider, Apache-2.0,
// https://github.com/Aider-AI/aider). This is an original implementation
// written for Winkit; no Aider code is copied. Aider uses tree-sitter for
// parsing; this module deliberately adds NO dependency, so extraction is
// lexer/regex-grade (declaration lines + import statements), named as
// such: it can miss computed/dynamic definitions and can be fooled by
// declarations inside strings/comments. Signatures are constructed from
// captured names/parameters only — file bodies and initializer values
// (where secrets live) are never rendered.
//
// Why: the existing code-loop buildRepoMap walks the tree in readdir
// order, caps at 200 files, and silently omits the rest with no token
// budget (measured on server/winkit: 853 files, 653 silently omitted,
// 5,091 map tokens, hub context-os.mjs at position 68). This module is
// the pure in-memory core: callers supply {path, content} entries (disk
// walking stays with the jailed code-loop walker), ranking is PageRank
// over the resolved import graph, rendering respects a hard token cap,
// and every truncation/skip is counted in the result — never silent.

export const REPO_MAP_VERSION = "1.0.0";

export const REPO_MAP_LIMITS = Object.freeze({
  maxFiles: 2_000,          // entries considered; excess counted omitted
  maxBytesPerFile: 256_000, // parse window per file; excess truncated
  maxTotalBytes: 16_000_000,
  maxSymbolsPerFile: 64,
  maxLineChars: 4_000,      // longer lines (minified) are not scanned
  maxSkippedListed: 32,     // skipped[] detail cap; count stays exact
  defaultTokenBudget: 1_024,
  minTokenBudget: 16,
  maxTokenBudget: 64_000,
});

/** Same chars/4 estimator family as context-os; kept local so this
 *  module has zero imports and can run anywhere (daemon, browser, CLI). */
export function estimateTokens(text) {
  return Math.ceil(String(text ?? "").length / 4);
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const IDENT = "[A-Za-z_$][A-Za-z0-9_$]*";

/** Strip parameter defaults/annotations so signatures carry names only. */
function cleanParams(raw) {
  if (!raw) return "";
  return raw.split(",").map((p) => p.trim()
    .replace(/=.*$/, "").replace(/:.*$/, "").replace(/["'`][^"'`]*["'`]/g, "").replace(/\s+/g, " ").trim())
    .filter(Boolean).join(", ").slice(0, 120);
}

const JS_DECLS = [
  { kind: "function", re: new RegExp(
    `^(export\\s+)?(?:default\\s+)?(?:async\\s+)?function\\*?\\s+(${IDENT})\\s*\\(([^)]*)\\)`) },
  { kind: "class", re: new RegExp(
    `^(export\\s+)?(?:default\\s+)?(?:abstract\\s+)?class\\s+(${IDENT})(?:\\s+extends\\s+(${IDENT}))?`) },
  { kind: "interface", re: new RegExp(`^(export\\s+)?interface\\s+(${IDENT})`) },
  { kind: "type", re: new RegExp(`^(export\\s+)?type\\s+(${IDENT})\\s*[=<]`) },
  { kind: "enum", re: new RegExp(`^(export\\s+)?(?:const\\s+)?enum\\s+(${IDENT})`) },
  { kind: "const", re: new RegExp(
    `^(export\\s+)?(?:const|let|var)\\s+(${IDENT})\\s*(?::[^=]+)?=\\s*(?:async\\s*)?\\(([^)]*)\\)\\s*=>`) },
  { kind: "const", re: new RegExp(`^(export\\s+)?(?:const|let|var)\\s+(${IDENT})\\b`) },
];
const PY_DECLS = [
  { kind: "function", re: new RegExp(`^(\\s*)(?:async\\s+)?def\\s+(${IDENT})\\s*\\(([^)]*)\\)`) },
  { kind: "class", re: new RegExp(`^(\\s*)class\\s+(${IDENT})\\s*(?:\\(([^)]*)\\))?`) },
];

function signatureFor(kind, name, params, extra) {
  if (kind === "function") return `${name}(${cleanParams(params)})`;
  if (kind === "class") return extra ? `class ${name} extends ${extra}` : `class ${name}`;
  if (kind === "const" && params !== undefined) return `${name}(${cleanParams(params)})`;
  return `${kind} ${name}`;
}

/**
 * Extract declaration symbols from source text (lexer-grade, see header).
 * Returns [{name, kind, exported, line, signature}] in definition order.
 * Lines longer than maxLineChars are not scanned (minified blobs);
 * opts.onLongLine, if given, is called for each such line.
 */
export function extractSymbols(path, content, opts = {}) {
  const maxSymbols = clamp(Math.floor(opts.maxSymbolsPerFile)
    || REPO_MAP_LIMITS.maxSymbolsPerFile, 1, 512);
  const maxLine = opts.maxLineChars || REPO_MAP_LIMITS.maxLineChars;
  const isPy = String(path).endsWith(".py");
  const decls = isPy ? PY_DECLS : JS_DECLS;
  const out = [], seen = new Set();
  const lines = String(content ?? "").split("\n");
  for (let i = 0; i < lines.length && out.length < maxSymbols; i++) {
    const raw = lines[i];
    if (raw.length > maxLine) { opts.onLongLine?.(); continue; }
    // JS/TS: top-level declarations only (column 0) — indented locals
    // inside function bodies are noise, not map material. Python keeps
    // indentation so class methods are captured.
    if (!isPy && /^\s/.test(raw)) continue;
    const line = raw;
    for (const { kind, re } of decls) {
      const m = re.exec(line);
      if (!m) continue;
      const name = m[2];
      if (!name || seen.has(name)) break;
      seen.add(name);
      const exported = isPy ? !name.startsWith("_") : Boolean(m[1]);
      out.push({ name, kind, exported, line: i + 1,
        signature: signatureFor(kind, name, m[3], kind === "class" ? m[3] : undefined) });
      break;
    }
  }
  // `export { a, b as c }` marks already-found symbols exported.
  if (!isPy) {
    for (const m of String(content ?? "").matchAll(/export\s*\{([^}]{0,2000})\}/g)) {
      for (const part of m[1].split(",")) {
        const local = part.trim().split(/\s+as\s+/)[0]?.trim();
        const sym = out.find((s) => s.name === local);
        if (sym) sym.exported = true;
      }
    }
  }
  return out;
}

/**
 * Extract import references: [{specifier, names, external}].
 * JS/TS: import/export-from/require/dynamic-import. Python: import/from.
 * Bare specifiers (node:fs, react, os) are external — counted, not graphed.
 */
export function extractReferences(path, content, opts = {}) {
  const maxLine = opts.maxLineChars || REPO_MAP_LIMITS.maxLineChars;
  const isPy = String(path).endsWith(".py");
  const refs = [];
  const push = (specifier, names) => {
    if (!specifier || specifier.length > 512) return;
    const external = isPy ? !specifier.startsWith(".")
      : !(specifier.startsWith("./") || specifier.startsWith("../"));
    refs.push({ specifier, names: names.slice(0, 64), external });
  };
  for (const raw of String(content ?? "").split("\n")) {
    if (raw.length > maxLine) continue;
    const line = raw.trim();
    if (isPy) {
      let m = /^from\s+(\.[\w.]*|[\w.]+)\s+import\s+(.+)$/.exec(line);
      if (m) { push(m[1], m[2].replace(/[()]/g, "").split(",")
        .map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean)); continue; }
      m = /^import\s+([\w.]+)/.exec(line);
      if (m) push(m[1], []);
      continue;
    }
    let m = new RegExp(
      `^(?:import|export)\\s+(?:type\\s+)?(?:\\{([^}]*)\\}|(${IDENT})|\\*\\s+as\\s+${IDENT})?\\s*(?:,\\s*\\{([^}]*)\\})?\\s*from\\s*["']([^"']+)["']`)
      .exec(line);
    if (m) {
      const names = [m[1], m[3]].filter(Boolean).join(",").split(",")
        .map((s) => s.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0])
        .filter((s) => s && s !== "default");
      if (m[2]) names.push("default");
      push(m[4], names); continue;
    }
    m = /^import\s*["']([^"']+)["']/.exec(line);
    if (m) { push(m[1], []); continue; }
    for (const r of line.matchAll(/(?:require|import)\s*\(\s*["']([^"']+)["']\s*\)/g))
      push(r[1], []);
  }
  return refs.slice(0, 512);
}

/**
 * Weighted PageRank with dangling-node redistribution.
 * nodes: string[]; edges: [{from, to, weight}]; opts: {damping,
 * iterations, personalization: Map|object node->weight}.
 * Returns Map node->score summing to 1 (empty map for no nodes).
 * Deterministic: node order is sorted internally for tie stability.
 */
export function pageRank(nodes, edges, opts = {}) {
  const ids = [...new Set(nodes)].sort();
  const n = ids.length;
  const scores = new Map();
  if (n === 0) return scores;
  const damping = clamp(Number(opts.damping) || 0.85, 0.5, 0.99);
  const maxIter = clamp(Math.floor(opts.iterations) || 100, 1, 1000);
  const idx = new Map(ids.map((id, i) => [id, i]));
  const out = ids.map(() => []), outWeight = new Float64Array(n);
  for (const e of edges ?? []) {
    const f = idx.get(e.from), t = idx.get(e.to);
    if (f === undefined || t === undefined || f === t) continue;
    const w = clamp(Number(e.weight) || 1, 0.01, 1000);
    out[f].push([t, w]); outWeight[f] += w;
  }
  // Teleport vector: uniform, or biased by personalization weights.
  const teleport = new Float64Array(n).fill(1 / n);
  const pers = opts.personalization;
  if (pers) {
    let total = 0;
    const weights = new Float64Array(n);
    for (const [id, w] of (pers instanceof Map ? pers : Object.entries(pers))) {
      const i = idx.get(id), v = Number(w);
      if (i !== undefined && Number.isFinite(v) && v > 0) { weights[i] += v; total += v; }
    }
    if (total > 0) for (let i = 0; i < n; i++)
      teleport[i] = 0.5 / n + 0.5 * (weights[i] / total);
  }
  let rank = Float64Array.from(teleport);
  for (let iter = 0; iter < maxIter; iter++) {
    const next = new Float64Array(n);
    let dangling = 0;
    for (let i = 0; i < n; i++) if (outWeight[i] === 0) dangling += rank[i];
    for (let i = 0; i < n; i++)
      next[i] = (1 - damping) * teleport[i] + damping * dangling * teleport[i];
    for (let f = 0; f < n; f++) {
      if (outWeight[f] === 0) continue;
      const share = damping * rank[f] / outWeight[f];
      for (const [t, w] of out[f]) next[t] += share * w;
    }
    let delta = 0;
    for (let i = 0; i < n; i++) delta += Math.abs(next[i] - rank[i]);
    rank = next;
    if (delta < 1e-9) break;
  }
  ids.forEach((id, i) => scores.set(id, rank[i]));
  return scores;
}

/** Normalize an entry path; returns null for absolute/escaping/malformed. */
function normalizePath(p) {
  if (typeof p !== "string" || !p || p.length > 1024 || p.includes("\0")) return null;
  const clean = p.replace(/\\/g, "/").replace(/^\.\//, "");
  if (clean.startsWith("/") || /^[A-Za-z]:/.test(clean)) return null;
  const parts = [];
  for (const seg of clean.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") return null;
    parts.push(seg);
  }
  return parts.length ? parts.join("/") : null;
}

const RESOLVE_EXTS = ["", ".mjs", ".js", ".ts", ".tsx", ".jsx", ".cjs", ".py",
  "/index.mjs", "/index.js", "/index.ts", "/__init__.py"];

/** Resolve a relative specifier against the entry set; null if unresolved. */
function resolveParts(fromPath, specifier, pathSet) {
  const isPy = fromPath.endsWith(".py");
  const parts = fromPath.split("/").slice(0, -1);
  if (isPy) {
    // ".mod" / "..pkg.mod" relative imports
    const dots = specifier.match(/^\.+/)?.[0].length ?? 0;
    for (let i = 1; i < dots; i++) parts.pop();
    const rest = specifier.slice(dots).split(".").filter(Boolean);
    const base = [...parts, ...rest].join("/");
    for (const ext of [".py", "/__init__.py", ""])
      if (pathSet.has(base + ext)) return base + ext;
    return null;
  }
  for (const seg of specifier.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") { if (!parts.length) return null; parts.pop(); continue; }
    parts.push(seg);
  }
  const base = parts.join("/");
  for (const ext of RESOLVE_EXTS) if (pathSet.has(base + ext)) return base + ext;
  // TS convention: "./x.js" may mean x.ts on disk
  if (/\.(js|mjs|cjs)$/.test(base)) {
    const stem = base.replace(/\.(js|mjs|cjs)$/, "");
    for (const ext of [".ts", ".tsx", ".mts"]) if (pathSet.has(stem + ext)) return stem + ext;
  }
  return null;
}

/**
 * Build a ranked, token-budgeted repo map from in-memory entries.
 * entries: [{path, content}]. opts: {tokenBudget, focusPaths, damping,
 * maxFiles, maxBytesPerFile, maxTotalBytes, maxSymbolsPerFile}.
 * Result text NEVER exceeds tokenBudget (chars/4 estimator); every
 * omitted/skipped/truncated item is counted. Deterministic regardless
 * of input order (entries sorted by path; duplicate path: first wins).
 */
export function buildRepoMap(entries, opts = {}) {
  const L = REPO_MAP_LIMITS;
  const tokenBudget = clamp(Math.floor(opts.tokenBudget) || L.defaultTokenBudget,
    L.minTokenBudget, L.maxTokenBudget);
  const maxFiles = clamp(Math.floor(opts.maxFiles) || L.maxFiles, 1, 20_000);
  const maxBytesPerFile = clamp(Math.floor(opts.maxBytesPerFile)
    || L.maxBytesPerFile, 1024, 4_000_000);
  const maxTotalBytes = clamp(Math.floor(opts.maxTotalBytes)
    || L.maxTotalBytes, 4096, 256_000_000);
  const list = Array.isArray(entries) ? entries : [];
  const truncated = { oversizeFiles: 0, longLines: 0, symbolCaps: 0,
    totalBytesCap: 0, excessFiles: 0 };
  const skipped = [];
  let skippedCount = 0;
  const skip = (path, reason) => {
    skippedCount++;
    if (skipped.length < L.maxSkippedListed) skipped.push({ path, reason });
  };

  // Stable order + duplicate handling before any cap, so caps are fair.
  const normalized = [];
  const seenPaths = new Set();
  const sorted = [...list].sort((a, b) =>
    String(a?.path ?? "").localeCompare(String(b?.path ?? "")));
  for (const entry of sorted) {
    const path = normalizePath(entry?.path);
    if (!path) { skip(String(entry?.path ?? "?").slice(0, 128), "bad-path"); continue; }
    if (seenPaths.has(path)) { skip(path, "duplicate"); continue; }
    seenPaths.add(path);
    if (typeof entry.content !== "string") { skip(path, "no-content"); continue; }
    normalized.push({ path, content: entry.content });
  }
  if (normalized.length > maxFiles) {
    truncated.excessFiles = normalized.length - maxFiles;
    normalized.length = maxFiles;
  }

  const files = [];
  let totalBytes = 0;
  for (const { path, content } of normalized) {
    if (totalBytes >= maxTotalBytes) { truncated.totalBytesCap++; continue; }
    let text = content;
    if (text.length > maxBytesPerFile) {
      truncated.oversizeFiles++;
      text = text.slice(0, maxBytesPerFile);
    }
    totalBytes += text.length;
    if (text.slice(0, 8192).includes("\0")) { skip(path, "binary"); continue; }
    const symbols = extractSymbols(path, text, {
      maxSymbolsPerFile: opts.maxSymbolsPerFile,
      onLongLine: () => { truncated.longLines++; },
    });
    if (symbols.length >= (opts.maxSymbolsPerFile || L.maxSymbolsPerFile))
      truncated.symbolCaps++;
    files.push({ path, symbols,
      references: extractReferences(path, text),
      bytes: content.length });
  }

  const pathSet = new Set(files.map((f) => f.path));
  const edges = [];
  let externalRefs = 0, unresolvedRefs = 0;
  for (const f of files) {
    const byTarget = new Map();
    for (const ref of f.references) {
      if (ref.external) { externalRefs++; continue; }
      const target = resolveParts(f.path, ref.specifier, pathSet);
      if (!target) { unresolvedRefs++; continue; }
      if (target === f.path) continue;
      byTarget.set(target, (byTarget.get(target) ?? 0) + 1 + ref.names.length);
    }
    for (const [to, weight] of byTarget) edges.push({ from: f.path, to, weight });
    f.refs = byTarget.size;
    delete f.references;
  }

  const focus = Array.isArray(opts.focusPaths)
    ? opts.focusPaths.map(normalizePath).filter((p) => p && pathSet.has(p)) : [];
  const scores = pageRank(files.map((f) => f.path), edges, {
    damping: opts.damping,
    personalization: focus.length
      ? new Map(focus.map((p) => [p, 1])) : undefined,
  });
  for (const f of files) f.score = scores.get(f.path) ?? 0;
  files.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  files.forEach((f, i) => { f.rank = i + 1; });

  // Render greedily by rank under a hard cap. Reserve room for the
  // omission footer first so the footer itself never breaks the budget.
  const footerFor = (omitted) => omitted > 0
    ? `… ${omitted} file(s) omitted (token budget ${tokenBudget})` : "";
  const reserve = estimateTokens(footerFor(files.length)) + 1;
  const lines = [];
  let used = 0, included = 0, symbolsOmitted = 0;
  for (const f of files) {
    const syms = [...f.symbols]
      .sort((a, b) => Number(b.exported) - Number(a.exported)
        || a.line - b.line)
      .map((s) => s.signature);
    // Ladder: full symbol list, then exported-first prefixes, then
    // path-only — a hub file must never eat the whole budget alone.
    let placed = false;
    const capRendered = clamp(Math.floor(opts.maxSymbolsRendered) || 12, 1, 64);
    for (const take of [Math.min(syms.length, capRendered), 8, 4, 2, 1, 0]) {
      if (take > syms.length) continue;
      const shown = syms.slice(0, take);
      const line = shown.length ? `${f.path} :: ${shown.join(", ")}` : f.path;
      const cost = estimateTokens(line) + 1;
      if (used + cost + reserve <= tokenBudget) {
        lines.push(line); used += cost; included++;
        symbolsOmitted += syms.length - shown.length;
        placed = true; break;
      }
    }
    if (!placed) symbolsOmitted += syms.length;
  }
  const omittedFiles = files.length - included;
  if (omittedFiles > 0) lines.push(footerFor(omittedFiles));
  let text = lines.join("\n");
  // Hard guarantee even for pathological budgets/paths.
  if (estimateTokens(text) > tokenBudget)
    text = text.slice(0, tokenBudget * 4);

  return {
    version: REPO_MAP_VERSION,
    text, tokens: estimateTokens(text), tokenBudget,
    files, totalFiles: files.length, includedFiles: included,
    omittedFiles, symbolsOmitted, skipped, skippedCount, truncated,
    graph: { nodes: files.length, edges: edges.length,
      externalRefs, unresolvedRefs },
  };
}
