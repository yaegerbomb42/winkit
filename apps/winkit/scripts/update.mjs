#!/usr/bin/env node
// BUILDER-16 — safe self-update train for the 24/7 Winkit install.
//
// Implements the update flow from sprint/08-service.md §6 with guard rails:
//   preflight → snapshot ~/.winkit (copy + sha256 manifest) → git pull --ff-only
//   → npm ci → npm run build → restart service → health gate (GET :7777/ping)
//   → on ANY failure after the pull: rollback (git checkout recorded sha,
//     restore snapshot with hash verification, restart attempt), exit non-zero.
//
// DRY-RUN IS THE DEFAULT: without --apply this script prints the full plan and
// changes nothing (the only commands it runs are read-only git inspections
// with GIT_OPTIONAL_LOCKS=0). It never prints secret values; see
// sprint/16-update.md for the snapshot policy and limits.
//
//   node scripts/update.mjs                                  # dry-run plan
//   node scripts/update.mjs --apply --platform launchd       # real update (macOS)
//   node scripts/update.mjs --apply --platform systemd --skip-build

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const ROLLBACK_PHASES = ["pull", "npm-ci", "build", "restart", "health"];
export const PHASES = ["preflight", "snapshot", ...ROLLBACK_PHASES, "done"];

/* ---------------- args / config ---------------- */

export function parseArgs(argv = []) {
  const opts = {
    apply: false,
    platform: "none", // none = print restart commands, never execute them
    skipBuild: false,
    healthTimeout: 30, // seconds
    port: 7777,
    repo: undefined,
    home: undefined,
    snapshotDir: undefined,
    allowedDirtyPrefixes: [],
    help: false,
  };
  const parsePort = (v, flag) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`${flag} must be an integer 1-65535, got: ${v}`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    let flag = raw;
    let inline;
    if (raw.startsWith("--") && raw.includes("=")) {
      flag = raw.slice(0, raw.indexOf("="));
      inline = raw.slice(raw.indexOf("=") + 1);
    }
    const value = () => {
      if (inline !== undefined) return inline;
      if (i + 1 >= argv.length) throw new Error(`missing value for ${flag}`);
      return argv[++i];
    };
    switch (flag) {
      case "-h": case "--help": opts.help = true; break;
      case "--apply": opts.apply = true; break;
      case "--skip-build": opts.skipBuild = true; break;
      case "--platform": {
        const v = value();
        if (!["launchd", "systemd", "none"].includes(v)) throw new Error(`--platform must be launchd|systemd|none, got: ${v}`);
        opts.platform = v;
        break;
      }
      case "--health-timeout": {
        const n = Number(value());
        if (!Number.isFinite(n) || n <= 0) throw new Error(`--health-timeout must be a positive number of seconds, got: ${n}`);
        opts.healthTimeout = n;
        break;
      }
      case "--port": opts.port = parsePort(value(), "--port"); break;
      case "--repo": opts.repo = String(value()); break;
      case "--home": opts.home = String(value()); break;
      case "--snapshot-dir": opts.snapshotDir = String(value()); break;
      case "--allow-dirty-prefix": opts.allowedDirtyPrefixes.push(String(value())); break;
      default: throw new Error(`unknown flag: ${raw} (try --help)`);
    }
  }
  return opts;
}

function expandHome(p) {
  const home = os.homedir();
  if (p === "~") return home;
  if (p.startsWith("~/")) return path.join(home, p.slice(2));
  return p;
}

export function resolveConfig(opts) {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const repo = path.resolve(expandHome(opts.repo || path.resolve(scriptDir, "..")));
  const home = path.resolve(expandHome(opts.home || path.join(os.homedir(), ".winkit")));
  const snapshotParent = path.resolve(expandHome(opts.snapshotDir || path.join(home, "snapshots")));
  let uid = null;
  try { uid = typeof process.getuid === "function" ? process.getuid() : null; } catch { uid = null; }
  return {
    apply: !!opts.apply,
    platform: opts.platform || "none",
    skipBuild: !!opts.skipBuild,
    healthTimeoutSec: opts.healthTimeout ?? 30,
    port: opts.port ?? 7777,
    repo,
    home,
    snapshotParent,
    allowedDirtyPrefixes: Array.isArray(opts.allowedDirtyPrefixes) ? [...opts.allowedDirtyPrefixes] : [],
    uid,
  };
}

/* ---------------- hashing / snapshot policy ---------------- */

