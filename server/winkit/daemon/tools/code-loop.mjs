/**
 * Minimal efficient coding loop (Claude Code-shaped, slice-first).
 * Repo map + affected tests + lint/typecheck adapters + git checkpoint/rollback
 * + per-step token budget + trajectory diffs. Token claims are measured.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  applyPatchesAtomic, astSlice, estimateTokens, grepTree, jailPath, listSymbols,
} from "./coding.mjs";
import { elideMiddle } from "./result-budget.mjs";

const SKIP_DIR = new Set(["node_modules", ".git", ".next", "out", "dist", "coverage"]);
const CODE_EXT = new Set([".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".py", ".json"]);

const langOf = (f) => (f.endsWith(".py") ? "py" : "js");

function walkFiles(root, { maxFiles = 400 } = {}) {
  const base = fs.realpathSync(root), out = [];
  const walk = (dir) => {
    if (out.length >= maxFiles) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (out.length >= maxFiles) return;
      if (SKIP_DIR.has(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.push(path.relative(base, p));
    }
  };
  walk(base);
  return out;
}

// Fixed system locations only — never inherit the caller's PATH.
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
const GIT_BIN = ["/usr/bin/git", "/bin/git", "/usr/local/bin/git"].find((p) => fs.existsSync(p)) || "git";

function git(root, args, { allowFail = false } = {}) {
  const r = spawnSync(GIT_BIN, args, {
    cwd: root, encoding: "utf8", env: { PATH: SYSTEM_PATH, HOME: process.env.HOME || "", LANG: "C" },
  });
  if (r.status !== 0 && !allowFail) throw new Error((r.stderr || r.stdout || "git failed").trim());
  return r;
}

export function isGitRepo(root) {
  return git(root, ["rev-parse", "--is-inside-work-tree"], { allowFail: true }).status === 0;
}

/** Compact path + symbol map. Token count is measured on the serialized map. */
export function buildRepoMap(root, { maxFiles = 200, maxSymbolsPerFile = 24 } = {}) {
  const files = [];
  for (const rel of walkFiles(root, { maxFiles })) {
    const ext = path.extname(rel);
    const rec = { file: rel };
    if (CODE_EXT.has(ext) && (ext === ".js" || ext === ".mjs" || ext === ".cjs" || ext === ".ts" || ext === ".tsx" || ext === ".jsx" || ext === ".py")) {
      try {
        const src = fs.readFileSync(jailPath(root, rel), "utf8");
        rec.symbols = listSymbols(src, langOf(rel)).slice(0, maxSymbolsPerFile).map((s) => s.name);
        rec.fileTokens = estimateTokens(src);
      } catch { rec.symbols = []; }
    }
    files.push(rec);
  }
  const text = files.map((f) => f.file + (f.symbols?.length ? " :: " + f.symbols.join(",") : "")).join("\n");
  return { files, text, mapTokens: estimateTokens(text), fileCount: files.length };
}

function isTestFile(rel) {
  const b = path.basename(rel);
  return /(^|[\\/])tests?[\\/]/.test(rel) || /\.test\.[^.]+$/.test(b) || /^test_.*\.py$/.test(b);
}

export function listTestFiles(root) {
  return walkFiles(root, { maxFiles: 800 }).filter(isTestFile);
}

/** Select tests whose path or contents mention a changed file stem. Never returns the full suite by default. */
export function selectAffectedTests(root, changedFiles = []) {
  const tests = listTestFiles(root);
  const stems = [...new Set(changedFiles.map((f) => path.basename(f).replace(/\.(test|spec)\./, ".").replace(/\.[^.]+$/, "")))];
  const selected = [];
  for (const t of tests) {
    if (changedFiles.includes(t)) { selected.push(t); continue; }
    let src = "";
    try { src = fs.readFileSync(jailPath(root, t), "utf8"); } catch { continue; }
    const hit = stems.some((s) => s && (t.includes(s) || src.includes(s)));
    if (hit) selected.push(t);
  }
  return { tests: selected, considered: tests.length, affectedOnly: true };
}

