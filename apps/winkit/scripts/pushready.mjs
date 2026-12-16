#!/usr/bin/env node
// scripts/pushready.mjs — Push Readiness audit (BUILDER-94)
// Offline, read-only audit of local main vs its upstream (local remote-
// tracking refs only — NO fetch, NO network): ahead/behind + commit list,
// secret-pattern scan of outgoing diffs (value NEVER printed), committed
// export freshness vs HEAD src (sprint/37 subprocess + git-log ancestry),
// dirty-tree grouping, .gitignore spot-checks, test-file delta.
// Verdict: GO | GO-WITH-NOTES | NO-GO (rules in verdictFor()).
// Pure Node builtins; git read-only. See sprint/94-pushready.md.

import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

const argv = process.argv.slice(2);
const flagVal = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const has = (n) => argv.includes(n);

function toplevelOf(dir) {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return r.status === 0 ? (r.stdout || "").trim() || null : null;
}
const REPO = path.resolve(flagVal("--repo") || toplevelOf(process.cwd()) || process.cwd());
const APP_REL = (flagVal("--app") || "apps/winkit").replace(/\/$/, "");
const APP_ABS = path.isAbsolute(APP_REL) ? path.resolve(APP_REL) : path.join(REPO, APP_REL);
function git(args) {
  try {
    return execFileSync("git", args, { cwd: REPO, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"] }).replace(/\s+$/, "");
  } catch { return null; }
}
const absOf = (rel) => path.join(REPO, ...rel.split("/"));
function parseStatusZ() {
  const raw = git(["status", "--porcelain=v1", "-z"]);
  if (raw === null) return [];
  const toks = raw.split("\0");
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (!t) continue;
    const code = t.slice(0, 2);
    const p = t.slice(3);
    if (code.includes("R") || code.includes("C")) i++;
    out.push({ code, path: p });
  }
  return out;
}

// ---------- secret scan (patterns; values are NEVER emitted) ----------
const SECRET_PATTERNS = [
  { type: "private-key", re: /BEGIN (RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY/ },
  { type: "github-token", re: /(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/ },
  { type: "openai-style-key", re: /\bsk-[A-Za-z0-9_-]{16,}/ },
  { type: "aws-access-key-id", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { type: "bearer-token", re: /Bearer\s+[A-Za-z0-9._~+\/=]{16,}/ },
  // NOTE: no bare `credential(s)` alternative — fetch `credentials: "same-origin"`
  // is ubiquitous in this codebase and was the FP class found in the first real run.
  { type: "secret-assignment", re: /\b(api[_-]?key|apikey|access[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|private[_-]?key)\b\s*[:=]\s*["'][^"'\s]{8,}["']/i },
  { type: "pairing-code-assignment", re: /pair(ing)?\s*code\s*[:=]\s*["']?\d{4,}["']?/i },
];
function scanPatch(patchText, commitSha, commitSubject) {
  const hits = [];
  let file = null, newLine = 0;
  for (const line of patchText.split("\n")) {
    const fm = line.match(/^\+\+\+ b\/(.*)$/);
    if (fm) { file = fm[1].trim(); continue; }
    const hm = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hm) { newLine = Number(hm[1]); continue; }
    if (line.startsWith("+") && !line.startsWith("+++")) {
      const added = line.slice(1);
      for (const { type, re } of SECRET_PATTERNS) {
        if (re.test(added)) hits.push({ patternType: type, file, line: newLine, commit: commitSha.slice(0, 7), commitSubject });
      }
      // .env.example concrete values (non-empty, non-placeholder-looking assignments)
      if (file && /(^|\/)\.env(\..*)?$/.test(file) && !line.startsWith("+ #")) {
        const m = added.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(\S.*)$/);
        if (m && m[2].trim().length >= 4 && !/^(|""|''|changeme|example|placeholder|your[_-])/i.test(m[2].trim())) {
          hits.push({ patternType: "env-file-value", file, line: newLine, commit: commitSha.slice(0, 7), commitSubject });
        }
      }
      newLine++;
    }
  }
  return hits;
}
function isTestPath(p) { return /(^|\/)tests?(\/|$)/.test(p) || /\.test\./.test(p); }

// ---------- upstream / ahead ----------
function upstreamInfo() {
  const configured = git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]);
  const upstream = flagVal("--upstream") || (configured && configured.trim()) || "origin/main";
  const lr = git(["rev-list", "--left-right", "--count", `HEAD...${upstream}`]);
  let ahead = null, behind = null;
  if (lr) { const [a, b] = lr.trim().split(/\s+/).map(Number); ahead = a; behind = b; }
  const commits = [];
  if (ahead !== null) {
    const log = git(["log", "--reverse", "--format=%H%x09%ci%x09%s", `${upstream}..HEAD`]) || "";
    for (const line of log.split("\n").filter(Boolean)) {
      const [sha, date, ...rest] = line.split("\t");
      const stat = (git(["show", "--shortstat", "--format=", sha]) || "").trim();
      commits.push({ sha, short: sha.slice(0, 7), date, subject: rest.join("\t"), shortstat: stat });
    }
  }
  let fetchAge = "unknown (no FETCH_HEAD / reflog)";
  const fh = path.join(REPO, ".git", "FETCH_HEAD");
  const packed = path.join(REPO, ".git", "packed-refs");
  const refFile = absOf(`.git/refs/remotes/${upstream.replace(/^origin\//, "origin/")}`);
  const reflogDate = git(["reflog", "show", "-1", "--format=%cd", "--date=iso", `refs/remotes/${upstream}`]);
  if (reflogDate) fetchAge = `remote-tracking reflog last entry ${reflogDate.trim()}`;
  else if (fs.existsSync(fh)) fetchAge = `FETCH_HEAD mtime ${fs.statSync(fh).mtime.toISOString()}`;
  else if (fs.existsSync(packed)) fetchAge = `packed-refs mtime ${fs.statSync(packed).mtime.toISOString()} (clone-time ref; no fetch recorded)`;
  else if (fs.existsSync(refFile)) fetchAge = `ref file mtime ${fs.statSync(refFile).mtime.toISOString()}`;
  return { upstream, ahead, behind, commits, fetchAge, headSha: (git(["rev-parse", "HEAD"]) || "").trim() };
}

// ---------- export freshness ----------
function lastCommit(pathspec) {
  const out = git(["log", "-1", "--format=%H%x09%ci%x09%s", "--", pathspec]);
  if (!out) return null;
  const [sha, date, ...rest] = out.split("\t");
  return { sha, short: sha.slice(0, 7), date, subject: rest.join("\t") };
}
function exportFreshness() {
  const srcCommit = lastCommit(`${APP_REL}/src`);
  const exportCommit = lastCommit(`${APP_REL}/index.html`);
  let srcCommitsAfterExport = null;
  if (exportCommit) srcCommitsAfterExport = Number(git(["rev-list", "--count", `${exportCommit.sha}..HEAD`, "--", `${APP_REL}/src`]) || 0);
  let guardian = null;
  const tool37 = path.join(APP_ABS, "scripts", "pagesguard.mjs");
  if (fs.existsSync(tool37)) {
    const r = spawnSync(process.execPath, [tool37, "audit", "--app", APP_REL, "--repo", REPO, "--json"], { cwd: REPO, encoding: "utf8", timeout: 120_000 });
    try {
      const j = JSON.parse(r.stdout || "");
      guardian = { ok: j.ok, referenced: j.referencedCount, missing: (j.missing || []).length, freshness: j.freshness?.verdict, warns: (j.warns || []).map((w) => w.check) };
    } catch { guardian = { ok: false, error: "37 audit output unparseable" }; }
  }
  const committedFresh = srcCommitsAfterExport !== null && srcCommitsAfterExport === 0;
  return { srcCommit, exportCommit, srcCommitsAfterExport, committedFresh, guardian };
}

// ---------- tree state + ignore probes ----------
function treeState() {
  const entries = parseStatusZ();
  const groups = { sprintUntracked: [], testUntracked: [], srcDirty: [], exportDirty: [], staged: [], otherUntracked: [], modified: [] };
  for (const e of entries) {
    if (e.code[0] !== " " && e.code[0] !== "?") groups.staged.push(e.path);
    if (/(^|\/)sprint(\/|$)/.test(e.path)) groups.sprintUntracked.push(e.path);
    else if (e.code === "??") {
      if (/(^|\/)tests?(\/|$)/.test(e.path)) groups.testUntracked.push(e.path);
      else groups.otherUntracked.push(e.path);
    }
    if (e.path.startsWith(APP_REL + "/src/")) groups.srcDirty.push(e.path);
    else if (e.code !== "??" && /(_next|\.html$|__next)/.test(e.path)) groups.exportDirty.push(e.path);
    else if (e.code !== "??") groups.modified.push(e.path);
  }
  const sprintFileCount = (git(["ls-files", "--others", "--exclude-standard", "--", `${APP_REL}/sprint`]) || "").split("\n").filter(Boolean).length;
  const probes = [];
  for (const scope of ["", APP_REL + "/"]) {
    for (const suffix of ["logs/x.log", "out/x", ".next/x"]) {
      const p = scope + suffix;
      const r = spawnSync("git", ["check-ignore", "-q", "--no-index", "--", p], { cwd: REPO, stdio: ["ignore", "pipe", "pipe"] });
      probes.push({ path: p, ignored: r.status === 0 });
    }
  }
  const testFilesNow = fs.existsSync(path.join(APP_ABS, "tests")) ? fs.readdirSync(path.join(APP_ABS, "tests")).filter((f) => f.endsWith(".test.mjs")).length : 0;
  const testFilesHead = (git(["ls-tree", "-r", "--name-only", "HEAD", "--", `${APP_REL}/tests`]) || "").split("\n").filter((l) => l.endsWith(".test.mjs")).length;
  return { entries: entries.length, groups, sprintFileCount, probes, testFiles: { worktree: testFilesNow, committedHead: testFilesHead } };
}

function verdictFor(up, hits, fresh, tree) {
  const blockers = [], notes = [];
  if (up.behind === null || up.ahead === null) blockers.push(`cannot resolve ahead/behind vs ${up.upstream}`);
  else if (up.behind > 0) blockers.push(`behind upstream by ${up.behind} (diverged — integrate/pull first; offline audit cannot see new remote commits)`);
  const nonTestHits = hits.filter((h) => !isTestPath(h.file || ""));
  const testHits = hits.filter((h) => isTestPath(h.file || ""));
  if (nonTestHits.length) blockers.push(`${nonTestHits.length} secret-pattern hit(s) in non-test files (see hits; values never printed)`);
  if (testHits.length) notes.push(`${testHits.length} secret-pattern hit(s) confined to test files (verify each is an intentional fixture)`);
  if (fresh.guardian && !fresh.guardian.ok) blockers.push("pagesguard audit FAIL on tracked export");
  if (!fresh.committedFresh) blockers.push(`committed export is stale: ${fresh.srcCommitsAfterExport} src commit(s) after export commit ${fresh.exportCommit?.short}`);
  if (tree.groups.staged.length) blockers.push(`staged changes present (${tree.groups.staged.length}) — push would not include them; commit or unstage first`);
  if (tree.groups.srcDirty.length) notes.push(`${tree.groups.srcDirty.length} dirty src/ path(s) will NOT be pushed (uncommitted)`);
  const otherModified = tree.groups.modified.filter((p) => !p.startsWith(APP_REL + "/src/"));
  if (otherModified.length) notes.push(`modified tracked files outside src/ will NOT be pushed (uncommitted): ${otherModified.join(", ")}`);
  if (tree.groups.otherUntracked.length) notes.push(`untracked non-sprint paths: ${tree.groups.otherUntracked.join(", ")}`);
  if (tree.groups.testUntracked.length) notes.push(`untracked test files (future stack candidate): ${tree.groups.testUntracked.join(", ")}`);
  const gapProbes = tree.probes.filter((p) => !p.ignored);
  if (gapProbes.length) notes.push(`.gitignore gaps at probe paths: ${gapProbes.map((p) => p.path).join(", ")}`);
  notes.push(`upstream state is from LOCAL refs (${up.fetchAge}) — offline audit, remote may have moved`);
  const verdict = blockers.length ? "NO-GO" : (notes.length ? "GO-WITH-NOTES" : "GO");
  return { verdict, blockers, notes, nonTestHits: nonTestHits.length, testHits: testHits.length };
}

function auditAll() {
  const up = upstreamInfo();
  const hits = [];
  for (const c of up.commits) {
    const patch = git(["show", "--format=", "--unified=0", c.sha]) || "";
    hits.push(...scanPatch(patch, c.sha, c.subject));
  }
  const fresh = exportFreshness();
  const tree = treeState();
  const verdict = verdictFor(up, hits, fresh, tree);
  return {
    repo: REPO, app: APP_REL, head: up.headSha, upstream: up.upstream,
    ahead: up.ahead, behind: up.behind, fetchAge: up.fetchAge,
    commitsAhead: up.commits,
    secretHits: hits,
    exportFreshness: fresh,
    tree,
    verdict,
    pushCommand: "git push origin main",
    postPushManualChecks: [
      "fetch the updated origin/main locally (git fetch) and confirm ahead=0",
      "load https://yaegerbomb42.github.io/apps/winkit/ and confirm the loading screen + shell render (no blank page)",
      "compare the served chunk URLs against the pagesguard manifest hashes (or re-run scripts/pagesguard.mjs verify against a downloaded copy) — no network was used by this audit",
    ],
  };
}
function printReport(r) {
  console.log(`pushready94 — repo ${r.repo} app ${r.app}`);
  console.log(`  HEAD ${r.head.slice(0, 7)} vs ${r.upstream}: ahead ${r.ahead}, behind ${r.behind}  (${r.fetchAge})`);
  console.log(`  commits ahead (${r.commitsAhead.length}):`);
  for (const c of r.commitsAhead) console.log(`    ${c.short} ${c.date} ${c.subject}  [${c.shortstat}]`);
  console.log(`  secret scan: ${r.secretHits.length} hit(s)`);
  for (const h of r.secretHits) console.log(`    ${h.patternType} ${h.file}:${h.line} (commit ${h.commit})`);
  if (!r.secretHits.length) console.log(`    (none)`);
  const f = r.exportFreshness;
  console.log(`  export freshness: committedFresh=${f.committedFresh} srcCommitsAfterExport=${f.srcCommitsAfterExport}`);
  console.log(`    src last:    ${f.srcCommit ? f.srcCommit.short + " " + f.srcCommit.date : "none"}`);
  console.log(`    export last: ${f.exportCommit ? f.exportCommit.short + " " + f.exportCommit.date : "none"}`);
  console.log(`    guardian37: ${f.guardian ? `ok=${f.guardian.ok} referenced=${f.guardian.referenced} missing=${f.guardian.missing} freshness=${f.guardian.freshness} warns=${(f.guardian.warns || []).join(",") || "none"}` : "unavailable"}`);
  console.log(`  tree: ${r.tree.entries} entr${r.tree.entries === 1 ? "y" : "ies"}; sprint untracked files=${r.tree.sprintFileCount}; test files worktree=${r.tree.testFiles.worktree} HEAD=${r.tree.testFiles.committedHead}`);
  console.log(`    staged=${r.tree.groups.staged.length} srcDirty=${r.tree.groups.srcDirty.length} testUntracked=${r.tree.groups.testUntracked.join(", ") || "none"} otherUntracked=${r.tree.groups.otherUntracked.join(", ") || "none"}`);
  console.log(`    ignore probes ignored: ${r.tree.probes.filter((p) => p.ignored).length}/${r.tree.probes.length}`);
  console.log(`  VERDICT: ${r.verdict.verdict}`);
  for (const b of r.verdict.blockers) console.log(`    BLOCKER ${b}`);
  for (const n of r.verdict.notes) console.log(`    note: ${n}`);
  console.log(`  push command (human runs): ${r.pushCommand}`);
}

if (IS_MAIN) {
  const USAGE = `usage: node scripts/pushready.mjs [--repo <path>] [--app apps/winkit] [--upstream <ref>] [--json]`;
  try {
    if (has("--help") || has("-h")) console.log(USAGE);
    else {
      const r = auditAll();
      if (has("--json")) console.log(JSON.stringify(r, null, 2));
      else printReport(r);
      if (r.verdict.verdict === "NO-GO") process.exit(1);
    }
  } catch (e) { console.error(`pushready94: ${e && e.message ? e.message : e}`); process.exit(2); }

}
