#!/usr/bin/env node
// CATCHAUDIT (builder-27) — silent-catch hunter for WINKIT. Pure Node builtins, no deps, no AST parser.
//
// PURPOSE
//   QA-07 counted 315 silent catches (203 empty `catch{}` + 112 `.catch(()=>{})`, 72 files).
//   This tool turns that number into a sequenced, logging-only hardening plan: it finds
//   empty/no-op catch handlers in the shipped code, guesses the enclosing function,
//   and tiers each hit HIGH / MEDIUM / LOW by a documented heuristic.
//
// DEFAULT SCOPE (per assignment)
//   public/winkit.mjs, scripts/*.mjs, shared/*.mjs, src/**/*.{ts,tsx,mjs}
//   (node_modules, .next, _next, sprint skipped). `--include-tests` / `--include-vm`
//   widen the scope to tests/*.mjs and vm/*.{cjs,mjs,js} for reconciliation with QA-07.
//
// DETECTION (regex + brace-matching, honestly limited — see LIMITATIONS in --help/json)
//   empty-catch: `catch{}`, `catch (e) {}`, `catch { /* only comments/whitespace */ }`
//   noop-catch:  `.catch(()=>{})`, `.catch(()=>undefined)`, `.catch(() => null)`,
//                `.catch(e => { return; })`, `.catch(function(){})` style handlers.
//   Brace/paren matching skips strings and comments. Matches inside string literals
//   (e.g. the embedded VM sources on public/winkit.mjs:9024) are NOT reported as hits;
//   they are counted separately as `stringLiteralMatches`. Matches inside comments
//   ARE reported, tier LOW.
//
// RISK TIERS (heuristic, adjustable via --high-keywords, comma-separated replacement list)
//   HIGH   — executable hit in public/winkit.mjs whose 40-line look-back window
//            (incl. the hit line and guessed context name) matches a high keyword:
//            auth|session|pair|secret|vault|token|listen|spawn|writeFile|mkdir
//   MEDIUM — other executable daemon code, and executable src/scripts/shared code
//            (security-adjacent paths are flagged in the reason but stay MEDIUM by rule)
//   LOW    — hit inside a comment, tests/fixtures (when included), or src/components UI code
//
// EXIT CODES: 0 report-only (default) / no gate tripped · 1 --fail-above gate tripped ·
//             2 usage error. --fail-above accepts a tier (HIGH|MEDIUM|LOW: fail if any
//             hit at-or-above that tier) or an integer N (fail if HIGH count > N).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

export const VERSION = "1.0.0";
const DEFAULT_HIGH_KEYWORDS = ["auth", "session", "pair", "secret", "vault", "token", "listen", "spawn", "writeFile", "mkdir"];
const TIER_RANK = { HIGH: 0, MEDIUM: 1, LOW: 2 };
const SCAN_EXT = new Set([".ts", ".tsx", ".mjs"]);

const HELP = `CATCHAUDIT ${VERSION} — silent-catch hunter (regex + brace matching, no AST)

Usage: node scripts/catchaudit.mjs [options]   (landed copy, builder-95)

Options:
  --json                Print JSON report to stdout instead of text.
  --json-out <path>     Also write the JSON report to path.
  --fail-above <tier|N> CI gate: tier HIGH|MEDIUM|LOW fails if any hit >= tier exists;
                        integer N fails if HIGH count > N. Default: report-only (exit 0).
  --high-keywords <csv> Replacement keyword list for HIGH tier (daemon only). Default:
                        auth,session,pair,secret,vault,token,listen,spawn,writeFile,mkdir
  --include-tests       Also scan tests/*.mjs (reconciliation with QA-07; tier LOW).
  --include-vm          Also scan vm/*.{cjs,mjs,js} (reconciliation with QA-07).
  --root <path>         App root (default: parent of scripts/).
  --max-sites-per-file <N>  Cap listed sites per file in text output (0 = all). Default: 0.
  -h, --help            Show this help.

Scope (default): public/winkit.mjs, scripts/*.mjs, shared/*.mjs, src/**/*.{ts,tsx,mjs}
  skipping node_modules/.next/_next/sprint.

Limitations (no AST parser): context is a nearest-preceding-function guess within 40 lines;
regex literals and template-literal \${} code can fool the string/comment ranges;
recognises only empty/no-op handler *shapes* (a catch that logs nothing but returns a
fallback is out of shape-scope and not reported); keyword tiering is lexical, not semantic.
`;