function readPkg(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")); }
  catch { return null; }
}

function runCmd(root, cmd, args, timeoutMs) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; // nested node:test children otherwise exit 0
  const r = spawnSync(cmd, args, { cwd: root, encoding: "utf8", timeout: timeoutMs, env });
  return {
    command: [cmd, ...args].join(" "),
    exitCode: r.status,
    // Head+tail within the same 4k cap (was tail-only, no marker):
    // first error + final summary both survive, elision disclosed.
    stdout: elideMiddle(String(r.stdout || ""), 4000),
    stderr: elideMiddle(String(r.stderr || ""), 4000),
    ok: r.status === 0,
  };
}

export function runLintAdapter(root, { timeoutMs = 60_000 } = {}) {
  const pkg = readPkg(root);
  if (pkg?.scripts?.lint) return { adapter: "npm-lint", ...runCmd(root, "npm", ["run", "lint", "--silent"], timeoutMs) };
  if (fs.existsSync(path.join(root, "node_modules", ".bin", "eslint")))
    return { adapter: "eslint", ...runCmd(root, path.join(root, "node_modules", ".bin", "eslint"), ["."], timeoutMs) };
  return { adapter: "none", ok: true, skipped: true, command: null, exitCode: 0, stdout: "", stderr: "" };
}

export function runTypecheckAdapter(root, { timeoutMs = 60_000 } = {}) {
  const pkg = readPkg(root);
  if (pkg?.scripts?.typecheck) return { adapter: "npm-typecheck", ...runCmd(root, "npm", ["run", "typecheck", "--silent"], timeoutMs) };
  if (fs.existsSync(path.join(root, "tsconfig.json")) && fs.existsSync(path.join(root, "node_modules", ".bin", "tsc")))
    return { adapter: "tsc", ...runCmd(root, path.join(root, "node_modules", ".bin", "tsc"), ["--noEmit"], timeoutMs) };
  return { adapter: "none", ok: true, skipped: true, command: null, exitCode: 0, stdout: "", stderr: "" };
}

export function runSelectedTests(root, testFiles, { timeoutMs = 60_000 } = {}) {
  if (!testFiles.length) return { ok: true, skipped: true, files: [], exitCode: 0, stdout: "", stderr: "", command: null };
  const r = runCmd(root, process.execPath, ["--test", ...testFiles], timeoutMs);
  return { ...r, files: testFiles, skipped: false };
}

function listWorkspaceFiles(root) {
  return walkFiles(root, { maxFiles: 2000 });
}

/** Snapshot git HEAD + dirty diff + untracked, or a filesystem snapshot when git is absent. */
export function gitCheckpoint(root, label = "step") {
  if (!isGitRepo(root)) {
    const files = {};
    for (const rel of listWorkspaceFiles(root)) files[rel] = fs.readFileSync(jailPath(root, rel));
    return { kind: "fs", label, files, names: Object.keys(files) };
  }
  const head = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  const diff = git(root, ["diff", "HEAD"]).stdout;
  const untracked = {};
  for (const rel of git(root, ["ls-files", "--others", "--exclude-standard"]).stdout.split("\n").filter(Boolean)) {
    untracked[rel] = fs.readFileSync(jailPath(root, rel));
  }
  const names = listWorkspaceFiles(root);
  return { kind: "git", label, head, diff, untracked, names };
}