export function hashFile(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

const EXCLUDED_TOP_DIRS = new Set(["logs", "pool", "image", "agent-env", "snapshots"]);
const SECRET_FILE_RE = /(secret|credential|\.pass$|\.sock$)/i;

/**
 * Snapshot policy (see 16-update.md): copy state-critical metadata, never
 * workspace content or secret-shaped files.
 *   include: top-level state files, runs/**, run/** (non-secret),
 *            checkpoints manifests (*.json), workspaces/<id>/.winkit/**,
 *            workspaces/<id>/*.json, <id>.home/.claude/projects/** + config
 *   skip:    logs/, pool/, image/, agent-env/, snapshots/, workspace content,
 *            *.pass/*.sock/secret-shaped files, symlinks (never followed)
 */
function walkSnapshot(home, relDir, mode, files, skipped) {
  const absDir = relDir ? path.join(home, ...relDir.split("/")) : home;
  let entries;
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return;
  }
  for (const entry of entries) {
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) {
      skipped.push({ path: rel, reason: "symlink not followed" });
      continue;
    }
    if (entry.isDirectory()) {
      let nextMode = null;
      let reason = null;
      if (mode === "top") {
        if (EXCLUDED_TOP_DIRS.has(entry.name)) reason = `top-level '${entry.name}/' excluded (non-state or secret material)`;
        else if (entry.name === "runs") nextMode = "all";
        else if (entry.name === "run") nextMode = "runDir";
        else if (entry.name === "checkpoints") nextMode = "checkpoints";
        else if (entry.name === "workspaces") nextMode = "workspaces";
        else if (entry.name === "workspace") nextMode = "workspace";
        else reason = "unknown top-level dir not in snapshot policy";
      } else if (mode === "all" || mode === "runDir" || mode === "checkpoints") {
        nextMode = mode;
      } else if (mode === "workspaces") {
        nextMode = entry.name.endsWith(".home") ? "vmHome" : "workspace";
      } else if (mode === "workspace") {
        if (entry.name === ".winkit") nextMode = "all";
        else reason = "workspace content (not metadata)";
      } else if (mode === "vmHome") {
        if (entry.name === ".claude") nextMode = "claudeHome";
        else reason = "VM home content outside .claude (not snapshotted)";
      } else if (mode === "claudeHome") {
        if (entry.name === "projects") nextMode = "all";
        else reason = "Claude home content outside projects/ (not snapshotted)";
      }
      if (nextMode) walkSnapshot(home, rel, nextMode, files, skipped);
      else skipped.push({ path: rel, reason: reason || "excluded by snapshot policy" });
      continue;
    }
    if (!entry.isFile()) {
      skipped.push({ path: rel, reason: "non-regular file not snapshotted" });
      continue;
    }
    let include = false;
    let reason = "not state-critical under snapshot policy";
    if (mode === "top") {
      if (entry.name.startsWith(".env")) reason = "env/secret-shaped file excluded";
      else if (entry.name.endsWith(".sock")) reason = "socket file excluded";
      else include = true;
    } else if (mode === "all") {
      include = true;
    } else if (mode === "runDir") {
      if (SECRET_FILE_RE.test(entry.name)) reason = "secret/socket-shaped file excluded";
      else include = true;
    } else if (mode === "checkpoints") {
      if (entry.name.endsWith(".json")) include = true;
      else reason = "checkpoint payload (only *.json manifests snapshotted)";
    } else if (mode === "workspace") {
      if (entry.name.endsWith(".json")) include = true;
      else reason = "workspace content (not metadata)";
    } else if (mode === "vmHome") {
      if (entry.name === ".claude.json") include = true;
      else reason = "VM home content outside .claude/projects (not snapshotted)";
    } else if (mode === "claudeHome") {
      if (entry.name.endsWith(".json")) include = true;
      else reason = "Claude home content outside projects/ (not snapshotted)";
    } else if (mode === "workspaces") {
      reason = "loose file directly under workspaces/ excluded";
    }
    if (!include) {
      skipped.push({ path: rel, reason });
      continue;
    }
    const abs = path.join(home, ...rel.split("/"));
    const st = fs.statSync(abs);
    files.push({ path: rel, bytes: st.size, sha256: hashFile(abs), mode: st.mode & 0o777 });
  }
}

/** Pure-ish (fs reads only): build the snapshot manifest for a state home. */
export function buildManifest(home, opts = {}) {
  const absHome = path.resolve(home);
  if (!fs.existsSync(absHome) || !fs.statSync(absHome).isDirectory()) {
    throw new Error(`state home does not exist or is not a directory: ${absHome}`);
  }
  const files = [];
  const skipped = [];
  walkSnapshot(absHome, "", "top", files, skipped);
  files.sort((a, b) => a.path.localeCompare(b.path));
  const now = opts.now ? new Date(opts.now) : new Date();
  return {
    version: 1,
    kind: "winkit-update-snapshot",
    createdAt: now.toISOString(),
    home: absHome,
    headSha: opts.headSha || null,
    fileCount: files.length,
    totalBytes: files.reduce((a, f) => a + f.bytes, 0),
    files,
    skipped,
  };
}

function timestampStamp(date) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

function safeRel(rel) {
  const parts = String(rel).split(/[\\/]+/).filter(Boolean);
  if (!parts.length || parts.some((p) => p === ".." || p === ".")) throw new Error(`unsafe path in manifest: ${rel}`);
  return parts;
}

/**
 * Copy the home snapshot (never moves/deletes originals): writes to a staging
 * dir then atomically renames into `<snapshotParent>/<timestamp>-<sha7>/`
 * containing `manifest.json` + `files/<relpath>…`. Verifies every copied file.
 */
