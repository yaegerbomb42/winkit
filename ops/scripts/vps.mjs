#!/usr/bin/env node
// Winkit VPS CLI — the ONE way agents/humans operate the Oracle VPS.
// Zero dependencies (Node >= 20 builtins). Registry: ../services.json.
//
//   node ops/scripts/vps.mjs doctor [--json] [--public] [--require-ssh]
//     Public checks (no SSH): every services.json healthUrl, site + apps,
//     TLS days-left (WARN <21d), public-exposure flags. SSH checks are
//     skipped-with-note when the alias is unreachable (WARN, or FAIL with
//     --require-ssh; --public skips SSH entirely). Exit 1 on any FAIL.
//   node ops/scripts/vps.mjs status | inventory | backup
//   node ops/scripts/vps.mjs logs <service> [lines]
//   node ops/scripts/vps.mjs restart <service>
//   node ops/scripts/vps.mjs deploy <service|all> [--dry-run] [--mode branch|repo] [--from DIR --sha SHA]
//   node ops/scripts/vps.mjs verify [--expect-commit SHA|main] [--expect-vm-attach] [--profile release|rollback]
//     health commit = expected, root VM-UI markers, llms/og 200,
//     mission-workspace, VM/Claude routes. Read-only. Exit 0/1/2 = PASS/FAIL/UNCERTAIN.
//   node ops/scripts/vps.mjs release [--dry-run] [--auto-rollback]  (one-operator lock on VPS)
//   node ops/scripts/vps.mjs rollback [--dry-run]
//   node ops/scripts/vps.mjs audit [--json]   (read-only Winkit-only VPS audit, report-first)
//   node ops/scripts/vps.mjs shell [--agent]
// Runbook: ops/REDEPLOY.md
//
// SSH: uses alias from services.json (default `yaeger-vps`, see ../ssh-config.snippet).
// Overrides: VPS_SSH_TARGET=user@host (CI), VPS_SSH_KEY=/path/to/key,
// VPS_SSH_KNOWN_HOSTS=/path/to/known_hosts (pin host key, StrictHostKeyChecking=yes).

import { spawnSync } from "node:child_process";
import { readFileSync, existsSync, readdirSync, realpathSync, statSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import tls from "node:tls";
import {
  buildReleaseChecklist, formatReleaseChecklist, planRelease, planRollback,
  normalizeCommit, commitsMatch, evaluateDaemonLag, evaluateMissionWorkspace,
  missingRootMarkers,
} from "./lib/release-core.mjs";
import { VERDICT } from "./lib/proof-core.mjs";
import { auditVps, formatAudit } from "./lib/vps-audit-core.mjs";
import { rootDashboardHtml, welcomeHtml, dashboardHtml } from "./lib/root-dashboard.mjs";

const OPS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = resolve(OPS_DIR, "..");
const REG = JSON.parse(readFileSync(join(OPS_DIR, "services.json"), "utf8"));
const SSH_TARGET = process.env.VPS_SSH_TARGET || REG.vps.sshAlias;
const SSH_KEY = process.env.VPS_SSH_KEY || "";
const SSH_KNOWN_HOSTS = process.env.VPS_SSH_KNOWN_HOSTS || "";
const byId = Object.fromEntries(REG.services.map((s) => [s.id, s]));

function fail(msg) { console.error(`error: ${msg}`); process.exit(2); }

export function sshArgs(remote) {
  const a = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10"];
  if (SSH_KNOWN_HOSTS) a.push("-o", `UserKnownHostsFile=${SSH_KNOWN_HOSTS}`, "-o", "StrictHostKeyChecking=yes");
  if (SSH_KEY) a.push("-i", SSH_KEY, "-o", "IdentitiesOnly=yes");
  a.push(SSH_TARGET, remote);
  return a;
}
function run(cmd, args, { capture = true } = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", stdio: capture ? "pipe" : "inherit" });
  return { status: r.status ?? 1, stdout: r.stdout || "", stderr: r.stderr || "" };
}
function ssh(remote, opts) { return run("ssh", sshArgs(remote), opts); }
function rsync(local, remotePath, excludes = []) {
  const a = ["-az"];
  for (const e of excludes) a.push("--exclude", e);
  const remote = remotePath.replace(/^~/, "/home/ubuntu");
  const hostPin = SSH_KNOWN_HOSTS ? ` -o UserKnownHostsFile=${SSH_KNOWN_HOSTS} -o StrictHostKeyChecking=yes` : "";
  a.push("-e", `ssh -o BatchMode=yes -o ConnectTimeout=10${hostPin}${SSH_KEY ? ` -i ${SSH_KEY} -o IdentitiesOnly=yes` : ""}`, local, `${SSH_TARGET}:${remote}`);
  return run("rsync", a);
}
function print(cmdline, r) {
  console.log(`$ ${cmdline}`);
  if (r.stdout.trim()) console.log(r.stdout.trimEnd().split("\n").slice(-40).join("\n"));
  if (r.status !== 0) console.error((r.stderr || "").trim().split("\n").slice(-5).join("\n"));
}
const dry = (argv) => argv.includes("--dry-run");
const argValue = (argv, name) => {
  const eq = argv.find((a) => a.startsWith(name + "="));
  if (eq) return eq.slice(name.length + 1);
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined;
};
const EXIT = { [VERDICT.PASS]: 0, [VERDICT.FAIL]: 1, [VERDICT.UNCERTAIN]: 2, [VERDICT.SKIP]: 2 };
function stripTrailingSlashes(v) {
  let out = String(v);
  while (out.endsWith("/")) out = out.slice(0, -1);
  return out;
}
const daemonBase = () => stripTrailingSlashes((byId.winkit?.healthUrl || "").replace(/\/health$/, ""));
const siteBase = () => stripTrailingSlashes(REG.site?.publicBase || "https://winkit.live");

/** One HTTP probe. Returns null on transport failure (never a fake status). */
async function probe(url, { token, timeoutMs = 12000 } = {}) {
  try {
    const r = await fetch(url, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "follow",
    });
    const text = await r.text().catch(() => "");
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
    // Root index.html is ~240KB and its VM-UI markers sit deep in the body;
      // a 4KB slice made marker checks impossible. Cap well above it.
      return { status: r.status, json, text: text.slice(0, 600000), contentType: r.headers.get("content-type") || "" };
  } catch {
    return null;
  }
}

