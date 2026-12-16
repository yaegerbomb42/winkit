#!/usr/bin/env node
// Graduated from scripts/check-pins.mjs (BUILDER-121) — landed checker copy; keep semantics in sync with the sprint original.
// BUILDER-121 — PIN GUARD: enforce SHA-pinned `uses:` lines WITH version comments.
//
// Policy (see sprint/121-pinguard.md): every `uses:` action must be pinned to a
// full 40-hex commit SHA and carry a `# vX.Y.Z` comment naming the release it
// corresponds to. This exists because Dependabot (117) bumps SHA pins but may
// drift/drop the human version comment (115) — check mode catches that in CI;
// fix mode restores comments by resolving tags<->SHAs against GitHub itself.
//
//   check [--file <workflow.yml>]            FAIL: tag-only mutable ref, SHA
//                                             without comment, short/non-hex SHA,
//                                             implausible version comment.
//                                             WARN: missing header policy block.
//   fix --file <in> --out <out> [--dry-run]  tag-only -> resolve via GitHub API;
//                                             SHA-no-comment -> resolve via
//                                             ls-remote tag->SHA mapping.
//                                             NEVER invents a SHA: network
//                                             failure exits 2 with manual commands;
//                                             unresolvable refs stay untouched
//                                             and are listed (exit 1).
//
// Resolvers are dependency-injected (fixYaml takes resolveTagToSha /
// resolveShaToTags) so tests stub the network and ls-remote hermetically.
// Parser limits: line-based scanner (like 101's), no YAML anchors/flow
// evaluation; `uses:` appearing inside block scalars could false-positive —
// none exist in this repo's workflow. docker:// refs are WARN-unsupported.
//
// Usage: node scripts/check-pins.mjs check [--file F] [--json]
//        node scripts/check-pins.mjs fix --file <in> --out <out> [--dry-run] [--json]
// Exit: 0 ok · 1 violations/unresolved · 2 usage/network-failure-on-fix.

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHA40 = /^[0-9a-f]{40}$/i;
const SHORTHEX = /^[0-9a-f]{7,39}$/i;
const SEMVER_COMMENT = /^v\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const HEADER_RE = /SHA-pin|pinned.*comment|Dependabot.*bump/i;

export class NetworkError extends Error {
  constructor(message) { super(message); this.network = true; }
}

/* ---------------- default resolvers (real network; injectable in tests) ---------------- */