export function createSnapshot(home, snapshotParent, opts = {}) {
  const manifest = buildManifest(home, opts);
  const now = opts.now ? new Date(opts.now) : new Date(manifest.createdAt);
  const stamp = timestampStamp(now);
  const shaTag = (opts.headSha || manifest.files[0]?.sha256 || "state").slice(0, 7);
  let finalDir = path.join(path.resolve(snapshotParent), `${stamp}-${shaTag}`);
  let n = 1;
  while (fs.existsSync(finalDir)) finalDir = path.join(path.resolve(snapshotParent), `${stamp}-${shaTag}-${++n}`);
  const staging = `${finalDir}.tmp-${process.pid}`;
  fs.mkdirSync(path.join(staging, "files"), { recursive: true, mode: 0o700 });
  try {
    for (const f of manifest.files) {
      const src = path.join(path.resolve(home), ...safeRel(f.path));
      const dst = path.join(staging, "files", ...safeRel(f.path));
      fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
      fs.copyFileSync(src, dst);
      fs.chmodSync(dst, 0o600);
      if (hashFile(dst) !== f.sha256) throw new Error(`snapshot copy hash mismatch for ${f.path}`);
    }
    fs.writeFileSync(path.join(staging, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(staging, finalDir);
  } catch (e) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw e;
  }
  return { snapshotDir: finalDir, manifest };
}

/** Verify every file in a snapshot against its manifest hashes. Reads only. */
export function verifyManifest(snapshotDir, manifestOverride) {
  const errors = [];
  let manifest = manifestOverride;
  if (!manifest) {
    try {
      manifest = JSON.parse(fs.readFileSync(path.join(snapshotDir, "manifest.json"), "utf8"));
    } catch {
      return { ok: false, checked: 0, errors: [`cannot read manifest.json in ${snapshotDir}`], manifest: null };
    }
  }
  let checked = 0;
  for (const f of manifest.files || []) {
    let parts;
    try { parts = safeRel(f.path); } catch (e) { errors.push(e.message); continue; }
    const file = path.join(snapshotDir, "files", ...parts);
    if (!fs.existsSync(file)) { errors.push(`missing snapshot file: ${f.path}`); continue; }
    checked++;
    const actual = hashFile(file);
    if (actual !== f.sha256) errors.push(`hash mismatch: ${f.path} (manifest ${String(f.sha256).slice(0, 12)}… ≠ snapshot ${actual.slice(0, 12)}…)`);
  }
  return { ok: errors.length === 0, checked, errors, manifest };
}

/** Restore a verified snapshot into `home`. Never deletes files not in the manifest. */
export function restoreSnapshot(snapshotDir, home) {
  const v = verifyManifest(snapshotDir);
  if (!v.ok) throw new Error(`snapshot verification failed, refusing to restore: ${v.errors[0] || "unknown error"}`);
  const absHome = path.resolve(home);
  let restored = 0;
  let bytes = 0;
  for (const f of v.manifest.files) {
    const parts = safeRel(f.path);
    const src = path.join(snapshotDir, "files", ...parts);
    const dst = path.join(absHome, ...parts);
    fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
    fs.copyFileSync(src, dst);
    if (f.mode !== undefined) fs.chmodSync(dst, f.mode);
    if (hashFile(dst) !== f.sha256) throw new Error(`restore hash mismatch for ${f.path}`);
    restored++;
    bytes += f.bytes || 0;
  }
  return { restored, bytes, manifest: v.manifest };
}

/* ---------------- git preflight ---------------- */

export function runCommand(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    cwd: opts.cwd,
    encoding: "utf8",
    env: { ...process.env, ...(opts.env || {}) },
  });
  const rawStdout = r.stdout || "";
  const stdout = opts.trimStdout === false ? rawStdout : rawStdout.trim();
  const stderr = (r.stderr || "").trim();
  return { ok: !r.error && r.status === 0, status: r.status ?? -1, stdout, stderr, error: r.error || null };
}

function gitReadonly(repo, args, opts = {}) {
  // GIT_OPTIONAL_LOCKS=0: inspection must not refresh the index (dry-run purity).
  // Status output must NOT be trimmed: the first porcelain line may legitimately
  // start with a space (" M path"), and trimming would clip the path.
  return runCommand("git", ["-C", repo, ...args], { env: { GIT_OPTIONAL_LOCKS: "0" }, trimStdout: opts.trimStdout });
}

export function parseStatusPorcelain(text) {
  const out = [];
  for (const line of String(text || "").split("\n")) {
    if (!line.trim()) continue;
    const status = line.slice(0, 2);
    let rest = line.slice(3);
    let origPath = null;
    if (rest.includes(" -> ")) {
      const [o, n] = rest.split(" -> ");
      origPath = o.replace(/^"|"$/g, "");
      rest = n;
    }
    const p = rest.replace(/^"|"$/g, "");
    out.push({ status, path: p, origPath });
  }
  return out;
}