function tokenFrom(argv) {
  const direct = argValue(argv, "--token");
  if (direct) return direct;
  const file = argValue(argv, "--token-file");
  if (file) {
    if (!existsSync(file)) fail(`token file not found: ${file}`);
    return readFileSync(file, "utf8").trim();
  }
  return process.env.WINKIT_TOKEN ? process.env.WINKIT_TOKEN.trim() : null;
}

/** Resolve the commit that must be live: --expect-commit, else origin/main. */
function resolveExpectedCommit(argv) {
  const explicit = argValue(argv, "--expect-commit");
  if (explicit && explicit !== "main") {
    const sha = normalizeCommit(explicit);
    if (!sha) fail(`--expect-commit is not a commit sha: ${explicit}`);
    return sha;
  }
  const r = run("git", ["-C", REPO_ROOT, "rev-parse", "origin/main"]);
  const sha = normalizeCommit(r.stdout.trim());
  return r.status === 0 ? sha : null;
}

/** Collect live evidence and grade it. Shared by `verify` and `release`. */
async function verifyRelease({ expectedCommit, token, daemonUrl = daemonBase(), siteUrl = siteBase(), expectVmAttach = false, profile = "release" } = {}) {
  const [health, root, llms, og, missionRoot, missionApp, computer, claude] = await Promise.all([
    probe(`${daemonUrl}/health`),
    probe(`${siteUrl}/`),
    probe(`${siteUrl}/llms.txt`),
    probe(`${siteUrl}/og.png`),
    probe(`${siteUrl}/mission-workspace/`),
    probe(`${siteUrl}/apps/winkit/mission-workspace/`),
    probe(`${daemonUrl}/computer/state`, { token }),
    probe(`${daemonUrl}/claude/state`, { token }),
  ]);
  return buildReleaseChecklist({
    expectedCommit: expectedCommit || "unresolved",
    health,
    site: {
      root, llms, og,
      mission: [
        { path: "/mission-workspace/", response: missionRoot },
        { path: "/apps/winkit/mission-workspace/", response: missionApp },
      ],
    },
    routes: { computer, claude },
    expectVmAttach,
    profile,
  });
}


// Static site root (served by traffic-controller at https://winkit.live).
// Explicit list on purpose: never rsync server/, ops/, tests/ or dotfiles that
// are not public Pages assets.
// Keep in sync with new top-level static assets: a missing entry is a 404 on
// winkit.live (that is how legal/ and status.html were first missed).
const SITE_PATHS = [
  "index.html", "404.html", "status.html", "changelog.html", ".nojekyll", ".well-known",
  "apps", "assets", "legal", "mission-workspace", "seo", "sitemaps", "tools",
  "privacy", "terms", "security", "docs", "why", "admin",
  "faq", "about", "pricing", "contact", "byok", "local-agent", "stream", "start",
  "apple-touch-icon.png", "favicon.ico", "favicon.svg", "humans.txt",
  "icon-192.png", "icon-512.png", "icon.svg", "manifest.webmanifest",
  "llms.txt", "og.png", "robots.txt", "sitemap.xml", "sw.js",
  "trajectory-run-view.js", "trajectory-run-view.css",
];
// Public growth surfaces the doctor must strict-200 probe: root+apps alone
// stayed green while live llms.txt 404'd and sitemap.xml was stale.
const SITE_PUBLIC_PATHS = [
  "llms.txt", "robots.txt", "sitemap.xml", "status.html", "changelog.html",
  "legal/privacy.html", "legal/terms.html", "legal/aup.html",
  "privacy/index.html", "terms/index.html", "security/index.html", "docs/index.html", "why/index.html",
  "faq/index.html", "about/index.html", "pricing/index.html", "contact/index.html", "byok/index.html", "local-agent/index.html",
  "trajectory-run-view.js", "trajectory-run-view.css",
  "assets/og-card.png", "og.png", "manifest.webmanifest", ".well-known/security.txt", "admin/index.html", "assets/admin.js",
  "welcome/index.html", "apps/winkit/index.html", "start/index.html",
];
const SITE_STAGE = "~/winkit-site";
const SITE_WEB_ROOT = "~/puck-battle-arena/npm-data/site";

// Doctor result states: pass | warn | fail | skip. Exit nonzero only on fail.
const check = (id, state, detail, extra = {}) => ({ id, state, ok: state === "pass" ? true : state === "fail" ? false : null, detail, ...extra });

async function fetchCheck(id, url, { strict200 = false, timeoutMs = 10000 } = {}) {
  const t0 = Date.now();
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "follow", headers: { "user-agent": "winkit-doctor" } });
    await r.arrayBuffer().catch(() => {});
    const ms = Date.now() - t0;
    const base = `${r.status} ${ms}ms ${url}`;
    if (r.status === 200) return check(id, ms > 4000 ? "warn" : "pass", ms > 4000 ? `${base} (slow)` : base, { status: r.status, ms, url });
    if (strict200) return check(id, "fail", `${base} (expected 200)`, { status: r.status, ms, url });
    if (r.status < 500) return check(id, "warn", `${base} (reachable, unexpected status)`, { status: r.status, ms, url });
    return check(id, "fail", base, { status: r.status, ms, url });
  } catch (e) {
    return check(id, "fail", `${String(e.cause?.code || e.message)} ${Date.now() - t0}ms ${url}`, { ms: Date.now() - t0, url });
  }
}