// ---------------------------------------------------------------- args
function parseArgs(argv) {
  const out = {
    json: false, jsonOut: null, failAbove: null, highKeywords: [...DEFAULT_HIGH_KEYWORDS],
    includeTests: false, includeVm: false, root: null, maxPerFile: 0, help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    let inline = null;
    const eq = a.indexOf("=");
    if (a.startsWith("--") && eq > 2) { inline = a.slice(eq + 1); a = a.slice(0, eq); }
    const val = (flag) => {
      const v = inline !== null ? inline : argv[++i];
      if (v === undefined) throw new Error(`missing value for ${flag}`);
      return v;
    };
    switch (a) {
      case "-h": case "--help": out.help = true; break;
      case "--json": out.json = true; break;
      case "--json-out": out.jsonOut = val(a); break;
      case "--fail-above": out.failAbove = val(a); break;
      case "--high-keywords": out.highKeywords = val(a).split(",").map(s => s.trim()).filter(Boolean); break;
      case "--include-tests": out.includeTests = true; break;
      case "--include-vm": out.includeVm = true; break;
      case "--root": out.root = val(a); break;
      case "--max-sites-per-file": {
        const n = Number(val(a));
        if (!Number.isInteger(n) || n < 0) throw new Error("--max-sites-per-file must be a non-negative integer");
        out.maxPerFile = n; break;
      }
      default: throw new Error(`unknown flag: ${a}\n\n${HELP}`);
    }
  }
  if (out.failAbove !== null) {
    const v = out.failAbove;
    if (/^\d+$/.test(v)) out.failAbove = { mode: "high-count", n: Number(v) };
    else if (["HIGH", "MEDIUM", "LOW"].includes(v.toUpperCase())) out.failAbove = { mode: "tier", tier: v.toUpperCase() };
    else throw new Error(`--fail-above must be HIGH|MEDIUM|LOW or an integer, got ${JSON.stringify(v)}`);
  }
  return out;
}
function appRoot(argRoot) {
  if (argRoot) return path.resolve(argRoot);
  const parent = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  return fs.existsSync(path.join(parent, "package.json")) ? parent : process.cwd();
}

// ---------------------------------------------------------------- file scope
function walk(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (["node_modules", ".next", "_next", "sprint", ".git"].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}
function scopedFiles(root, cfg) {
  const files = [];
  const add = (abs, group) => files.push({ abs, rel: path.relative(root, abs).split(path.sep).join("/"), group });
  const daemon = path.join(root, "public", "winkit.mjs");
  if (fs.existsSync(daemon)) add(daemon, "daemon");
  for (const p of walk(path.join(root, "scripts"))) if (p.endsWith(".mjs")) add(p, "scripts");
  for (const p of walk(path.join(root, "shared"))) if (p.endsWith(".mjs")) add(p, "shared");
  for (const p of walk(path.join(root, "src"))) if (SCAN_EXT.has(path.extname(p))) add(p, "src");
  if (cfg.includeTests) {
    for (const p of walk(path.join(root, "tests"))) if (p.endsWith(".mjs")) add(p, "tests");
  }
  if (cfg.includeVm) {
    for (const p of walk(path.join(root, "vm"))) if (/\.(cjs|mjs|js)$/.test(p)) add(p, "vm");
  }
  return files.sort((a, b) => a.rel.localeCompare(b.rel));
}

// ---------------------------------------------------------------- lexical ranges (comments / strings)
function commentStringRanges(text) {
  const ranges = []; // {start,end,kind:'comment'|'string'} sorted, non-overlapping
  let i = 0;
  while (i < text.length) {
    const c = text[i], n = text[i + 1];
    if (c === "/" && n === "/") {
      let j = text.indexOf("\n", i);
      if (j < 0) j = text.length;
      ranges.push({ start: i, end: j, kind: "comment" }); i = j;
    } else if (c === "/" && n === "*") {
      let j = text.indexOf("*/", i + 2);
      j = j < 0 ? text.length : j + 2;
      ranges.push({ start: i, end: j, kind: "comment" }); i = j;
    } else if (c === '"' || c === "'" || c === "`") {
      const q = c;
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === "\\") { j += 2; continue; }
        if (text[j] === q) { j++; break; }
        if (q !== "`" && text[j] === "\n") break; // unterminated string: stop at EOL
        j++;
      }
      ranges.push({ start: i, end: Math.min(j, text.length), kind: "string" });
      i = j;
    } else i++;
  }
  return ranges;
}
function rangeAt(ranges, idx) {
  let lo = 0, hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, r = ranges[mid];
    if (idx < r.start) hi = mid - 1;
    else if (idx >= r.end) lo = mid + 1;
    else return r;
  }
  return null;
}
// Advance past any comment/string range starting at/after i is handled by callers via rangeAt.
function findMatching(text, ranges, openIdx, open, close) {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const r = rangeAt(ranges, i);
    if (r && i >= r.start && i < r.end) { i = r.end - 1; continue; }
    if (text[i] === open) depth++;
    else if (text[i] === close) { depth--; if (depth === 0) return i; }
  }
  return -1;
}
function skipWsComments(text, ranges, i) {
  while (i < text.length) {
    if (/\s/.test(text[i])) { i++; continue; }
    const r = rangeAt(ranges, i);
    if (r && r.kind === "comment") { i = r.end; continue; }
    break;
  }
  return i;
}
function stripComments(text, ranges, baseOffset) {
  let out = "", i = 0;
  while (i < text.length) {
    const r = rangeAt(ranges, baseOffset + i);
    if (r && r.kind === "comment") { i = r.end - baseOffset; out += " "; continue; }
    out += text[i++];
  }
  return out;
}