/** Split porcelain entries into sprint-allowed vs blocked. `sprintPrefix` is posix, e.g. "apps/winkit/sprint/". */
export function classifyDirty(entries, sprintPrefix) {
  const allowed = [];
  const blocked = [];
  for (const e of entries) {
    const p = e.path;
    // Accept both repo-root-relative ("apps/winkit/sprint/…", depending on git's
    // relativePaths config) and cwd-relative-view ("sprint/…") spellings.
    const underSprint = p.startsWith("sprint/")
      || (sprintPrefix ? (p === sprintPrefix.replace(/\/$/, "") || p.startsWith(sprintPrefix) || p.endsWith(`/${sprintPrefix}`) || p.includes(`/${sprintPrefix}`)) : false);
    (underSprint ? allowed : blocked).push(e);
  }
  return { allowed, blocked };
}

/** Generalized variant: allowed when a path matches ANY prefix (same variant
 * rules as classifyDirty). The cwd-relative "sprint/" shorthand counts only
 * when allowSprintShorthand is set (getPreflight sets it iff the computed
 * sprint prefix is among the prefixes, preserving default behaviour). */
export function classifyDirtyMulti(entries, prefixes, { allowSprintShorthand = false } = {}) {
  const allowed = [];
  const blocked = [];
  for (const e of entries) {
    const p = e.path;
    const hit = (allowSprintShorthand && p.startsWith("sprint/"))
      || (prefixes || []).some((prefix) => prefix && (p === prefix.replace(/\/$/, "") || p.startsWith(prefix) || p.endsWith(`/${prefix}`) || p.includes(`/${prefix}`)));
    (hit ? allowed : blocked).push(e);
  }
  return { allowed, blocked };
}
/** Read-only preflight. Never fetches (no network) unless explicitly asked. */
export function getPreflight(repo, opts = {}) {
  const absRepo = path.resolve(repo);
  const blocked = [];
  const warnings = [];
  const top = gitReadonly(absRepo, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) {
    return {
      ok: false, repo: absRepo, repoRoot: null, headSha: null, branch: null, upstream: null,
      ahead: null, behind: null, diverged: false, dirty: [], sprintDirty: [], dirtyBeyondSprint: [],
      blocked: [`not a git repository: ${absRepo}`], warnings,
    };
  }
  const repoRoot = top.stdout;
  const head = gitReadonly(absRepo, ["rev-parse", "HEAD"]);
  const headSha = head.ok ? head.stdout : null;
  if (!headSha) blocked.push("cannot resolve HEAD (empty repo?)");
  const branchRes = gitReadonly(absRepo, ["symbolic-ref", "--short", "-q", "HEAD"]);
  const branch = branchRes.ok ? branchRes.stdout : null;
  if (!branch) warnings.push("detached HEAD (git pull --ff-only needs a branch with an upstream)");
  // --untracked-files=all: list files individually (normal collapses whole dirs to "sprint/").
  const statusRes = gitReadonly(absRepo, ["status", "--porcelain=v1", "--untracked-files=all"], { trimStdout: false });
  const dirty = statusRes.ok ? parseStatusPorcelain(statusRes.stdout) : [];
  const sprintAbs = path.join(absRepo, "sprint");
  let sprintPrefix = path.relative(repoRoot, sprintAbs).split(path.sep).join("/") + "/";
  if (sprintPrefix.startsWith("..")) sprintPrefix = "sprint/";
  let allowed;
  let dirtyBlocked;
  if (Array.isArray(opts.allowedDirtyPrefixes) && opts.allowedDirtyPrefixes.length) {
    const res = classifyDirtyMulti(dirty, opts.allowedDirtyPrefixes, { allowSprintShorthand: opts.allowedDirtyPrefixes.includes(sprintPrefix) });
    allowed = res.allowed;
    dirtyBlocked = res.blocked;
  } else {
    ({ allowed, blocked: dirtyBlocked } = classifyDirty(dirty, sprintPrefix));
  }
  const dirtyLabel = Array.isArray(opts.allowedDirtyPrefixes) && opts.allowedDirtyPrefixes.length ? opts.allowedDirtyPrefixes.join(", ") : "sprint/";
  if (dirtyBlocked.length) {
    blocked.push(`working tree dirty beyond ${dirtyLabel} (${dirtyBlocked.length} entr${dirtyBlocked.length === 1 ? "y" : "ies"}): ${dirtyBlocked.slice(0, 5).map((d) => d.path).join(", ")}${dirtyBlocked.length > 5 ? ", …" : ""}`);
  }
  const upRes = gitReadonly(absRepo, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]);
  const upstream = upRes.ok ? upRes.stdout : null;
  if (!upstream) blocked.push("no upstream configured for HEAD (cannot prove fast-forward; run git branch --set-upstream-to first)");
  let ahead = null;
  let behind = null;
  if (upstream && headSha) {
    const counts = gitReadonly(absRepo, ["rev-list", "--left-right", "--count", `HEAD...${upstream}`]);
    if (counts.ok) {
      const [a, b] = counts.stdout.split(/\s+/).map(Number);
      ahead = a; behind = b;
    }
  }
  const diverged = !!(ahead > 0 && behind > 0);
  if (diverged) blocked.push(`HEAD diverged from ${upstream} (ahead ${ahead}, behind ${behind}) — --ff-only would refuse`);
  if (branch && branch !== upstream?.split("/").slice(-1)[0] && ahead > 0) warnings.push(`local branch is ahead of upstream by ${ahead} commit(s); update will fast-forward only (local commits preserved)`);
  return {
    ok: blocked.length === 0,
    repo: absRepo, repoRoot, headSha, branch, upstream, ahead, behind, diverged,
    dirty, sprintDirty: allowed, dirtyBeyondSprint: dirtyBlocked,
    ...(Array.isArray(opts.allowedDirtyPrefixes) && opts.allowedDirtyPrefixes.length ? { allowedDirtyPrefixes: [...opts.allowedDirtyPrefixes] } : {}),
    blocked, warnings,
  };
}

