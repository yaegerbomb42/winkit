#!/usr/bin/env node
// BUILDER-89 — Claude Code readiness audit for the winkit VM (READ-ONLY).
//
// Static analysis answering "can Claude Code actually execute inside a winkit
// VM, and what blocks it today?" with file:line evidence from
// public/winkit.mjs + vm/ sources, plus read-only docker inventory
// (`docker images`/`docker info` with timeouts — never build/pull/start).
// Credential values are NEVER read: provider readiness is file existence +
// counts only. See sprint/89-claudeready.md for the quoted real results.
//
//   node scripts/claudeready.mjs                  # audit table
//   node scripts/claudeready.mjs --json           # machine report
//   node scripts/claudeready.mjs --fail-on-blocked # exit 1 if any BLOCKED row
//
// Exit codes: 0 (or BLOCKED without --fail-on-blocked) · 1 if --fail-on-blocked
//             and verdict BLOCKED · 2 usage.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_DIR = path.resolve(SCRIPT_DIR, "..");
const DAEMON_PATH = path.join(REPO_DIR, "public", "winkit.mjs");
export const IMAGE_TAG_RE = /^winkit-vm:[0-9a-f]{10}$/;
export const PREBUILT_TAG_RE = /^ghcr\.io\/yaegerbomb42\/winkit-desktop:[0-9a-f]{10}$/;

/* ---------------- pure helpers (unit-tested) ---------------- */

export function tagForContextHash(fullHex) {
  return "winkit-vm:" + String(fullHex).slice(0, 10);
}

export function parseDockerImages(text) {
  return String(text || "").split("\n").map((s) => s.trim()).filter(Boolean).map((line) => {
    const [ref, createdAt = "", size = ""] = line.split("|");
    const m = ref.match(/^(.*):([^:]+)$/);
    return { ref, repo: m ? m[1] : ref, tag: m ? m[2] : "", createdAt: createdAt.trim(), size: size.trim() };
  });
}

export function compareExpectedTag(expected, images) {
  const matching = images.filter((i) => IMAGE_TAG_RE.test(i.ref) || PREBUILT_TAG_RE.test(i.ref));
  return { expected, present: images.some((i) => i.ref === expected), matching };
}

/** First matching line under maxLineLen (skips the daemon's giant embedded-string lines). */
export function findEvidence(text, regex, { maxLineLen = 500, excerptLen = 190 } = {}) {
  const lines = String(text || "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length > maxLineLen) continue;
    if (regex.test(line)) return { line: i + 1, excerpt: line.trim().slice(0, excerptLen) };
  }
  return null;
}