export function makeFetchResolver(fetchImpl = globalThis.fetch) {
  return async function resolveTagToSha(ownerRepo, tag) {
    const url = `https://api.github.com/repos/${ownerRepo}/commits/${encodeURIComponent(tag)}`;
    let resp;
    try { resp = await fetchImpl(url, { headers: { Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(10000) }); }
    catch (e) { throw new NetworkError(`GET ${url} failed: ${e.message}`); }
    if (!resp.ok) throw new NetworkError(`GET ${url} -> HTTP ${resp.status}`);
    let j = null;
    try { j = await resp.json(); } catch (e) { j = null; }
    const sha = j && typeof j.sha === "string" ? j.sha.toLowerCase() : "";
    return SHA40.test(sha) ? sha : null;
  };
}

export function makeLsRemoteResolver(execImpl = spawnSync) {
  return async function resolveShaToTags(ownerRepo, sha) {
    const url = `https://github.com/${ownerRepo}.git`;
    let r;
    try { r = execImpl("git", ["ls-remote", url, "refs/tags/v*"], { encoding: "utf8", timeout: 30000, maxBuffer: 8 * 1024 * 1024 }); }
    catch (e) { throw new NetworkError(`git ls-remote ${url} failed: ${e.message}`); }
    if (r.status !== 0) throw new NetworkError(`git ls-remote ${url} exit=${r.status}: ${String(r.stderr || "").slice(0, 200)}`);
    const target = String(sha).toLowerCase();
    const tags = [];
    for (const line of String(r.stdout || "").split("\n")) {
      const m = line.match(/^([0-9a-f]{40})\trefs\/tags\/(.+)$/i);
      if (!m) continue;
      const atSha = m[1].toLowerCase();
      const tag = m[2].replace(/\^\{\}$/, ""); // peeled annotated-tag line collapses to same name
      if (atSha === target && !tags.includes(tag)) tags.push(tag);
    }
    return tags.sort();
  };
}

/* ---------------- parsing ---------------- */

export function parseUses(text) {
  const lines = String(text).split("\n");
  const actions = [];
  lines.forEach((line, i) => {
    const m = line.match(/^(\s*(?:-\s*)?uses:\s*)(\S+)(?:\s+#\s*(.*?))?\s*$/);
    if (!m) return;
    const ref = m[2];
    const comment = (m[3] || "").trim();
    const at = ref.lastIndexOf("@");
    const rec = { line: i + 1, raw: line, ref, comment: comment || null, name: at >= 0 ? ref.slice(0, at) : ref, rev: at >= 0 ? ref.slice(at + 1) : null, docker: ref.startsWith("docker://") };
    const seg = rec.name.split("/");
    rec.ownerRepo = rec.docker ? null : seg.length >= 2 ? `${seg[0]}/${seg[1]}` : null;
    actions.push(rec);
  });
  return actions;
}

export function hasHeaderPolicy(text) {
  return String(text).split("\n").slice(0, 40).some((l) => /^\s*#/.test(l) && HEADER_RE.test(l));
}

export function checkText(text) {
  const problems = [];
  const warnings = [];
  const actions = parseUses(text);
  for (const a of actions) {
    const where = `line ${a.line} ${a.ref}`;
    if (a.docker) { warnings.push({ line: a.line, kind: "docker-unsupported", detail: `${where}: docker:// refs are not SHA+comment pinnable here — manual review` }); a.verdict = "warn"; continue; }
    if (a.rev === null || a.rev === "") { problems.push({ line: a.line, kind: "malformed", detail: `${where}: no @ref` }); a.verdict = "fail"; continue; }
    if (SHA40.test(a.rev)) {
      a.sha = a.rev.toLowerCase();
      if (!a.comment) { problems.push({ line: a.line, kind: "sha-no-comment", detail: `${where}: SHA-pinned but missing the # vX.Y.Z version comment` }); a.verdict = "fail"; }
      else if (!SEMVER_COMMENT.test(a.comment)) { problems.push({ line: a.line, kind: "bad-version-comment", detail: `${where}: comment "${a.comment}" is not a plausible vX.Y.Z` }); a.verdict = "fail"; }
      else { a.version = a.comment; a.verdict = "pass"; }
    } else if (SHORTHEX.test(a.rev)) {
      problems.push({ line: a.line, kind: "short-sha", detail: `${where}: "${a.rev}" looks like a short SHA — pin the full 40-hex commit` }); a.verdict = "fail";
    } else {
      problems.push({ line: a.line, kind: "tag-only", detail: `${where}: mutable tag/branch ref — pin actions/<name>@<40-hex-sha> # vX.Y.Z` }); a.verdict = "fail";
    }
  }
  const header = hasHeaderPolicy(text);
  if (!header) warnings.push({ kind: "missing-header", detail: "no SHA-pin policy header comment in first 40 lines (WARN only — bootstrap tolerance; see sprint/121-pinguard.md patch)" });
  return { ok: problems.length === 0, actions, problems, warnings, headerPresent: header };
}

/* ---------------- fix ---------------- */

function semverMax(tags) {
  const ok = tags.filter((t) => SEMVER_COMMENT.test(t));
  if (!ok.length) return null;
  const key = (t) => t.slice(1).split(/[-+]/)[0].split(".").map(Number);
  return ok.sort((a, b) => {
    const ka = key(a), kb = key(b);
    for (let i = 0; i < 3; i++) if (ka[i] !== kb[i]) return kb[i] - ka[i];
    return b.localeCompare(a);
  })[0];
}

export async function fixYaml(text, { resolveTagToSha, resolveShaToTags } = {}) {
  if (typeof resolveTagToSha !== "function" || typeof resolveShaToTags !== "function") {
    throw new Error("fixYaml requires injected resolvers {resolveTagToSha, resolveShaToTags}");
  }
  const lines = String(text).split("\n");
  const fixes = [];
  const unresolved = [];
  const networkErrors = [];
  const actions = parseUses(text);
  for (const a of actions) {
    const lineIdx = a.line - 1;
    const origLine = lines[lineIdx];
    const rewrite = (newRef, newComment) => {
      lines[lineIdx] = origLine.replace(a.ref, `${newRef} # ${newComment}`);
    };
    try {
      if (a.docker || a.rev === null || SHORTHEX.test(a.rev)) { unresolved.push({ line: a.line, ref: a.ref, reason: a.docker ? "docker:// unsupported" : a.rev === null ? "malformed (no @ref)" : "short/non-full SHA — resolve manually to a full 40-hex SHA first" }); continue; }
      if (SHA40.test(a.rev)) {
        if (a.comment && SEMVER_COMMENT.test(a.comment)) continue; // already compliant
        const tags = await resolveShaToTags(a.ownerRepo, a.rev.toLowerCase());
        const pick = semverMax(tags || []);
        if (pick) { rewrite(`${a.name}@${a.rev.toLowerCase()}`, pick); fixes.push({ line: a.line, ref: a.ref, action: "added-comment", version: pick }); }
        else unresolved.push({ line: a.line, ref: a.ref, reason: `no vX.Y.Z tag found pointing at ${a.rev.slice(0, 12)}… (candidates: ${(tags || []).join(", ") || "none"})` });
        continue;
      }
      // tag-only
      const sha = await resolveTagToSha(a.ownerRepo, a.rev);
      if (!sha || !SHA40.test(sha)) { unresolved.push({ line: a.line, ref: a.ref, reason: `API did not return a full SHA for tag "${a.rev}"` }); continue; }
      let version = SEMVER_COMMENT.test(a.rev) ? a.rev : null;
      if (!version) {
        const tags = await resolveShaToTags(a.ownerRepo, sha.toLowerCase());
        version = semverMax(tags || []);
      }
      if (!version) { unresolved.push({ line: a.line, ref: a.ref, reason: `resolved ${a.rev} -> ${sha.slice(0, 12)}… but no vX.Y.Z tag names that commit; pin manually with its release comment` }); continue; }
      rewrite(`${a.name}@${sha.toLowerCase()}`, version);
      fixes.push({ line: a.line, ref: a.ref, action: "pinned-tag", sha: sha.toLowerCase(), version });
    } catch (e) {
      if (e && e.network) { networkErrors.push({ line: a.line, ref: a.ref, error: e.message }); continue; }
      unresolved.push({ line: a.line, ref: a.ref, reason: String(e.message || e) });
    }
  }
  return { text: lines.join("\n"), fixes, unresolved, networkErrors };
}

export function manualCommands(unresolved, networkErrors) {
  const cmds = [];
  for (const u of [...unresolved, ...networkErrors]) {
    const name = String(u.ref || "").split("@")[0];
    const rev = String(u.ref || "").split("@").slice(1).join("@");
    if (name && rev) cmds.push(`# resolve manually (never guess a SHA):`);
    if (name && rev) cmds.push(`curl -s https://api.github.com/repos/${name}/commits/${encodeURIComponent(rev)}   # read .sha`);
    if (name) cmds.push(`git ls-remote https://github.com/${name}.git 'refs/tags/v*'   # find the vX.Y.Z tag for your SHA`);
  }
  return [...new Set(cmds)];
}

/* ---------------- CLI ---------------- */

const USAGE = `Usage:
  node scripts/check-pins.mjs check [--file <workflow.yml>] [--json]
  node scripts/check-pins.mjs fix --file <in.yml> --out <out.yml> [--dry-run] [--json]
Default check file: nearest .github/workflows/winkit-ci.yml walking up from this script.
fix never edits in place: --out must differ from --file. Exit 0 ok · 1 violations/unresolved · 2 usage/network.`;

function defaultWorkflow() {
  let dir = HERE;
  for (let i = 0; i < 6; i++) {
    const cand = path.join(dir, ".github", "workflows", "winkit-ci.yml");
    if (fs.existsSync(cand)) return cand;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return path.join(HERE, ".github", "workflows", "winkit-ci.yml");
}

const isMain = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) {
  const argv = process.argv.slice(2);
  const flagVal = (n) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] ? argv[i + 1] : undefined; };
  if (argv.includes("--help") || argv.includes("-h")) { console.log(USAGE); process.exit(0); }
  const cmd = (argv.find((a) => !a.startsWith("-")) || "check").toLowerCase();
  const json = argv.includes("--json");
  try {
    if (cmd === "check") {
      const file = path.resolve(flagVal("--file") || defaultWorkflow());
      if (!fs.existsSync(file)) { console.error(`check: file not found: ${file}`); process.exit(2); }
      const res = checkText(fs.readFileSync(file, "utf8"));
      if (json) console.log(JSON.stringify({ command: "check", file, ok: res.ok, headerPresent: res.headerPresent, actions: res.actions.map((a) => ({ line: a.line, ref: a.ref, verdict: a.verdict })), problems: res.problems, warnings: res.warnings }, null, 2));
      else {
        console.log(`pin-guard check ${file} — ${res.ok ? "PASS" : "FAIL"} (${res.actions.length} uses: line(s))`);
        for (const a of res.actions) console.log(`  [${a.verdict || "?"}] line ${a.line}: ${a.ref}${a.comment ? ` # ${a.comment}` : ""}`);
        for (const w of res.warnings) console.log(`  WARN ${w.detail}`);
        for (const p of res.problems) console.log(`  FAIL ${p.kind} line ${p.line}: ${p.detail}`);
      }
      process.exit(res.ok ? 0 : 1);
    }
    if (cmd === "fix") {
      const inF = flagVal("--file");
      const outF = flagVal("--out");
      const dry = argv.includes("--dry-run");
      if (!inF || (!outF && !dry)) { console.error(`fix requires --file <in> and --out <out> (or --dry-run)\n\n${USAGE}`); process.exit(2); }
      const inAbs = path.resolve(inF);
      const outAbs = outF ? path.resolve(outF) : null;
      if (outAbs && outAbs === inAbs) { console.error("fix: refusing to edit in place (--out must differ from --file)"); process.exit(2); }
      if (!fs.existsSync(inAbs)) { console.error(`fix: input not found: ${inAbs}`); process.exit(2); }
      const inputText = fs.readFileSync(inAbs, "utf8");
      const res = await fixYaml(inputText, { resolveTagToSha: makeFetchResolver(), resolveShaToTags: makeLsRemoteResolver() });
      if (res.networkErrors.length) {
        console.error("fix: NETWORK FAILURE — no SHA was guessed and no output written. Resolve manually:");
        for (const c of manualCommands(res.unresolved, res.networkErrors)) console.error(`  ${c}`);
        for (const e of res.networkErrors) console.error(`  network: line ${e.line} ${e.ref}: ${e.error}`);
        process.exit(2);
      }
      if (!dry && outAbs) fs.writeFileSync(outAbs, res.text);
      const summary = { command: "fix", file: inAbs, out: dry ? null : outAbs, dryRun: dry, fixes: res.fixes, unresolved: res.unresolved };
      if (json) console.log(JSON.stringify(summary, null, 2));
      else {
        console.log(`pin-guard fix ${inAbs} -> ${dry ? "(dry-run, nothing written)" : outAbs} — ${res.fixes.length} fix(es), ${res.unresolved.length} unresolved`);
        for (const f of res.fixes) console.log(`  FIXED line ${f.line} ${f.ref} [${f.action}] ${f.version ? `# ${f.version}` : ""}`);
        for (const u of res.unresolved) console.log(`  UNRESOLVED line ${u.line} ${u.ref}: ${u.reason}`);
        if (res.unresolved.length) { console.log("  manual resolution:"); for (const c of manualCommands(res.unresolved, [])) console.log(`  ${c}`); }
      }
      process.exit(res.unresolved.length ? 1 : 0);
    }
    console.error(`unknown command: ${cmd}\n\n${USAGE}`);
    process.exit(2);
  } catch (e) {
    console.error(`error: ${e.message}\n\n${USAGE}`);
    process.exit(2);
  }
}