/* ---------------- restart / plan / rollback decisions ---------------- */

export function restartCommands(platform, opts = {}) {
  const web = opts.web !== false;
  if (platform === "launchd") {
    const uid = opts.uid ?? 501;
    const cmds = [{ cmd: "launchctl", args: ["kickstart", "-k", `gui/${uid}/com.winkit.daemon`], display: `launchctl kickstart -k gui/${uid}/com.winkit.daemon` }];
    if (web) cmds.push({ cmd: "launchctl", args: ["kickstart", "-k", `gui/${uid}/com.winkit.web`], display: `launchctl kickstart -k gui/${uid}/com.winkit.web` });
    return cmds;
  }
  if (platform === "systemd") {
    const units = web ? ["winkit-daemon", "winkit-web"] : ["winkit-daemon"];
    return units.map((u) => ({ cmd: "sudo", args: ["systemctl", "restart", u], display: `sudo systemctl restart ${u}` }));
  }
  return [];
}

function suggestedPlatform(cfg) {
  if (cfg.platform && cfg.platform !== "none") return cfg.platform;
  return process.platform === "darwin" ? "launchd" : "systemd";
}

/** Pure: build the ordered step plan. `execution` ∈ run | print-only | skipped. */
export function planSteps(cfg) {
  const apply = !!cfg.apply;
  const platform = cfg.platform || "none";
  const exec = (when) => (apply ? when : "print-only");
  const restarts = restartCommands(suggestedPlatform(cfg), { web: !cfg.skipBuild, uid: cfg.uid ?? 501 });
  const headTag = cfg.headSha || (cfg.preflight && cfg.preflight.headSha) || "<recorded-sha>";
  const dirtyLabel = Array.isArray(cfg.allowedDirtyPrefixes) && cfg.allowedDirtyPrefixes.length ? cfg.allowedDirtyPrefixes.join(", ") : "sprint/";
  return [
    {
      id: "preflight", phase: "preflight",
      title: `Preflight: git clean-ish (dirty beyond ${dirtyLabel} refuses), record HEAD sha, upstream divergence check`,
      execution: "run", // read-only inspection; runs even in dry-run
      commands: [`git -C ${cfg.repo} rev-parse HEAD`, `git -C ${cfg.repo} status --porcelain=v1`, `git -C ${cfg.repo} rev-list --left-right --count HEAD...@{upstream}`],
      detail: cfg.preflight ? `HEAD=${cfg.preflight.headSha || "?"} branch=${cfg.preflight.branch || "(detached)"} upstream=${cfg.preflight.upstream || "none"} ahead=${cfg.preflight.ahead} behind=${cfg.preflight.behind}` : "read-only git inspection (no fetch, no network)",
    },
    {
      id: "snapshot", phase: "snapshot",
      title: "Snapshot state home (copy, never move) with sha256 manifest",
      execution: exec("run"),
      commands: [`snapshot ${cfg.home} -> ${path.join(cfg.snapshotParent, "<timestamp>-<head7>")} (+manifest.json)`],
      detail: "includes sessions.json, autonomous/scheduler json, runs/**, workspace .winkit metadata, .claude/projects; excludes logs/, pool/, image/, agent-env/, secret-shaped files",
    },
    {
      id: "pull", phase: "pull",
      title: `git pull --ff-only (fetch first; refuse if diverged or dirty beyond ${dirtyLabel})`,
      execution: exec("run"),
      commands: [`git -C ${cfg.repo} fetch --quiet`, `git -C ${cfg.repo} pull --ff-only`],
    },
    {
      id: "npm-ci", phase: "npm-ci",
      title: "npm ci (clean install from lockfile)",
      execution: exec("run"),
      commands: [`npm ci (cwd=${cfg.repo})`],
    },
    cfg.skipBuild
      ? { id: "build", phase: "build", title: "npm run build", execution: "skipped", reason: "--skip-build", commands: [] }
      : {
          id: "build", phase: "build",
          title: "npm run build (next build)",
          execution: exec("run"),
          commands: [`npm run build (cwd=${cfg.repo})`],
        },
    {
      id: "restart", phase: "restart",
      title: platform === "none" ? "Restart service (print-only: --platform not given)" : "Restart service",
      execution: apply && platform !== "none" ? "run" : "print-only",
      reason: platform === "none" ? "platform=none: exact commands printed, never executed by this tool" : undefined,
      commands: restarts.map((c) => c.display),
    },
    {
      id: "health", phase: "health",
      title: "Health gate: poll daemon /ping until {winkit:true}",
      execution: exec("run"),
      commands: [`GET http://${cfg.host || "127.0.0.1"}:${cfg.port}/ping (every 1s, timeout ${cfg.healthTimeoutSec ?? 30}s)`],
    },
    {
      id: "rollback", phase: "rollback",
      title: "Rollback on ANY failure at/after pull: checkout recorded sha + restore snapshot (hash-verified) + restart attempt",
      execution: exec("run"),
      commands: [
        `git -C ${cfg.repo} checkout ${headTag}`,
        ...(cfg.skipBuild ? [] : [`npm ci (cwd=${cfg.repo})`, `npm run build (cwd=${cfg.repo})`]),
        `restore snapshot manifest -> ${cfg.home} (verify sha256 per file first)`,
        ...restarts.map((c) => c.display),
      ],
      detail: "exit non-zero with a rollback report; leaves repo at the recorded sha (detached — `git checkout <branch>` to return)",
    },
  ];
}