async function healthCheck(svc, timeoutMs = 10000) {
  if (!svc.healthUrl) {
    const byDesign = /not running/i.test(`${svc.name} ${svc.notes || ""}`);
    return check(svc.id, "skip", byDesign ? "not running by design (no health URL)" : "no health URL (manual)");
  }
  return fetchCheck(svc.id, svc.healthUrl, { timeoutMs });
}

// Right after a restart the container can still be starting (502 / connection
// refused). Deploy waits it out instead of reporting a false FAIL.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function deployHealthCheck(svc, attempts = 6, delayMs = 5000) {
  let c;
  for (let i = 1; i <= attempts; i++) {
    c = await healthCheck(svc);
    if (c.ok !== false) return c;
    if (i < attempts) {
      console.log(`health not ready yet (${c.status ?? c.error ?? "fail"}), retry ${i}/${attempts - 1} in ${delayMs / 1000}s...`);
      await sleep(delayMs);
    }
  }
  return c;
}

// Ports that are public on purpose (proxy/TLS + NPM admin). Any other
// 0.0.0.0 bind in the registry is flagged WARN — it bypasses the proxy.
const PUBLIC_OK_PORTS = new Set([80, 81, 443]);
function exposureChecks() {
  const out = [];
  for (const svc of REG.services) {
    const m = /^0\.0\.0\.0:([0-9,]+)/.exec(svc.bind || "");
    if (!m) continue;
    const bad = m[1].split(",").map(Number).filter((p) => !PUBLIC_OK_PORTS.has(p));
    if (bad.length) out.push(check(`exposure:${svc.id}`, "warn", `bind ${svc.bind} — public port(s) ${bad.join(",")} bypass proxy/TLS (see RELIABILITY-PROPOSAL.md)`));
  }
  return out;
}

function siteChecks() {
  const base = (REG.site?.publicBase || "https://winkit.live").replace(/\/$/, "");
  let apps = [];
  try { apps = readdirSync(join(REPO_ROOT, "apps"), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); } catch { /* doctor run outside repo tree */ }
  const targets = [{ id: "site:root", url: `${base}/` },
    ...apps.map((slug) => ({ id: `site:${slug}`, url: `${base}/apps/${slug}/` })),
    ...SITE_PUBLIC_PATHS.map((p) => ({ id: `site:${p}`, url: `${base}/${p}` }))];
  return Promise.all(targets.map((t) => fetchCheck(t.id, t.url, { strict200: true })));
}

function tlsDays(hostname) {
  return new Promise((res) => {
    const sock = tls.connect({ host: hostname, port: 443, servername: hostname, timeout: 8000 }, () => {
      const cert = sock.getPeerCertificate();
      sock.end();
      if (!cert?.valid_to) return res(null);
      res(Math.floor((new Date(cert.valid_to).getTime() - Date.now()) / 86400000));
    });
    sock.on("error", () => res(null));
    sock.on("timeout", () => { sock.destroy(); res(null); });
  });
}