// ---------------------------------------------------------------- context guess
const CTX_PATTERNS = [
  /\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/,
  /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function\b|\()/,
  /^\s*(?:export\s+)?(?:async\s+)?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{?\s*$/,
  /^\s*([A-Za-z_$][\w$]*)\s*:\s*(?:async\s+)?(?:function\b|\()/,
];
const CTX_EXCLUDE = new Set(["if", "for", "while", "switch", "catch", "return", "else", "try"]);
function guessContext(lines, hitLineIdx) {
  const floor = Math.max(0, hitLineIdx - 40);
  for (let i = hitLineIdx - 1; i >= floor; i--) {
    const line = lines[i];
    if (/^\s*\/\//.test(line)) continue;
    for (const re of CTX_PATTERNS) {
      const m = line.match(re);
      if (m && !CTX_EXCLUDE.has(m[1])) return { name: m[1], line: i + 1 };
    }
  }
  return { name: "(top-level/unknown)", line: null };
}

// ---------------------------------------------------------------- scanner
const NOOP_ARROW = /^(?:async\s*)?(?:\(\s*\)|\(\s*[_A-Za-z$][\w$]*\s*\)|[_A-Za-z$][\w$]*)\s*=>\s*(?:\{\s*\}|undefined|null|void\s+0|return\s*;?|return\s+undefined\s*;?)$/;
const NOOP_FUNC = /^(?:async\s*)?function\s*(?:[_A-Za-z$][\w$]*)?\s*\([^)]*\)\s*\{\s*\}$/;

function scanFile(root, cfg, file, lineStarts) {
  const text = fs.readFileSync(file.abs, "utf8");
  const lines = text.split("\n");
  const ranges = commentStringRanges(text);
  const hits = [];
  let stringLiteralMatches = 0;
  const lineOf = (idx) => {
    let lo = 0, hi = lineStarts.length - 1, ans = 0;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (lineStarts[mid] <= idx) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    return ans + 1;
  };
  const classify = (idx, kind, snippetSrc) => {
    const line = lineOf(idx);
    const inRange = rangeAt(ranges, idx);
    const inString = inRange?.kind === "string";
    const inComment = inRange?.kind === "comment";
    const ctx = guessContext(lines, line - 1);
    const window = lines.slice(Math.max(0, line - 41), line).join("\n");
    const matched = cfg.highKeywords.filter(k => new RegExp(k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i").test(window) || ctx.name.toLowerCase().includes(k.toLowerCase()));
    const reasons = [];
    let tier;
    const isDaemon = file.rel === "public/winkit.mjs";
    const isTest = file.group === "tests" || /\.test\./.test(file.rel);
    const isUi = file.rel.startsWith("src/components/");
    if (inComment) { tier = "LOW"; reasons.push("inside comment (not executable)"); }
    else if (isTest) { tier = "LOW"; reasons.push("test/fixture code"); }
    else if (isUi) { tier = "LOW"; reasons.push("UI component (src/components)"); }
    else if (isDaemon && matched.length) { tier = "HIGH"; reasons.push(`daemon + keyword(s): ${matched.join(", ")}`); }
    else if (isDaemon) { tier = "MEDIUM"; reasons.push("daemon code, no high keyword in 40-line context"); }
    else {
      tier = "MEDIUM"; reasons.push(`${file.group} code`);
      if (/(auth|session|secret|vault|pair|token)/i.test(file.rel)) reasons.push("security-adjacent path (HIGH candidate on review)");
    }
    if (matched.length && tier !== "HIGH") reasons.push(`keyword(s) nearby: ${matched.join(", ")}`);
    hits.push({
      file: file.rel, group: file.group, line, kind, tier, reasons,
      context: ctx.name, contextLine: ctx.line, matchedKeywords: matched,
      inComment: !!inComment, snippet: (snippetSrc || lines[line - 1] || "").trim().slice(0, 200),
    });
    return inString;
  };

  // (a) empty catch blocks: `catch` not preceded by '.'
  for (const m of text.matchAll(/\bcatch\b/g)) {
    const idx = m.index;
    const r = rangeAt(ranges, idx);
    if (r?.kind === "string") { stringLiteralMatches++; continue; }
    let p = idx - 1;
    while (p >= 0 && /\s/.test(text[p])) p--;
    if (text[p] === ".") continue; // promise .catch — handled below
    let i = skipWsComments(text, ranges, idx + 5);
    if (text[i] === "(") {
      const close = findMatching(text, ranges, i, "(", ")");
      if (close < 0) continue;
      i = skipWsComments(text, ranges, close + 1);
    }
    if (text[i] !== "{") continue;
    const close = findMatching(text, ranges, i, "{", "}");
    if (close < 0) continue;
    const inner = text.slice(i + 1, close);
    if (stripComments(inner, ranges, i + 1).trim() === "") classify(idx, "empty-catch");
  }

  // (b) no-op promise handlers: `.catch(...)`
  for (const m of text.matchAll(/\.catch\s*\(/g)) {
    const idx = m.index;
    const r = rangeAt(ranges, idx);
    if (r?.kind === "string") { stringLiteralMatches++; continue; }
    const open = text.indexOf("(", idx);
    const close = findMatching(text, ranges, open, "(", ")");
    if (close < 0) continue;
    const arg = stripComments(text.slice(open + 1, close), ranges, open + 1).trim().replace(/\s+/g, " ");
    if (NOOP_ARROW.test(arg) || NOOP_FUNC.test(arg)) classify(idx, "noop-catch");
  }
  return { hits, stringLiteralMatches, lines: lines.length };
}
function lineStartsOf(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return starts;
}

// ---------------------------------------------------------------- report
function summarize(allHits, files, stringMatches) {
  const by = (key) => { const o = {}; for (const h of allHits) o[h[key]] = (o[h[key]] ?? 0) + 1; return o; };
  const daemon = allHits.filter(h => h.file === "public/winkit.mjs");
  const byFile = {};
  for (const h of allHits) (byFile[h.file] ??= { total: 0, HIGH: 0, MEDIUM: 0, LOW: 0, "empty-catch": 0, "noop-catch": 0 }).total++;
  for (const h of allHits) { byFile[h.file][h.tier]++; byFile[h.file][h.kind]++; }
  return {
    filesScanned: files.length,
    total: allHits.length,
    byKind: by("kind"), byTier: by("tier"), byGroup: by("group"),
    daemon: { total: daemon.length, byKind: daemon.reduce((o, h) => ((o[h.kind] = (o[h.kind] ?? 0) + 1), o), {}), byTier: daemon.reduce((o, h) => ((o[h.tier] = (o[h.tier] ?? 0) + 1), o), {}) },
    stringLiteralMatches: stringMatches,
    byFile,
  };
}
function textReport(doc, cfg) {
  const s = doc.summary;
  const L = [];
  L.push(`CATCHAUDIT ${VERSION} — silent-catch report (regex+brace-matching; no AST)`);
  L.push(`scope: ${s.filesScanned} files | total hits: ${s.total} | empty-catch: ${s.byKind["empty-catch"] ?? 0} | noop-catch: ${s.byKind["noop-catch"] ?? 0}`);
  L.push(`tiers: HIGH ${s.byTier.HIGH ?? 0} · MEDIUM ${s.byTier.MEDIUM ?? 0} · LOW ${s.byTier.LOW ?? 0} | daemon: ${s.daemon.total} (HIGH ${s.daemon.byTier.HIGH ?? 0}, MEDIUM ${s.daemon.byTier.MEDIUM ?? 0}, LOW ${s.daemon.byTier.LOW ?? 0}) | string-literal matches excluded: ${s.stringLiteralMatches}`);
  L.push(`high-keywords (daemon): ${cfg.highKeywords.join("|")}`);
  for (const tier of ["HIGH", "MEDIUM", "LOW"]) {
    const hits = doc.hits.filter(h => h.tier === tier);
    if (!hits.length) continue;
    L.push(`\n=== ${tier} (${hits.length}) ===`);
    const groups = new Map();
    for (const h of hits) { if (!groups.has(h.file)) groups.set(h.file, []); groups.get(h.file).push(h); }
    for (const [file, fh] of [...groups.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))) {
      L.push(`\n${file} (${fh.length})`);
      fh.sort((a, b) => a.line - b.line);
      const shown = cfg.maxPerFile > 0 ? fh.slice(0, cfg.maxPerFile) : fh;
      for (const h of shown) L.push(`  L${h.line} [${h.kind}] ctx=${h.context}${h.contextLine ? `@${h.contextLine}` : ""} :: ${h.reasons.join("; ")} :: ${h.snippet}`);
      if (cfg.maxPerFile > 0 && fh.length > shown.length) L.push(`  … +${fh.length - shown.length} more (raise --max-sites-per-file)`);
    }
  }
  return L.join("\n") + "\n";
}

// ---------------------------------------------------------------- main
function main() {
  let cfg;
  try { cfg = parseArgs(process.argv.slice(2)); }
  catch (e) { console.error(`catchaudit: ${e.message}`); process.exit(2); }
  if (cfg.help) { console.log(HELP); process.exit(0); }
  const root = appRoot(cfg.root);
  const files = scopedFiles(root, cfg);
  const allHits = [];
  let stringLiteralMatches = 0;
  for (const f of files) {
    const text = fs.readFileSync(f.abs, "utf8");
    const { hits, stringLiteralMatches: sm } = scanFile(root, cfg, f, lineStartsOf(text));
    allHits.push(...hits);
    stringLiteralMatches += sm;
  }
  allHits.sort((a, b) => TIER_RANK[a.tier] - TIER_RANK[b.tier] || a.file.localeCompare(b.file) || a.line - b.line);
  const doc = {
    tool: "catchaudit", version: VERSION, fpVersion: 2, generatedAt: new Date().toISOString(), root,
    config: {
      highKeywords: cfg.highKeywords, includeTests: cfg.includeTests, includeVm: cfg.includeVm,
      failAbove: cfg.failAbove, scope: "public/winkit.mjs, scripts/*.mjs, shared/*.mjs, src/**/*.{ts,tsx,mjs}" + (cfg.includeTests ? " + tests/*.mjs" : "") + (cfg.includeVm ? " + vm/*.{cjs,mjs,js}" : ""),
    },
    limitations: [
      "regex + brace-matching only; no AST parser (template-literal ${} code and regex literals can fool string/comment ranges)",
      "context function is a nearest-preceding guess within 40 lines, else (top-level/unknown)",
      "only empty/no-op handler shapes are reported; catches that swallow via fallback-return are out of scope",
      "tiering is lexical (40-line keyword window), not semantic",
    ],
    summary: summarize(allHits, files, stringLiteralMatches),
    hits: allHits,
  };
  if (cfg.jsonOut) fs.writeFileSync(path.resolve(process.cwd(), cfg.jsonOut), JSON.stringify(doc, null, 2) + "\n");
  if (cfg.json) console.log(JSON.stringify(doc, null, 2));
  else process.stdout.write(textReport(doc, cfg));

  if (cfg.failAbove) {
    const s = doc.summary;
    let fail = false, why = "";
    if (cfg.failAbove.mode === "high-count") {
      fail = (s.byTier.HIGH ?? 0) > cfg.failAbove.n;
      why = `HIGH count ${s.byTier.HIGH ?? 0} > ${cfg.failAbove.n}`;
    } else {
      const rank = TIER_RANK[cfg.failAbove.tier];
      const n = allHits.filter(h => TIER_RANK[h.tier] <= rank).length;
      fail = n > 0; why = `${n} hit(s) at-or-above ${cfg.failAbove.tier}`;
    }
    if (fail) { console.error(`catchaudit: FAIL gate --fail-above: ${why}`); process.exitCode = 1; return; }
    console.error(`catchaudit: gate --fail-above passed (not tripped: ${why})`);
  }
  // NOTE: no process.exit() here — with piped stdout, process.exit() truncates
  // pending async writes (observed: --json broke at exactly 64 KiB). Setting
  // exitCode and returning lets the loop drain naturally.
}
if (IS_MAIN) main();