/** Pure decision: must a failure at this phase trigger rollback? */
export function shouldRollback(input) {
  const o = typeof input === "string" ? { phase: input } : input || {};
  const phase = o.phase || o.failedPhase;
  if (o.dryRun) return false;
  if (o.alreadyRolledBack) return false;
  return ROLLBACK_PHASES.includes(phase);
}

/* ---------------- health gate ---------------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function pollHealth(opts = {}) {
  const host = opts.host || "127.0.0.1";
  const port = opts.port || 7777;
  const timeoutMs = opts.timeoutMs ?? 30000;
  const intervalMs = opts.intervalMs ?? 1000;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const deadline = Date.now() + Math.max(0, timeoutMs);
  let attempts = 0;
  let lastError = null;
  let body = null;
  for (;;) {
    attempts++;
    try {
      const ctrl = typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(Math.min(2000, Math.max(250, deadline - Date.now()))) : undefined;
      const res = await fetchImpl(`http://${host}:${port}/ping`, ctrl ? { signal: ctrl } : {});
      body = await res.json().catch(() => null);
      if (res.ok && body && body.winkit === true) return { ok: true, attempts, body, lastError: null };
      lastError = `HTTP ${res.status}${body ? "" : " (no JSON body)"}`;
    } catch (e) {
      lastError = String(e && e.message ? e.message : e);
    }
    if (Date.now() >= deadline) break;
    await sleep(Math.min(intervalMs, Math.max(0, deadline - Date.now())));
  }
  return { ok: false, attempts, body, lastError };
}

/* ---------------- rollback execution ---------------- */

export function executeRollback(cfg, snapshotDir, opts = {}) {
  const run = opts.runner || runCommand;
  const steps = [];
  const note = (label, ok, detail) => steps.push({ label, ok, detail });
  const sha = opts.headSha || cfg.headSha;
  if (!sha) {
    note("git checkout recorded sha", false, "no recorded HEAD sha — cannot roll code back");
  } else {
    const r = run("git", ["-C", cfg.repo, "checkout", sha]);
    note(`git checkout ${sha.slice(0, 7)}`, r.ok, r.ok ? "repo restored (detached HEAD)" : (r.stderr || r.stdout || "git checkout failed"));
  }
  if (opts.rebuild && !cfg.skipBuild) {
    const ci = run("npm", ["ci"], { cwd: cfg.repo });
    note("npm ci (rollback)", ci.ok, ci.ok ? "clean install" : (ci.stderr || "npm ci failed"));
    if (ci.ok) {
      const b = run("npm", ["run", "build"], { cwd: cfg.repo });
      note("npm run build (rollback)", b.ok, b.ok ? "web rebuilt at previous sha" : (b.stderr || "build failed"));
    }
  }
  if (snapshotDir) {
    try {
      const restored = restoreSnapshot(snapshotDir, cfg.home);
      note("restore state snapshot", true, `verified + restored ${restored.restored} file(s), ${restored.bytes} bytes`);
    } catch (e) {
      note("restore state snapshot", false, String(e.message || e));
    }
  } else {
    note("restore state snapshot", false, "no snapshot available");
  }
  const cmds = restartCommands(cfg.platform, { web: !cfg.skipBuild, uid: cfg.uid ?? 501 });
  if (cfg.platform === "none" || !cmds.length) {
    const suggested = restartCommands(suggestedPlatform(cfg), { web: !cfg.skipBuild, uid: cfg.uid ?? 501 });
    note("restart attempt", true, `print-only (platform=${cfg.platform}): ${suggested.map((c) => c.display).join(" ; ")}`);
  } else {
    let allOk = true;
    for (const c of cmds) {
      const r = run(c.cmd, c.args);
      if (!r.ok) allOk = false;
      note(`restart: ${c.display}`, r.ok, r.ok ? "ok" : (r.stderr || "command failed"));
    }
    void allOk;
  }
  const ok = steps.every((s) => s.ok);
  return { ok, steps };
}