async function cmdDoctor(argv) {
  const json = argv.includes("--json");
  const publicOnly = argv.includes("--public");
  const requireSsh = argv.includes("--require-ssh");
  const pubHost = new URL(REG.vps.publicBase).hostname;
  const siteHost = new URL(REG.site?.publicBase || "https://winkit.live").hostname;

  const [svcChecks, site, vpsCertDays, siteCertDays] = await Promise.all([
    Promise.all(REG.services.map((svc) => healthCheck(svc))),
    siteChecks(),
    tlsDays(pubHost),
    tlsDays(siteHost),
  ]);
  const httpsOk = (host) => [...svcChecks, ...site].some((c) => c.state !== "fail" && String(c.url || "").includes(host));
  const tlsCheck = (id, host, days) => days === null
    ? (httpsOk(host)
      ? check(id, "warn", `${host} direct TLS probe blocked but HTTPS fetch ok; cert expiry unknown from here`)
      : check(id, "fail", `${host} TLS unreachable`))
    : check(id, days < 0 ? "fail" : days < 21 ? "warn" : "pass", `${host} cert ${days}d left${days < 21 ? " (renew soon)" : ""}`, { daysLeft: days });
  const checks = [...svcChecks, ...exposureChecks(), ...site, tlsCheck("tls:vps", pubHost, vpsCertDays), tlsCheck("tls:site", siteHost, siteCertDays)];

  // Content checks a status-only doctor missed: daemon deploy lag (health
  // 200 at an old commit), vmAttach flag, old-UI root, mission-workspace.
  const [health, rootBody, missionRoot, missionApp] = await Promise.all([
    probe(`${daemonBase()}/health`),
    probe(`${siteBase()}/`),
    probe(`${siteBase()}/mission-workspace/`),
    probe(`${siteBase()}/apps/winkit/mission-workspace/`),
  ]);
  const refSha = (ref) => normalizeCommit(run("git", ["-C", REPO_ROOT, "rev-parse", ref]).stdout.trim());
  const lag = evaluateDaemonLag(health, { mainCommit: refSha("origin/main"), sourceCommit: refSha("origin/winkit-source") });
  checks.push(check(lag.id, lag.verdict === "PASS" ? "pass" : lag.verdict === "FAIL" ? "fail" : "warn", lag.detail));
  const vmAttach = health?.json?.vmAttach;
  const computer = health?.json?.computer;
  checks.push(check("winkit:vmAttach", vmAttach === true ? "pass" : "warn",
    vmAttach === true ? "vmAttach true"
      : computer?.enabled
        ? `vmAttach false (honest: no VM) — computer ${computer.mode}, adminOnly=${computer.adminOnly}, persistent=${computer.persistent}, isolation=${computer.isolation}`
        : `vmAttach ${vmAttach === false ? "false" : "not reported"} — computer flag off; live VM screen not proven`));
  if (!rootBody) checks.push(check("site:root-ui", "warn", "root body unreachable; UI markers unknown"));
  else if (rootBody.status !== 200) checks.push(check("site:root-ui", "fail", `root HTTP ${rootBody.status}`));
  else {
    const missing = missingRootMarkers(rootBody.text);
    checks.push(missing.length
      ? check("site:root-ui", "fail", `OLD UI at root, dashboard not promoted (missing: ${missing.join(", ")}); redeploy site from main`)
      : check("site:root-ui", "pass", "root serves apps/winkit dashboard"));
  }
  const mission = evaluateMissionWorkspace([
    { path: "/mission-workspace/", response: missionRoot },
    { path: "/apps/winkit/mission-workspace/", response: missionApp },
  ]);
  checks.push(check(mission.id, mission.verdict === "PASS" ? "pass" : mission.verdict === "FAIL" ? "fail" : "warn", mission.detail));

  let containers = [];
  if (publicOnly) {
    checks.push(check("ssh+docker", "skip", "skipped (--public); container/disk checks need SSH"));
    checks.push(check("disk", "skip", "skipped (--public)"));
  } else {
    const ps = ssh(`docker ps --format "{{.Names}}|{{.Status}}"`);
    if (ps.status === 0) {
      containers = ps.stdout.trim().split("\n").filter(Boolean);
      checks.push(check("ssh+docker", "pass", `${containers.length} containers up`));
      const df = ssh(`df -h / | tail -1`);
      const pct = Number(/(\d+)%/.exec(df.stdout)?.[1]);
      checks.push(df.status === 0 && Number.isFinite(pct)
        ? check("disk", pct >= 90 ? "fail" : pct >= 80 ? "warn" : "pass", df.stdout.trim())
        : check("disk", "warn", "df probe failed over SSH"));
    } else {
      const note = `SSH alias ${SSH_TARGET} unreachable — container/disk checks skipped (install ops/ssh-config.snippet + key, or pass --public)`;
      checks.push(check("ssh+docker", requireSsh ? "fail" : "warn", note));
      checks.push(check("disk", "skip", "skipped (no SSH)"));
    }
  }

  const summary = { pass: 0, warn: 0, fail: 0, skip: 0 };
  for (const c of checks) summary[c.state]++;
  if (json) {
    console.log(JSON.stringify({ checks, containers, summary }, null, 2));
  } else {
    const label = { pass: "PASS", warn: "WARN", fail: "FAIL", skip: "SKIP" };
    for (const c of checks) console.log(`${label[c.state]} ${c.id.padEnd(22)} ${c.detail}`);
    if (containers.length) { console.log("\ncontainers:"); for (const l of containers) console.log("  " + l.split("|").join("  ")); }
    console.log(`\ndoctor: ${summary.pass} pass, ${summary.warn} warn, ${summary.fail} fail, ${summary.skip} skip`);
  }
  if (summary.fail) process.exit(1);
}
async function cmdHealth() {
  const label = { pass: "PASS", warn: "WARN", fail: "FAIL", skip: "SKIP" };
  for (const c of await Promise.all(REG.services.map((svc) => healthCheck(svc)))) console.log(`${label[c.state]} ${c.id.padEnd(22)} ${c.detail}`);
}
function cmdStatus() { print("ssh docker compose ls + ps", ssh("docker compose ls; echo ---; docker ps --format '{{.Names}}\\t{{.Status}}\\t{{.Ports}}'")); }
function cmdInventory() {
  print("ssh inventory probe", ssh([
    "lsb_release -d 2>/dev/null | cut -f2; uname -m; nproc; free -h | sed -n 2p; df -h / | tail -1; uptime",
    "docker compose ls; docker ps -a --format '{{.Names}}|{{.Status}}|{{.Ports}}'",
    "ss -tlnp 2>/dev/null | awk 'NR>1{print $4}' | sort -u",
    "crontab -l 2>/dev/null | grep -v '^#' | grep -v '^$'",
  ].join("; echo ===; ")));
}
function cmdAudit(argv) {
  // Read-only probe; grading is pure (lib/vps-audit-core.mjs). Report-first:
  // cleanup is a deliberate operator decision, never an audit side effect.
  const probe = [
    "docker ps -a --format '{{.Names}}'",
    "ss -tln 2>/dev/null | awk 'NR>1{print $4}' | sort -u",
    "crontab -l 2>/dev/null | grep -v '^#' | grep -v '^$'",
    "ls ~/puck-battle-arena/npm-data/nginx/proxy_host/ 2>/dev/null",
    "df -P / | awk 'NR==2{print $5}'",
    "docker images --format '{{.Repository}}' | sort -u",
    "docker volume ls --format '{{.Name}}'",
  ].join("; echo ===; ");
  const r = ssh(probe);
  if (r.status !== 0) fail(`audit probe failed (ssh): ${(r.stderr || "").trim().split("\n").slice(-3).join(" ")}`);
  const [containers, listeners, cron, proxyConfs, diskPct, images, volumes] =
    r.stdout.split(/^===\s*$/m).map((x) => x.trim());
  const result = auditVps({ containers, listeners, cron, proxyConfs, diskPct, images, volumes });
  console.log(argv.includes("--json") ? JSON.stringify(result, null, 2) : formatAudit(result));
  process.exitCode = EXIT[result.verdict] ?? 2;
}
function cmdLogs(id, lines = "100") {
  const svc = byId[id] || fail(`unknown service ${id} (try: ${Object.keys(byId).join(", ")})`);
  print(`docker logs ${svc.container}`, ssh(`docker logs --tail ${Number(lines) || 100} ${svc.container} 2>&1`));
}
function cmdRestart(id) {
  const svc = byId[id] || fail(`unknown service ${id}`);
  const r = ssh(`docker restart ${svc.container}`); print(`restart ${id}`, r);
  if (r.status !== 0) process.exit(1);
}
function cmdBackup() { print("ls backups", ssh("ls -la ~/backups/weekly 2>/dev/null | tail -15; echo ---; du -sh ~/backups/* 2>/dev/null")); }
function cmdShell(agent) {
  const target = agent ? (process.env.VPS_SSH_TARGET ? SSH_TARGET.replace(/@/, "@").replace(/^[^@]+/, REG.vps.agentUser) : REG.vps.agentAlias) : SSH_TARGET;
  const a = ["-tt"]; if (SSH_KEY) a.push("-i", SSH_KEY, "-o", "IdentitiesOnly=yes"); a.push(target);
  process.exit(spawnSync("ssh", a, { stdio: "inherit" }).status ?? 1);
}