const SECRET_ENV_NAMES = new Set(["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "GH_TOKEN", "GITHUB_TOKEN", "SLACK_BOT_TOKEN", "WINKIT_PROXY_TOKEN"]);

/**
 * Classify one env var name by how the in-VM Claude gets it and how failure
 * surfaces. Pure function over names only (never values).
 */
export function classifyCredVar(name) {
  const n = String(name);
  if (n === "x-winkit-proxy-token") {
    return { name: n, valueClass: "host proxy auth header (bridge presents the per-workspace proxy token)", injection: "in-VM bridge sets it per request from /run/winkit/proxy-token; host handler constant-time-compares (401 on mismatch)", failureMode: "fail-at-use (401 proxy authentication required)" };
  }
  if (n === "SERVICE_ENV_NAMES") {
    return { name: n, valueClass: "service-connector env names stripped from exec env by design", injection: "never reaches VM env; the host proxy resolves service secrets per request", failureMode: "n/a (proxy-only by design; missing credential → 503 at use)" };
  }
  if (n.startsWith("ANTHROPIC_BASE_URL")) {
    return { name: n, valueClass: "bridge-endpoint (host secret proxy via in-VM bridge)", injection: "startRun docker-exec env, set per run by daemon", failureMode: "fail-at-use (bridge/proxy unreachable → Claude API errors, journal error)" };
  }
  if (n === "ANTHROPIC_API_KEY") {
    return { name: n, valueClass: "per-workspace proxy token — NOT a real Anthropic key", injection: "startRun docker-exec env (w.proxyToken); bridge swaps it for x-winkit-proxy-token header; host injects real key", failureMode: "fail-at-use (401 proxy authentication required)" };
  }
  if (n === "WINKIT_PROXY_TOKEN") {
    return { name: n, valueClass: "must NOT be present in VM env (explicitly stripped from connector env)", injection: "never — bridge reads /run/winkit/proxy-token file instead", failureMode: "n/a (must-not-be-present)" };
  }
  if (n === "WINKIT_SECRET_PROXY_PORT") {
    return { name: n, valueClass: "proxy port — container-env fallback only", injection: "createArgs -e (tcp transport); primary channel is secret-proxy.port file in /run/winkit, read per request", failureMode: "fail-at-use (bridge 502 secret proxy unreachable)" };
  }
  if (n === "WINKIT_SECRET_PROXY_HOST") {
    return { name: n, valueClass: "bridge upstream host (default host.docker.internal)", injection: "bridge process env fallback; host-gateway add-host at container create", failureMode: "fail-at-use (bridge 502)" };
  }
  if (n.startsWith("ANTHROPIC_")) {
    return { name: n, valueClass: "stripped from connector-supplied env (daemon deletes ANTHROPIC_* agent secrets)", injection: "never from connectors; only daemon-set ANTHROPIC_BASE_URL/API_KEY reach the VM", failureMode: "fail-at-use if Claude expects it and it is absent" };
  }
  if (n === "HOME" || n === "DISPLAY" || n === "IS_SANDBOX" || n === "DISABLE_AUTOUPDATER" || n.startsWith("CLAUDE_CODE_")) {
    return { name: n, valueClass: "static harness env", injection: "startRun docker-exec env, constant values", failureMode: "fail-at-boot only if image/entrypoint broken" };
  }
  if (SECRET_ENV_NAMES.has(n) || /(TOKEN|API_KEY|SECRET|PASSWORD|CREDENTIAL)/i.test(n)) {
    return { name: n, valueClass: "connector secret — by name only in exec argv, value via host 0400 env file → docker CLI env", injection: "host vault/connector activation resolves value host-side; proxy injects real credential per request", failureMode: "fail-at-use (503 no credential configured / upstream 401)" };
  }
  return { name: n, valueClass: "other/unknown env", injection: "not in the daemon's static exec-env table (may come from image ENV or connector non-secret plan)", failureMode: "unknown" };
}

/** The creds-flow rows traced in the daemon (each verified against source text at audit time). */
export const CREDS_FLOW = [
  { id: "creds-base-url", varName: "ANTHROPIC_BASE_URL", pattern: /ANTHROPIC_BASE_URL:/, unblock: "none — daemon sets it per run; requires VM running + bridge up (77 drill)" },
  { id: "creds-api-key-proxy-token", varName: "ANTHROPIC_API_KEY", pattern: /ANTHROPIC_API_KEY: w\.proxyToken/, unblock: "none — daemon-generated per workspace per process; requires startSecretProxy at run start" },
  { id: "creds-bridge-token-file", varName: "WINKIT_PROXY_TOKEN", pattern: /readToken = \(\)/, unblock: "none — writeRuntimeFiles writes /run/winkit/proxy-token (0400) at VM start/run start" },
  { id: "creds-proxy-port-file", varName: "WINKIT_SECRET_PROXY_PORT", pattern: /secret-proxy\.port/, unblock: "none — host writes secret-proxy.port on proxy start; bridge re-reads per request" },
  { id: "creds-host-token-check", varName: "x-winkit-proxy-token", pattern: /x-winkit-proxy-token/, unblock: "none — host proxy rejects mismatched tokens with 401 at use time" },
  { id: "creds-translator-route", varName: "ANTHROPIC_BASE_URL (translated)", pattern: /secrets\.translator && translator/, unblock: "configure a provider profile (vault) in the UI for non-Anthropic protocols" },
  { id: "creds-connector-strip", varName: "SERVICE_ENV_NAMES", pattern: /SERVICE_ENV_NAMES/, unblock: "none — connector service tokens are stripped from exec env by design (proxy-only)" },
  { id: "creds-secret-by-name", varName: "connector secrets (by name)", pattern: /writeSecretEnvFile/, unblock: "save connector credentials in the UI/vault; missing ones fail at use with proxy 503" },
];

/* ---------------- runners / image computation ---------------- */

export function defaultRunner(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: opts.timeoutMs || 10000, maxBuffer: 4 * 1024 * 1024, env: opts.env });
  return { ok: !r.error && r.status === 0, code: r.error ? -1 : r.status, out: String(r.stdout || "").trim(), err: String(r.stderr || r.error?.message || "").trim() };
}

export async function computeExpectedImage(tempBase, daemonPath = DAEMON_PATH) {
  const ctxDir = fs.mkdtempSync(path.join(tempBase, "winkit89-imgctx-"));
  try {
    const daemon = await import(daemonPath);
    if (typeof daemon.exportVmContext !== "function") throw new Error("exportVmContext not exported by daemon module");
    return daemon.exportVmContext(ctxDir);
  } finally {
    fs.rmSync(ctxDir, { recursive: true, force: true });
  }
}