/* ---------------- CLI ---------------- */

const HELP = `Winkit safe self-update train — dry-run by default, --apply to execute.

Usage:
  node scripts/update.mjs [options]

Options:
  --apply              execute the update (default: dry-run plan only, zero side effects)
  --platform launchd|systemd|none
                       restart executor; none (default) prints exact restart commands, never runs them
  --skip-build         skip npm run build (and the web restart/rollback-rebuild)
  --health-timeout <s> health-gate timeout in seconds polling GET :<port>/ping (default 30)
  --port <n>           daemon port for the health gate (default 7777)
  --repo <dir>         checkout dir (default: parent of sprint/ = apps/winkit)
  --home <dir>         Winkit state dir to snapshot (default ~/.winkit)
  --snapshot-dir <dir> snapshot parent dir (default <home>/snapshots)
  --allow-dirty-prefix <p>  extra allowed dirty-tree prefix (repeatable; default: sprint/ only)
  -h, --help

Flow (--apply): preflight (record HEAD, refuse dirty-beyond-sprint/diverged)
 -> snapshot home + sha256 manifest -> git fetch + pull --ff-only -> npm ci
 -> npm run build -> restart -> health gate. ANY failure at/after pull rolls
 back: git checkout <recorded sha> + hash-verified snapshot restore + restart
 attempt, then exits non-zero with a report. See sprint/16-update.md.`;

function printPlan(cfg, preflight, modeLabel) {
  const steps = planSteps({ ...cfg, preflight });
  const dirtyLabel = Array.isArray(cfg.allowedDirtyPrefixes) && cfg.allowedDirtyPrefixes.length ? cfg.allowedDirtyPrefixes.join(", ") : "sprint/";
  console.log(`winkit update train — ${modeLabel}`);
  console.log(`  repo=${cfg.repo}`);
  console.log(`  home=${cfg.home}  snapshots=${cfg.snapshotParent}`);
  console.log(`  platform=${cfg.platform} port=${cfg.port} skipBuild=${cfg.skipBuild} healthTimeout=${cfg.healthTimeoutSec}s`);
  if (preflight) {
    console.log(`  preflight: HEAD=${preflight.headSha || "none"} branch=${preflight.branch || "(detached)"} upstream=${preflight.upstream || "none"} ahead=${preflight.ahead} behind=${preflight.behind} diverged=${preflight.diverged}`);
    console.log(`  preflight: dirty entries=${preflight.dirty.length} (${dirtyLabel} allowed=${preflight.sprintDirty.length}, beyond-${dirtyLabel}=${preflight.dirtyBeyondSprint.length})`);
    for (const w of preflight.warnings) console.log(`  preflight warning: ${w}`);
    for (const b of preflight.blocked) console.log(`  preflight BLOCKED: ${b}`);
    for (const d of preflight.dirtyBeyondSprint.slice(0, 8)) console.log(`    dirty-beyond-${dirtyLabel}: [${d.status}] ${d.path}`);
  }
  console.log("  plan:");
  steps.forEach((s, i) => {
    const tag = s.execution === "skipped" ? "SKIP" : s.execution === "print-only" ? "PRINT" : "RUN";
    console.log(`    ${i + 1}. [${s.id}] (${tag}) ${s.title}${s.reason ? ` — ${s.reason}` : ""}`);
    for (const c of s.commands) console.log(`       $ ${c}`);
    if (s.detail) console.log(`       ${s.detail}`);
  });
  return steps;
}