function deployOne(id, opts) {
  const svc = byId[id]; if (!svc) fail(`unknown service ${id}`);
  const dryRun = opts.dry;
  let failed = false;
  const step = (label, fn) => {
    console.log(`\n== deploy ${id}: ${label} ==`);
    if (failed) { console.log(`(skipped after earlier failure) ${label}`); return { status: 1, stdout: "", stderr: "skipped" }; }
    if (dryRun) { console.log(`(dry-run) ${label}`); return { status: 0, stdout: "" }; }
    const r = fn();
    print(label, r);
    if (r.status !== 0) {
      console.error(`deploy ${id} FAILED at: ${label}`);
      if (opts.soft) { failed = true; return r; }
      process.exit(1);
    }
    return r;
  };
  if (svc.deploy === "manual") fail(`${id} is manual (proxy config) — see ops/README.md, refusing to automate`);
  if (id === "site") {
    step("rsync static site to staging", () => {
      const prep = ssh(`rm -rf ${SITE_STAGE} && mkdir -p ${SITE_STAGE}`);
      if (prep.status !== 0) return prep;
      // A missing path publishes as a 404 while the deploy stays green (this is
      // how llms.txt hid: sparse checkout excluded it). Fail instead, with the
      // sparse-checkout hint.
      const missing = SITE_PATHS.filter((p) => !existsSync(join(REPO_ROOT, p)));
      if (missing.length) return { status: 1, stdout: "", stderr: `missing static paths: ${missing.join(", ")} (if sparse checkout: git sparse-checkout add ${missing.join(" ")})\n` };
      for (const p of SITE_PATHS) {
        const local = join(REPO_ROOT, p);
        const isDir = statSync(local).isDirectory();
        const r = rsync(local + (isDir ? "/" : ""), `${SITE_STAGE}/${p}${isDir ? "/" : ""}`);
        if (r.status !== 0) return r;
      }
      // Lane D root promotion: / serves the apps/winkit dashboard export,
      // previous root preserved at /welcome/. Transform is pure + fail-closed
      // (lib/root-dashboard.mjs); source index.html files are untouched.
      let rootHtml, welcomeDoc, dashHtml;
      try {
        const dashExport = readFileSync(join(REPO_ROOT, "apps/winkit/index.html"), "utf8");
        rootHtml = rootDashboardHtml(dashExport);
        dashHtml = dashboardHtml(dashExport);
        welcomeDoc = welcomeHtml(readFileSync(join(REPO_ROOT, "index.html"), "utf8"));
      } catch (e) {
        return { status: 1, stdout: "", stderr: `root promotion transform failed: ${e.message}\n` };
      }
      const tmp = mkdtempSync(join(tmpdir(), "winkit-root-"));
      try {
        writeFileSync(join(tmp, "index.html"), rootHtml);
        writeFileSync(join(tmp, "welcome.html"), welcomeDoc);
        writeFileSync(join(tmp, "dash.html"), dashHtml);
        const mk = ssh(`mkdir -p ${SITE_STAGE}/welcome`);
        if (mk.status !== 0) return mk;
        const r1 = rsync(join(tmp, "index.html"), `${SITE_STAGE}/index.html`);
        if (r1.status !== 0) return r1;
        const r2 = rsync(join(tmp, "welcome.html"), `${SITE_STAGE}/welcome/index.html`);
        if (r2.status !== 0) return r2;
        const r3 = rsync(join(tmp, "dash.html"), `${SITE_STAGE}/apps/winkit/index.html`);
        if (r3.status !== 0) return r3;
      } finally { rmSync(tmp, { recursive: true, force: true }); }
      return { status: 0, stdout: `staged ${SITE_PATHS.length} static paths + dashboard at / + welcome at /welcome/` };
    });
    step("publish to NPM /data/site", () => ssh(`sudo rsync -a --delete ${SITE_STAGE}/ ${SITE_WEB_ROOT}/ && sudo chmod -R a+rX ${SITE_WEB_ROOT}`));
    step("nginx config test", () => ssh("docker exec traffic-controller nginx -t"));
  } else if (id === "winkit") {
    const sourceDir = opts.from ? resolve(String(opts.from)) : join(REPO_ROOT, "server/winkit");
    if ((opts.mode || "branch") === "repo") {
      step("rsync server/winkit (excludes .git/.next)", () => rsync(sourceDir + "/", "~/winkit-runner-src/", [".git", "node_modules", ".next", "out"]));
      // The container has no .git, so /health commit comes from WINKIT_BUILD_SHA
      // in the VPS .env. Branch flow gets it from the checkout; repo mode must
      // pin it to the deployed HEAD or health keeps reporting an old commit.
      step("pin WINKIT_BUILD_SHA to deployed HEAD", () => {
        const head = opts.sha
          ? { status: 0, stdout: String(opts.sha) }
          : run("git", ["-C", REPO_ROOT, "rev-parse", "HEAD"]);
        const sha = head.stdout.trim();
        if (head.status !== 0 || !/^[0-9a-f]{7,64}$/.test(sha)) return { status: 0, stdout: "skipped (not a git checkout) — health commit may be stale" };
        const f = "~/winkit-runner-src/deploy/runner/.env";
        return ssh(`f=${f}; touch $f; if grep -q '^WINKIT_BUILD_SHA=' $f; then sed -i 's/^WINKIT_BUILD_SHA=.*/WINKIT_BUILD_SHA=${sha}/' $f; else echo 'WINKIT_BUILD_SHA=${sha}' >> $f; fi; grep '^WINKIT_BUILD_SHA=' $f`);
      });
      // Personal admin seed env: values come from the deploy environment
      // (GitHub production secrets), are base64-carried over SSH, written to
      // the VPS-only runner .env (mode 600), and never printed. Absent
      // values leave the existing VPS .env untouched.
      step("pin admin seed env (if provided)", () => {
        const names = ["WINKIT_ADMIN_EMAIL", "WINKIT_ADMIN_PASSWORD_HASH", "WINKIT_ADMIN_SETUP_TOKEN"];
        const present = names.filter((n) => process.env[n]);
        if (!present.length) return { status: 0, stdout: "skipped (no admin seed env in deploy environment)" };
        const f = "~/winkit-runner-src/deploy/runner/.env";
        const cmds = ["f=" + f, "touch $f", "chmod 600 $f"];
        for (const n of present) {
          const b64 = Buffer.from(String(process.env[n]), "utf8").toString("base64");
          cmds.push(`v=$(printf %s ${b64} | base64 -d); if grep -q '^${n}=' $f; then grep -v '^${n}=' $f > $f.tmp && mv $f.tmp $f; fi; printf '%s=%s\n' '${n}' "$v" >> $f`);
        }
        cmds.push("chmod 600 $f", "echo admin-seed-env-pinned:" + present.join(","));
        return ssh(cmds.join("; "));
      });
      // Persistent admin computer (James 2026-12-23): only when the deploy
      // environment explicitly commissions it. This deliberately grants the
      // runner the host Docker socket via the compose override (socket ~=
      // host root; admin-only mode + egress allowlist are the guardrails).
      // Image: GHCR pull+retag, native aarch64 build fallback. Workspace
      // root is host-identical and owned by uid 10001 (daemon+session user).
      const persistentAdmin = String(process.env.WINKIT_COMPUTER_PERSISTENT_ADMIN || "").trim().toLowerCase() === "on";
      if (persistentAdmin) {
        // CI publishes the image in parallel with this deploy, so "latest" can
        // still be the previous one: build here unless it matches our source.
        const srcTree = spawnSync("git", ["rev-parse", "HEAD:server/winkit/deploy/computer"], { cwd: REPO_ROOT, encoding: "utf8" }).stdout.trim();
        if (!/^[0-9a-f]{40}$/.test(srcTree)) return check(id, "fail", "cannot identify the computer image source tree");
        const matches = `[ "$(docker image inspect -f '{{index .Config.Labels "winkit.src"}}' winkit/computer:latest 2>/dev/null)" = "${srcTree}" ]`;
        step("computer image (GHCR pull, native build unless it matches source)", () => ssh(
          `${matches} || { docker pull ghcr.io/yaegerbomb42/winkit-computer:latest && docker tag ghcr.io/yaegerbomb42/winkit-computer:latest winkit/computer:latest; ${matches}; } `
          + `|| (cd ~/winkit-runner-src/deploy/computer && SRC_TREE=${srcTree} ./build.sh standard)`));
        step("pin persistent-admin computer env + workspace root", () => ssh([
          "mkdir -p ~/winkit-computer",
          "sudo chown 10001:10001 ~/winkit-computer",
          "f=~/winkit-runner-src/deploy/runner/.env; touch $f; chmod 600 $f",
          "for kv in WINKIT_COMPUTER_PERSISTENT_ADMIN=on WINKIT_COMPUTER_SLOTS=1 "
            + "WINKIT_COMPUTER_EGRESS=allowlist WINKIT_COMPUTER_DISK_GIB=20 "
            + "WINKIT_COMPUTER_HOST_ROOT=/home/ubuntu/winkit-computer "
            + "WINKIT_DOCKER_GID=$(stat -c %g /var/run/docker.sock); do "
            + 'k=${kv%%=*}; grep -v "^$k=" $f > $f.tmp || true; mv $f.tmp $f; echo "$kv" >> $f; done',
          "chmod 600 $f; echo persistent-admin-computer-env-pinned",
        ].join("; ")));
        step("compose up --build winkit-runner + computer override", () => ssh(
          "cd ~/winkit-runner-src/deploy/runner && docker compose -f docker-compose.yml -f docker-compose.computer.yml up -d --build"));
      } else {
        step("compose up --build winkit-runner", () => ssh("cd ~/winkit-runner-src/deploy/runner && docker compose up -d --build"));
      }
    } else {
      step("VPS branch flow: fetch+checkout winkit-source, compose build", () => ssh("cd ~/winkit-runner-src && git fetch origin winkit-source && git checkout -B winkit-source origin/winkit-source && cd deploy/runner && docker compose up -d --build"));
    }
  }
  if (failed) return check(id, "fail", `deploy ${id} failed before health check`);
  console.log(`\ndeploy ${id}: restarting done, health check...`);
  return deployHealthCheck(svc);
}