export function gitRollback(root, checkpoint) {
  if (!checkpoint) throw new Error("checkpoint required");
  if (checkpoint.kind === "fs") {
    const now = new Set(listWorkspaceFiles(root));
    for (const rel of checkpoint.names) {
      const abs = jailPath(root, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, checkpoint.files[rel]);
      now.delete(rel);
    }
    for (const rel of now) fs.unlinkSync(jailPath(root, rel));
    return { restored: checkpoint.label, kind: "fs" };
  }
  git(root, ["reset", "--hard", checkpoint.head]);
  git(root, ["clean", "-fd"]);
  if (checkpoint.diff) {
    const r = spawnSync(GIT_BIN, ["apply", "--whitespace=nowarn"], {
      cwd: root, encoding: "utf8", input: checkpoint.diff,
      env: { PATH: SYSTEM_PATH, HOME: process.env.HOME || "", LANG: "C" },
    });
    if (r.status !== 0) throw new Error((r.stderr || "git apply failed").trim());
  }
  for (const [rel, buf] of Object.entries(checkpoint.untracked || {})) {
    const abs = jailPath(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, buf);
  }
  return { restored: checkpoint.label, kind: "git", head: checkpoint.head };
}

export function unifiedDiff(before, after, file = "file") {
  const a = String(before).split("\n"), b = String(after).split("\n");
  const lines = ["--- a/" + file, "+++ b/" + file];
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] === b[i]) continue;
    if (a[i] !== undefined) lines.push("-" + a[i]);
    if (b[i] !== undefined) lines.push("+" + b[i]);
  }
  return lines.join("\n");
}

export function trajectoryDiffView(trajectory) {
  const steps = trajectory?.steps || [];
  return steps.map((s) => {
    const head = `# step ${s.n} ${s.rolledBack ? "ROLLBACK" : "KEEP"} tokens=${s.tokensUsed}/${s.tokenBudget}`;
    const tests = `tests: ${(s.tests?.files || []).join(", ") || "(none)"} ok=${s.tests?.ok}`;
    return [head, tests, s.diff || "(no diff)"].join("\n");
  }).join("\n\n");
}

export function assembleStepContext({ mapText, slices, tokenBudget }) {
  const parts = [];
  let used = 0;
  const push = (label, text) => {
    const t = estimateTokens(text);
    if (used + t > tokenBudget) return false;
    parts.push({ label, text, tokens: t });
    used += t;
    return true;
  };
  if (mapText && !push("repo-map", mapText)) {
    return { ok: false, reason: "token_budget", tokensUsed: estimateTokens(mapText), tokenBudget, parts: [] };
  }
  for (const sl of slices || []) {
    if (!push(sl.label || sl.file, sl.slice || sl.text || "")) {
      return { ok: false, reason: "token_budget", tokensUsed: used, tokenBudget, parts };
    }
  }
  return { ok: true, tokensUsed: used, tokenBudget, parts, text: parts.map((p) => p.text).join("\n\n") };
}

/**
 * Naive baseline loads every source file in full. Efficient path uses the
 * repo map plus AST slices for query hits. Both token counts are measured.
 */
export function benchmarkContextVsNaive(root, { query, tokenBudget = 4000 } = {}) {
  const sources = walkFiles(root, { maxFiles: 400 }).filter((f) => CODE_EXT.has(path.extname(f)) && !isTestFile(f));
  let naiveText = "";
  for (const rel of sources) naiveText += fs.readFileSync(jailPath(root, rel), "utf8") + "\n";
  const naiveTokens = estimateTokens(naiveText);

  const map = buildRepoMap(root);
  const slices = [];
  if (query) {
    const hits = grepTree(root, { pattern: query, maxResults: 12 }).hits;
    const seen = new Set();
    for (const h of hits) {
      if (isTestFile(h.file) || seen.has(h.file + ":" + h.line)) continue;
      seen.add(h.file);
      const src = fs.readFileSync(jailPath(root, h.file), "utf8");
      const sliced = astSlice(src, { startLine: h.line, endLine: h.line, lang: langOf(h.file), contextLines: 8 });
      slices.push({ file: h.file, slice: sliced.slice });
    }
  }
  const efficient = assembleStepContext({
    mapText: map.text,
    slices,
    tokenBudget: Math.max(tokenBudget, map.mapTokens + slices.reduce((n, s) => n + estimateTokens(s.slice), 0)),
  });
  return {
    naiveTokens,
    efficientTokens: efficient.tokensUsed,
    savedTokens: naiveTokens - efficient.tokensUsed,
    reductionPct: naiveTokens ? Math.round((1 - efficient.tokensUsed / naiveTokens) * 1000) / 10 : 0,
    mapTokens: map.mapTokens,
    sliceCount: slices.length,
    query: query || null,
  };
}