async function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(`error: ${e.message}\n\n${HELP}`);
    return 2;
  }
  if (opts.help) {
    console.log(HELP);
    return 0;
  }
  const cfg = resolveConfig(opts);
  const preflight = getPreflight(cfg.repo, { allowedDirtyPrefixes: cfg.allowedDirtyPrefixes });
  cfg.headSha = preflight.headSha;

  if (!cfg.apply) {
    printPlan(cfg, preflight, "DRY-RUN (default) — no changes will be made");
    console.log(preflight.ok
      ? "verdict: READY — re-run with --apply to execute this plan."
      : "verdict: BLOCKED — --apply would refuse until the preflight items above are resolved. Nothing was changed.");
    console.log("dry-run: zero side effects (read-only git inspection only).");
    return 0;
  }

  console.log("winkit update train — APPLY");
  if (!preflight.ok) {
    printPlan(cfg, preflight, "APPLY REFUSED");
    console.error("refusing to apply: preflight blocked (nothing changed, no snapshot taken).");
    return 1;
  }
  if (!fs.existsSync(cfg.home)) {
    console.error(`refusing to apply: state home does not exist: ${cfg.home}`);
    return 1;
  }

  let phase = "preflight";
  let snapshotDir = null;
  let snapshotManifest = null;
  try {
    phase = "snapshot";
    const snap = createSnapshot(cfg.home, cfg.snapshotParent, { headSha: preflight.headSha });
    snapshotDir = snap.snapshotDir;
    snapshotManifest = snap.manifest;
    const v = verifyManifest(snapshotDir);
    if (!v.ok) throw Object.assign(new Error(`snapshot verification failed: ${v.errors[0]}`), { phase });
    console.log(`snapshot: ${snapshotDir} (${snapshotManifest.fileCount} files, ${snapshotManifest.totalBytes} bytes, manifest verified)`);

    phase = "pull";
    const fetched = runCommand("git", ["-C", cfg.repo, "fetch", "--quiet"]);
    if (!fetched.ok) throw Object.assign(new Error(`git fetch failed: ${fetched.stderr || fetched.stdout}`), { phase });
    const fresh = getPreflight(cfg.repo, { allowedDirtyPrefixes: cfg.allowedDirtyPrefixes });
    if (!fresh.ok) throw Object.assign(new Error(`preflight failed after fetch: ${fresh.blocked.join("; ")}`), { phase });
    const pulled = runCommand("git", ["-C", cfg.repo, "pull", "--ff-only"]);
    if (!pulled.ok) throw Object.assign(new Error(`git pull --ff-only failed: ${pulled.stderr || pulled.stdout}`), { phase });
    const afterHead = gitReadonly(cfg.repo, ["rev-parse", "HEAD"]);
    console.log(`pull: ${preflight.headSha?.slice(0, 7)} -> ${afterHead.ok ? afterHead.stdout.slice(0, 7) : "?"}`);

    phase = "npm-ci";
    const ci = runCommand("npm", ["ci"], { cwd: cfg.repo });
    if (!ci.ok) throw Object.assign(new Error(`npm ci failed: ${(ci.stderr || ci.stdout || "").slice(-500)}`), { phase });

    let built = false;
    if (!cfg.skipBuild) {
      phase = "build";
      const b = runCommand("npm", ["run", "build"], { cwd: cfg.repo });
      if (!b.ok) throw Object.assign(new Error(`npm run build failed: ${(b.stderr || b.stdout || "").slice(-500)}`), { phase });
      built = true;
    } else {
      console.log("build: skipped (--skip-build)");
    }

    phase = "restart";
    const restarts = restartCommands(cfg.platform, { web: built, uid: cfg.uid ?? 501 });
    if (cfg.platform === "none") {
      const suggested = restartCommands(suggestedPlatform(cfg), { web: built, uid: cfg.uid ?? 501 });
      console.log(`restart: print-only (platform=none). Run:\n${suggested.map((c) => `  $ ${c.display}`).join("\n")}`);
    } else {
      for (const c of restarts) {
        const r = runCommand(c.cmd, c.args);
        if (!r.ok) throw Object.assign(new Error(`restart failed: ${c.display}: ${r.stderr || r.stdout}`), { phase });
        console.log(`restart: ${c.display} ok`);
      }
    }

    phase = "health";
    const health = await pollHealth({ port: cfg.port, timeoutMs: cfg.healthTimeoutSec * 1000, intervalMs: 1000 });
    if (!health.ok) throw Object.assign(new Error(`health gate timed out after ${cfg.healthTimeoutSec}s (${health.attempts} attempts, last: ${health.lastError})`), { phase });

    console.log(`health: ok (${health.attempts} attempt(s), version=${health.body?.version || "?"})`);
    console.log(`done: updated ${preflight.headSha?.slice(0, 7)} -> ${afterHead.ok ? afterHead.stdout.slice(0, 7) : "?"}; snapshot kept at ${snapshotDir}`);
    return 0;
  } catch (e) {
    const failedPhase = e.phase || phase;
    console.error(`FAILED at ${failedPhase}: ${e.message}`);
    if (shouldRollback({ phase: failedPhase, dryRun: false, alreadyRolledBack: false })) {
      console.error("rolling back…");
      const report = executeRollback(cfg, snapshotDir, { headSha: preflight.headSha, rebuild: failedPhase !== "pull" });
      console.log("rollback report:");
      for (const s of report.steps) console.log(`  ${s.ok ? "OK " : "FAIL"} ${s.label} — ${s.detail}`);
      console.error(report.ok ? "rollback completed; repo + state restored to pre-update snapshot. Exiting non-zero." : "rollback INCOMPLETE — see failures above; manual intervention required. Exiting non-zero.");
      return report.ok ? 1 : 2;
    }
    console.error(`no rollback (failure before/at ${failedPhase}; code not pulled or snapshot only). Snapshot (if created): ${snapshotDir || "none"}`);
    return 1;
  }
}

const isMain = (() => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  main().then((code) => { process.exitCode = code; }).catch((e) => { console.error(String(e && e.stack ? e.stack : e)); process.exitCode = 2; });
}