/* ───────────────── release proof (verify / release / rollback) ───────────────── */

async function cmdVerify(argv) {
  const expected = resolveExpectedCommit(argv);
  const profile = argValue(argv, "--profile") || "release";
  if (profile !== "release" && profile !== "rollback") fail("--profile must be release or rollback");
  const result = await verifyRelease({
    expectedCommit: expected,
    token: tokenFrom(argv),
    daemonUrl: stripTrailingSlashes(argValue(argv, "--url") || daemonBase()),
    siteUrl: stripTrailingSlashes(argValue(argv, "--site") || siteBase()),
    expectVmAttach: argv.includes("--expect-vm-attach"),
    profile,
  });
  if (argv.includes("--json")) console.log(JSON.stringify(result, null, 2));
  else console.log(formatReleaseChecklist(result));
  process.exitCode = EXIT[result.verdict] ?? EXIT[VERDICT.UNCERTAIN];
}

// One command for site + daemon with a recorded baseline, live verification and
// an explicit rollback path. It refuses to lie: the deployed commit must match
// the checkout (or --allow-mismatch pins the real HEAD), and a failed verify is
// never reported as a release.
function releaseMode(argv) {
  const mode = argValue(argv, "--mode") || "repo";
  if (mode !== "repo" && mode !== "branch") fail("release --mode must be repo or branch");
  return mode;
}