function collectStepSlices(root, step, before, query) {
  const slices = [];
  for (const p of step.patches || []) {
    const src = before[p.file];
    const idx = src.indexOf(p.find);
    const line = idx < 0 ? 1 : src.slice(0, idx).split("\n").length;
    slices.push({ file: p.file, slice: astSlice(src, { startLine: line, lang: langOf(p.file), contextLines: 6 }).slice });
  }
  if (!query) return slices;
  const patched = new Set((step.patches || []).map((p) => p.file));
  for (const h of grepTree(root, { pattern: query, maxResults: 8 }).hits) {
    if (patched.has(h.file)) continue;
    const src = fs.readFileSync(jailPath(root, h.file), "utf8");
    slices.push({ file: h.file, slice: astSlice(src, { startLine: h.line, lang: langOf(h.file), contextLines: 4 }).slice });
  }
  return slices;
}

function readPatchBases(root, step) {
  const before = {};
  for (const p of step.patches || []) {
    before[p.file] = fs.readFileSync(jailPath(root, p.file), "utf8");
  }
  return before;
}

function executeStep(root, step, cp, before, rec, { runLint, runTypecheck }) {
  try {
    if (step.patches?.length) applyPatchesAtomic(root, step.patches);
    rec.diff = (step.patches || []).map((p) => unifiedDiff(before[p.file], fs.readFileSync(jailPath(root, p.file), "utf8"), p.file)).join("\n");
    const changed = (step.patches || []).map((p) => p.file);
    const selected = selectAffectedTests(root, changed);
    rec.tests = runSelectedTests(root, selected.tests);
    rec.lint = runLint ? runLintAdapter(root) : { ok: true, skipped: true };
    rec.typecheck = runTypecheck ? runTypecheckAdapter(root) : { ok: true, skipped: true };
    const failed = rec.tests.ok === false || rec.lint.ok === false || rec.typecheck.ok === false;
    if (failed) {
      gitRollback(root, cp);
      rec.rolledBack = true;
      rec.error = "gate_failed";
    }
  } catch (e) {
    gitRollback(root, cp);
    rec.rolledBack = true;
    rec.error = String(e?.message || e);
  }
  return rec;
}

/**
 * Execute planned patch steps. Each step checkpoints, spends a token budget on
 * map+slices, patches atomically, runs affected tests + lint/typecheck, and
 * rolls back on failure.
 */
export function runCodeLoop({
  root,
  steps = [],
  tokenBudgetPerStep = 1200,
  query = null,
  runLint = true,
  runTypecheck = true,
} = {}) {
  const trajectory = { steps: [] };
  const map = buildRepoMap(root);
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const n = i + 1;
    const cp = gitCheckpoint(root, "step-" + n);
    const before = readPatchBases(root, step);
    const slices = collectStepSlices(root, step, before, query);
    const ctx = assembleStepContext({ mapText: map.text, slices, tokenBudget: tokenBudgetPerStep });
    const rec = {
      n, tokenBudget: tokenBudgetPerStep, tokensUsed: ctx.tokensUsed, checkpoint: cp.label,
      rolledBack: false, diff: "", tests: null, lint: null, typecheck: null, error: null,
    };
    if (ctx.ok) {
      executeStep(root, step, cp, before, rec, { runLint, runTypecheck });
    } else {
      gitRollback(root, cp);
      rec.rolledBack = true;
      rec.error = "token_budget";
    }
    trajectory.steps.push(rec);
    if (rec.rolledBack) break;
  }
  trajectory.view = trajectoryDiffView(trajectory);
  trajectory.ok = trajectory.steps.every((s) => !s.rolledBack);
  return trajectory;
}