/* ---------------- audit ---------------- */

function providerMaterial(home) {
  const exists = (rel) => fs.existsSync(path.join(home, rel));
  let profiles = null;
  try {
    const p = JSON.parse(fs.readFileSync(path.join(home, "providers.json"), "utf8"));
    profiles = Array.isArray(p?.profiles) ? p.profiles.length : (p?.profiles && typeof p.profiles === "object" ? Object.keys(p.profiles).length : null);
  } catch { profiles = null; }
  const files = ["vault.enc", "providers.json", "connectors.json", "auth.json"].filter((f) => exists(f));
  return { files, profiles };
}

function workspaceNames(home) {
  try {
    return fs.readdirSync(path.join(home, "workspaces"), { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.endsWith(".home"))
      .map((e) => e.name).sort();
  } catch {
    return [];
  }
}

/**
 * deps: {run, home, daemonText, expectedImage, expectedImageError}
 * daemonText may be injected (tests); otherwise read from disk.
 */
export async function runAudit(opts = {}, deps = {}) {
  const home = deps.home ? path.resolve(deps.home) : path.resolve(opts.home || path.join(os.homedir(), ".winkit"));
  const run = deps.run || defaultRunner;
  const rows = [];
  const add = (id, label, verdict, evidence, unblock) => rows.push({ id, label, verdict, evidence, unblock: unblock || null });

  let daemonText = deps.daemonText || null;
  if (daemonText === null) {
    try { daemonText = fs.readFileSync(DAEMON_PATH, "utf8"); } catch { daemonText = ""; }
  }
  const ev = (pattern) => findEvidence(daemonText, pattern);
  const evStr = (e) => (e ? `public/winkit.mjs:${e.line} ${e.excerpt}` : "no evidence line found");

  // Docker + image inventory (read-only, timed calls)
  const cli = await run("docker", ["--version"], { timeoutMs: 8000 });
  const info = cli?.ok ? await run("docker", ["info", "--format", "{{.ServerVersion}}"], { timeoutMs: 10000 }) : { ok: false, out: "", err: "no docker CLI" };
  add("docker-daemon", "Docker CLI + daemon reachable", cli?.ok && info?.ok ? "GO" : "BLOCKED",
    cli?.ok ? `${(cli.out || "").split("\n")[0]}; server ${(info.out || "").split("\n")[0]}` : `docker unavailable (${cli?.err || "spawn failed"})`,
    cli?.ok && info?.ok ? null : "install/start Docker (or Colima) so `docker info` succeeds");

  let images = [];
  if (info?.ok) {
    const list = await run("docker", ["images", "--format", "{{.Repository}}:{{.Tag}}|{{.CreatedAt}}|{{.Size}}"], { timeoutMs: 15000 });
    images = list?.ok ? parseDockerImages(list.out) : [];
  }
  const expected = deps.expectedImage || null;
  const cmp = compareExpectedTag(expected || "", images);
  add("vm-image-exact", "Exact VM image for current daemon present locally", expected && cmp.present ? "GO" : "BLOCKED",
    expected ? `expected ${expected}; present=${cmp.present}; matching local tags=${cmp.matching.length}` : `expected tag could not be computed (${deps.expectedImageError || "not supplied"})`,
    "start one VM from the UI/daemon normally (pulls/builds the exact winkit-vm:<hash> image), then re-run this audit and the 77 drill — this audit never builds/pulls");
  add("vm-image-staleness", "Stale winkit-vm tags inventory (disk cost only)", "UNKNOWN",
    cmp.matching.length ? `${cmp.matching.length} stale/other-hash tag(s): ${cmp.matching.map((i) => `${i.ref} (${i.createdAt}, ${i.size})`).join("; ")}` : "no winkit-vm:* tags locally",
    "optional: prune stale tags manually (`docker rmi <tag>`) after confirming no container uses them; never required for readiness");

  // Static image-content evidence
  const installEv = ev(/npm install -g @anthropic-ai\/claude-code/);
  if (!installEv) {
    add("claude-code-package", "VM image installs @anthropic-ai/claude-code", "BLOCKED", "no claude-code install line found in daemon Dockerfile text", "add the install to DOCKERFILE in public/winkit.mjs (daemon change, separate task)");
  } else if (/@anthropic-ai\/claude-code@/.test(installEv.excerpt)) {
    add("claude-code-package", "VM image installs @anthropic-ai/claude-code", "GO", evStr(installEv), null);
  } else {
    add("claude-code-package", "VM image installs @anthropic-ai/claude-code", "UNKNOWN", `${evStr(installEv)} — installed UNPINNED (no @version): whatever latest is at image-build time lands in the VM; the winkit-vm:<hash> tag covers Dockerfile text, not resolved package versions`, "pin @anthropic-ai/claude-code@<x.y.z> in the DOCKERFILE (daemon change) for reproducible images");
  }
  const fromEv = ev(/FROM debian:bookworm-slim/);
  const nodeEv = ev(/setup_22\.x/);
  add("toolchain-pinning", "Base image / Node toolchain pinning", "UNKNOWN",
    `${evStr(fromEv)}; ${evStr(nodeEv)} — debian tag and Node 22.x both float at build time`,
    "pin base image by digest and Node version if reproducible VM images are required");

  // Creds flow rows (evidence-gated)
  for (const flow of CREDS_FLOW) {
    const e = ev(flow.pattern);
    const cls = classifyCredVar(flow.varName);
    add(flow.id, `creds: ${flow.varName}`, e ? "GO" : "BLOCKED",
      e ? `${evStr(e)} — ${cls.valueClass}; ${cls.failureMode}` : `no evidence line for ${flow.varName} in daemon source`,
      e ? null : flow.unblock);
  }
  const realKeyEv = ev(/Raw provider\/connector credentials stay on the host/);
  add("creds-real-key-isolation", "Real provider keys never enter the VM", realKeyEv ? "GO" : "UNKNOWN",
    realKeyEv ? `${evStr(realKeyEv)}; host proxy injects credentials per request (createSecretProxyHandler)` : "isolation comment not found",
    null);

  // Host-side provider material (existence + counts only, never values)
  const prov = providerMaterial(home);
  const provVerdict = prov.files.includes("vault.enc") && (prov.profiles ?? 0) >= 1 ? "GO" : prov.files.includes("vault.enc") ? "UNKNOWN" : "BLOCKED";
  add("provider-host-material", "Provider credential material on host (names/counts only)", provVerdict,
    `home files present: ${prov.files.join(", ") || "(none of vault.enc/providers.json/connectors.json/auth.json)"}; provider profiles=${prov.profiles === null ? "unreadable/absent" : prov.profiles}`,
    provVerdict === "GO" ? null : "configure a provider profile in the UI/daemon (stored in the host vault) — or supply a per-run apiKey");

  const wsNames = workspaceNames(home);
  add("workspace-exists", "At least one workspace exists", wsNames.length ? "GO" : "BLOCKED",
    wsNames.length ? `workspaces: ${wsNames.join(", ")}` : `no workspace dirs under ${path.join(home, "workspaces")}`,
    wsNames.length ? null : "create/open a workspace in the UI (daemon lazily creates workspaces/<id> on access)");

  // Run lifecycle evidence
  const execEv = ev(/"claude", "-p"/);
  add("run-exec-argv", "Run starts claude via docker exec (argv shape)", execEv ? "GO" : "BLOCKED",
    execEv ? `${evStr(execEv)} — docker exec -i -u winkit -w /workspace [-e K=V static] [-e NAME…secrets-by-name] <ctr> claude -p --output-format stream-json --verbose --dangerously-skip-permissions --mcp-config <json> --append-system-prompt <prompt> [--max-turns N] [--resume <id>]; secret values travel in spawn env, never argv` : "no claude exec argv found",
    execEv ? null : "daemon startRun exec construction missing — investigate daemon source");
  const sessEv = ev(/journal\.meta\.sessionId = ev\.session_id/);
  const resumeEv = ev(/"--resume"/);
  add("session-journal-resume", "Claude session id journaled for --resume", sessEv && resumeEv ? "GO" : "BLOCKED",
    sessEv && resumeEv ? `${evStr(sessEv)}; ${evStr(resumeEv)}` : `session capture=${!!sessEv} resume flag=${!!resumeEv}`,
    sessEv && resumeEv ? null : "daemon must capture system/init session_id into run journal meta and pass --resume on subsequent runs");
  const stopEv = ev(/function stopRun/);
  const turnEv = ev(/assistantTurns > plan\.limits\.maxTurns/);
  add("run-bounds-kill", "Run bounds + kill behavior", stopEv && turnEv ? "GO" : "UNKNOWN",
    `${evStr(turnEv)}; ${evStr(stopEv)} — stopRun SIGTERMs the exec proc + 'docker exec pkill -u winkit -f claude'; no wall-clock run timeout exists in the startRun path (bounds are plan maxTurns + idle sweepers)`,
    null);
  const gateEv = ev(/vm is not running/);
  const imageRow = rows.find((r) => r.id === "vm-image-exact");
  add("vm-must-be-running", "VM must be started before any run (sequencing)", imageRow?.verdict === "GO" ? "GO" : "BLOCKED",
    gateEv ? `${evStr(gateEv)} — startRun 409s unless the container exists and is running; VM start is BUILDER-77's layer (via /workspaces/:id/vm/start)` : "gate evidence not found",
    imageRow?.verdict === "GO" ? null : "unblock vm-image-exact first, then start the VM (77 drill or UI)");

  let verdict = "READY";
  if (rows.some((r) => r.verdict === "BLOCKED")) verdict = "BLOCKED";
  else if (rows.some((r) => r.verdict === "UNKNOWN")) verdict = "READY-WITH-NOTES";
  return {
    verdict,
    ok: verdict !== "BLOCKED",
    generatedAt: new Date().toISOString(),
    home,
    expectedImage: expected,
    imageComparison: cmp,
    imagesInventory: images.filter((i) => IMAGE_TAG_RE.test(i.ref) || PREBUILT_TAG_RE.test(i.ref)),
    providerMaterial: prov,
    workspaces: wsNames,
    credsFlow: CREDS_FLOW.map((f) => classifyCredVar(f.varName)),
    rows,
  };
}

/* ---------------- CLI ---------------- */

const HELP = `Claude Code readiness audit (BUILDER-89) — READ-ONLY static analysis.

Usage:
  node scripts/claudeready.mjs [audit] [--home H] [--json] [--fail-on-blocked]

Answers, with file:line evidence: is the exact VM image present, what does
the image install (claude-code pinned?), how do credentials reach the in-VM
claude (per-var classification), and how do runs actually start/stop.
Docker calls are read-only ('docker images'/'info', timed). No daemon HTTP,
no credential values read, no VM started, no image built/pulled.
Exit codes: 0 (1 with --fail-on-blocked when verdict is BLOCKED) · 2 usage.`;

export function parseArgs(argv = []) {
  const rest = [...argv];
  if (rest.length && !rest[0].startsWith("-")) {
    if (rest[0] !== "audit") throw new Error(`unknown command: ${rest[0]} (expected: audit)`);
    rest.shift();
  }
  const opts = { home: path.join(os.homedir(), ".winkit"), json: false, failOnBlocked: false, help: false };
  const expand = (p) => (p === "~" ? os.homedir() : p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p);
  for (let i = 0; i < rest.length; i++) {
    const raw = rest[i];
    let flag = raw;
    let inline;
    if (raw.startsWith("--") && raw.includes("=")) { flag = raw.slice(0, raw.indexOf("=")); inline = raw.slice(raw.indexOf("=") + 1); }
    const value = () => { if (inline !== undefined) return inline; if (i + 1 >= rest.length) throw new Error(`missing value for ${flag}`); return rest[++i]; };
    switch (flag) {
      case "-h": case "--help": opts.help = true; break;
      case "--json": opts.json = true; break;
      case "--fail-on-blocked": opts.failOnBlocked = true; break;
      case "--home": opts.home = path.resolve(expand(String(value()))); break;
      default: throw new Error(`unknown flag: ${raw} (try --help)`);
    }
  }
  return opts;
}

async function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(`error: ${e.message}\n\n${HELP}`);
    return 2;
  }
  if (opts.help) { console.log(HELP); return 0; }
  let expectedImage = null;
  let expectedImageError = null;
  try {
    expectedImage = await computeExpectedImage(os.tmpdir());
  } catch (e) {
    expectedImageError = String(e && e.message ? e.message : e);
  }
  const report = await runAudit({ home: opts.home }, { expectedImage, expectedImageError });
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`CLAUDE READINESS AUDIT 89 — verdict: ${report.verdict} (expected image: ${report.expectedImage || "?"})`);
    for (const r of report.rows) {
      console.log(`  ${r.verdict.padEnd(7)} ${r.id.padEnd(26)} ${r.evidence}${r.unblock ? `\n           unblock: ${r.unblock}` : ""}`);
    }
    console.log(`stale tags: ${report.imagesInventory.map((i) => `${i.ref} (${i.createdAt}, ${i.size})`).join("; ") || "(none)"}`);
  }
  return opts.failOnBlocked && report.verdict === "BLOCKED" ? 1 : 0;
}

const isMain = (() => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  main().then((code) => { process.exitCode = code; }).catch((e) => { console.error(String(e && e.message ? e.message : e)); process.exitCode = 1; });
}