function resolveDeploySha(argv, dryRun) {
  if (!dryRun) {
    const fetched = run("git", ["-C", REPO_ROOT, "fetch", "origin", "main"]);
    if (fetched.status !== 0) fail(`git fetch origin main failed: ${(fetched.stderr || "").trim().slice(-300)}`);
  }
  const expected = resolveExpectedCommit(argv);
  if (!expected) fail("cannot resolve expected commit (git origin/main); pass --expect-commit <sha>");
  const head = normalizeCommit(run("git", ["-C", REPO_ROOT, "rev-parse", "HEAD"]).stdout.trim());
  if (!commitsMatch(expected, head) && !argv.includes("--allow-mismatch")) {
    fail(`local HEAD ${head ? head.slice(0, 12) : "?"} != expected ${expected.slice(0, 12)}; checkout main first (or --allow-mismatch to pin the deployed tree to its real HEAD)`);
  }
  return argv.includes("--allow-mismatch") && head ? head : expected;
}

function printReleasePlan(plan, mode, deploySha) {
  console.log(`release plan (NOT run): site + winkit, mode ${mode}, expected ${deploySha}`);
  for (const s of plan) console.log(`  ${s.id.padEnd(15)} ${s.command}\n  ${"".padEnd(15)}   # ${s.why}`);
  console.log("\ndry-run: nothing was deployed or verified.");
}

async function snapshotAndRecord(deploySha, mode) {
  const before = await probe(`${daemonBase()}/health`);
  const previousCommit = normalizeCommit(before?.json?.commit);
  const record = { at: new Date().toISOString(), expectedCommit: deploySha, previousCommit, mode, sitePrev: "~/winkit-site-prev" };
  let r = ssh(`sudo rm -rf ~/winkit-site-prev && sudo cp -a ${SITE_WEB_ROOT} ~/winkit-site-prev`);
  print("snapshot previous site", r);
  if (r.status !== 0) fail("cannot snapshot the current site; refusing to release without rollback material");
  r = ssh(`mkdir -p ~/winkit-release && cat > ~/winkit-release/last.json <<'JSON'\n${JSON.stringify(record, null, 2)}\nJSON`);
  print("record release baseline", r);
  if (r.status !== 0) fail("cannot write the release record on the VPS");
  return record;
}

function recordReleaseOutcome(record, result, deploySha) {
  const outcome = { ...record, verdict: result.verdict, checks: result.checks, at: new Date().toISOString() };
  const localRecord = join(tmpdir(), "winkit-release-last.json");
  try { writeFileSync(localRecord, JSON.stringify(outcome, null, 2) + "\n"); } catch { /* local record is a convenience */ }
  const lastRun = { verdict: result.verdict, expectedCommit: deploySha, previousCommit: record.previousCommit, at: outcome.at };
  ssh(`cat > ~/winkit-release/last-run.json <<'JSON'\n${JSON.stringify(lastRun, null, 2)}\nJSON`);
  return localRecord;
}

async function finishRelease(argv, record, result, deploySha, autoRollback) {
  const localRecord = recordReleaseOutcome(record, result, deploySha);
  if (result.verdict === VERDICT.PASS) {
    console.log(`release proven: site + daemon live at ${deploySha.slice(0, 12)}`);
    process.exitCode = EXIT[VERDICT.PASS];
    return;
  }
  console.error(`release NOT proven: ${result.verdict}`);
  if (autoRollback) {
    console.error("auto-rollback requested; restoring the previous state...");
    await cmdRollback(["--record", localRecord]);
  } else {
    console.error("rollback with: node ops/scripts/vps.mjs rollback");
  }
  process.exitCode = EXIT[result.verdict] ?? EXIT[VERDICT.FAIL];
}

async function cmdRelease(argv) {
  const dryRun = dry(argv);
  const mode = releaseMode(argv);
  const autoRollback = argv.includes("--auto-rollback");
  const deploySha = resolveDeploySha(argv, dryRun);
  const plan = planRelease({ mode, expectedCommit: deploySha, autoRollback, healthUrl: `${daemonBase()}/health` });
  if (dryRun) {
    printReleasePlan(plan, mode, deploySha);
    process.exitCode = EXIT[VERDICT.UNCERTAIN];
    return;
  }
  // One operator: atomic lock dir on the VPS. A second release (or a stale
  // lock from a crashed one) stops here instead of racing the snapshot.
  const lock = ssh("mkdir -p ~/winkit-release && mkdir ~/winkit-release/deploy.lock.d 2>/dev/null && date -u +%FT%TZ > ~/winkit-release/deploy.lock.d/at && echo locked");
  if (lock.status !== 0) {
    fail("another deploy holds ~/winkit-release/deploy.lock.d on the VPS (or a crashed deploy left it). Coordinate with that operator; only remove it after confirming no deploy is running: ssh yaeger-vps 'cat ~/winkit-release/deploy.lock.d/at; rm -rf ~/winkit-release/deploy.lock.d'");
  }
  try {
    const record = await snapshotAndRecord(deploySha, mode);
    const siteCheck = await deployOne("site", { dry: false, soft: true });
    const daemonCheck = await deployOne("winkit", { dry: false, soft: true, mode, sha: deploySha });
    if (siteCheck.ok === false || daemonCheck.ok === false) {
      console.error("a deploy step failed; verifying live state before deciding on rollback");
    }
    const result = await verifyRelease({ expectedCommit: deploySha, token: tokenFrom(argv), expectVmAttach: argv.includes("--expect-vm-attach") });
    console.log("\n" + formatReleaseChecklist(result));
    await finishRelease(argv, record, result, deploySha, autoRollback);
  } finally {
    ssh("rm -rf ~/winkit-release/deploy.lock.d");
  }
}

function loadReleaseRecord(argv) {
  const file = argValue(argv, "--record");
  if (file) {
    try { return JSON.parse(readFileSync(file, "utf8")); }
    catch (e) { fail(`cannot read release record ${file}: ${e.message}`); }
  }
  const r = ssh("cat ~/winkit-release/last.json 2>/dev/null");
  if (r.status !== 0 || !r.stdout.trim()) fail("no release record on the VPS (~/winkit-release/last.json); pass --record FILE");
  try { return JSON.parse(r.stdout); } catch (e) { fail(`VPS release record is not JSON: ${e.message}`); }
}

async function restoreDaemonFromArchive(prev) {
  const tmp = mkdtempSync(join(tmpdir(), "winkit-prev-"));
  try {
    const tar = join(tmp, "src.tar");
    const arch = run("git", ["-C", REPO_ROOT, "archive", "--format=tar", "-o", tar, prev, "server/winkit"]);
    if (arch.status !== 0) fail(`cannot archive ${prev} locally (fetch the commit first)`);
    const untar = run("tar", ["-xf", tar, "-C", tmp]);
    if (untar.status !== 0) fail("cannot unpack previous source");
    const c = await deployOne("winkit", { dry: false, soft: true, mode: "repo", from: join(tmp, "server/winkit"), sha: prev });
    if (c.ok === false) fail("daemon rollback deploy failed");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function restoreDaemon(record, prev) {
  if (!prev) {
    console.error("no previous commit recorded; daemon not rolled back (site was restored)");
    return;
  }
  if (record.mode !== "branch") {
    await restoreDaemonFromArchive(prev);
    return;
  }
  const r = ssh(`cd ~/winkit-runner-src && git checkout ${prev} && cd deploy/runner && docker compose up -d --build`);
  print(`restore daemon at ${prev.slice(0, 12)} (branch)`, r);
  if (r.status !== 0) fail("daemon rollback failed");
}

async function cmdRollback(argv) {
  const record = loadReleaseRecord(argv);
  const plan = planRollback(record);
  if (!plan.ok) fail(`release record is unusable: ${plan.errors.join("; ")}`);
  if (dry(argv)) {
    for (const s of plan.steps) console.log(`${s.id}: ${s.command}\n  # ${s.why}`);
    console.log("\ndry-run: nothing was restored.");
    process.exitCode = EXIT[VERDICT.UNCERTAIN];
    return;
  }
  const r = ssh(`sudo rsync -a --delete ~/winkit-site-prev/ ${SITE_WEB_ROOT}/ && sudo chmod -R a+rX ${SITE_WEB_ROOT}`);
  print("restore previous site", r);
  if (r.status !== 0) fail("site restore failed");
  const prev = normalizeCommit(record.previousCommit);
  await restoreDaemon(record, prev);
  const result = await verifyRelease({ expectedCommit: prev, token: tokenFrom(argv), profile: "rollback" });
  console.log(formatReleaseChecklist(result));
  process.exitCode = result.verdict === VERDICT.PASS ? 0 : (EXIT[result.verdict] ?? EXIT[VERDICT.FAIL]);
}

/* ───────────────────────── CLI ───────────────────────── */

async function main(argv) {
  const [cmd, arg, arg2] = argv;
  const opts = { dry: dry(argv), mode: argValue(argv, "--mode"), from: argValue(argv, "--from"), sha: argValue(argv, "--sha") };
  if (opts.sha && !normalizeCommit(opts.sha)) fail("--sha is not a commit sha");
  if (opts.from && !existsSync(opts.from)) fail(`--from path does not exist: ${opts.from}`);
  switch (cmd) {
    case "doctor": return cmdDoctor(argv);
    case "health": return cmdHealth();
    case "status": return cmdStatus();
    case "inventory": return cmdInventory();
    case "audit": return cmdAudit(argv);
    case "backup": return cmdBackup();
    case "shell": return cmdShell(argv.includes("--agent"));
    case "logs": if (!arg) fail("logs needs a service id"); return cmdLogs(arg, arg2);
    case "restart": if (!arg) fail("restart needs a service id"); return cmdRestart(arg);
    case "verify": return cmdVerify(argv);
    case "release": return cmdRelease(argv);
    case "rollback": return cmdRollback(argv);
    case "deploy": {
      if (!arg) fail("deploy needs a service id or 'all'");
      const ids = arg === "all" ? REG.services.filter((s) => s.deploy !== "manual").map((s) => s.id) : [arg];
      for (const id of ids) { const c = await deployOne(id, opts); console.log(`${id}: health ${c.ok ? "OK" : "FAIL"} ${c.status ?? c.error ?? ""}`); if (!opts.dry && c.ok === false) process.exit(1); }
      return;
    }
    default:
      console.log("usage: vps.mjs doctor|health|status|inventory|audit|backup|logs <svc> [n]|restart <svc>|deploy <svc|all> [--dry-run] [--mode branch|repo] [--from DIR --sha SHA]|release [--dry-run] [--mode repo|branch] [--expect-commit SHA] [--auto-rollback]|verify [--expect-commit SHA] [--expect-vm-attach] [--profile release|rollback] [--token T|--token-file F]|rollback [--record FILE] [--dry-run]|shell [--agent]");
      process.exit(cmd ? 2 : 0);
  }
}
// Symlink-safe: node resolves the module through /var -> /private/var (macOS)
// while argv[1] keeps the symlinked path.
const isMain = (() => {
  try {
    if (!process.argv[1]) return false;
    try {
      return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
    } catch {
      return resolve(process.argv[1]) === fileURLToPath(import.meta.url);
    }
  } catch { return false; }
})();
if (isMain) await main(process.argv.slice(2));
