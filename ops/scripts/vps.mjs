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
//   node ops/scripts/vps.mjs deploy <service|all> [--dry-run] [--mode branch|repo]
//   node ops/scripts/vps.mjs shell [--agent]
//
// SSH: uses alias from services.json (default `yaeger-vps`, see ../ssh-config.snippet).
// Overrides: VPS_SSH_TARGET=user@host (CI), VPS_SSH_KEY=/path/to/key.

import { spawnSync } from "node:child_process";
import { readFileSync, existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import tls from "node:tls";

const OPS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = resolve(OPS_DIR, "..");
const REG = JSON.parse(readFileSync(join(OPS_DIR, "services.json"), "utf8"));
const SSH_TARGET = process.env.VPS_SSH_TARGET || REG.vps.sshAlias;
const SSH_KEY = process.env.VPS_SSH_KEY || "";
const byId = Object.fromEntries(REG.services.map((s) => [s.id, s]));

function fail(msg) { console.error(`error: ${msg}`); process.exit(2); }

export function sshArgs(remote) {
  const a = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10"];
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
  a.push("-e", `ssh -o BatchMode=yes -o ConnectTimeout=10${SSH_KEY ? ` -i ${SSH_KEY}` : ""}`, local, `${SSH_TARGET}:${remote}`);
  return run("rsync", a);
}
function print(cmdline, r) {
  console.log(`$ ${cmdline}`);
  if (r.stdout.trim()) console.log(r.stdout.trimEnd().split("\n").slice(-40).join("\n"));
  if (r.status !== 0) console.error((r.stderr || "").trim().split("\n").slice(-5).join("\n"));
}
const dry = (argv) => argv.includes("--dry-run");

// Static site root (served by traffic-controller at https://winkit.live).
// Explicit list on purpose: never rsync server/, ops/, tests/ or dotfiles that
// are not public Pages assets.
// Keep in sync with new top-level static assets: a missing entry is a 404 on
// winkit.live (that is how legal/ and status.html were first missed).
const SITE_PATHS = [
  "index.html", "404.html", "status.html", ".nojekyll", ".well-known",
  "apps", "assets", "legal",
  "apple-touch-icon.png", "favicon.ico", "favicon.svg", "humans.txt",
  "icon-192.png", "icon-512.png", "icon.svg", "manifest.webmanifest",
  "llms.txt", "og.png", "robots.txt", "sitemap.xml", "sw.js",
];
// Public growth surfaces the doctor must strict-200 probe: root+apps alone
// stayed green while live llms.txt 404'd and sitemap.xml was stale.
const SITE_PUBLIC_PATHS = [
  "llms.txt", "robots.txt", "sitemap.xml", "status.html",
  "legal/privacy.html", "legal/terms.html", "legal/aup.html",
  "assets/og-card.png", "og.png", "manifest.webmanifest", ".well-known/security.txt",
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
  const tlsCheck = (id, host, days) => days === null
    ? check(id, "fail", `${host} TLS unreachable`)
    : check(id, days < 0 ? "fail" : days < 21 ? "warn" : "pass", `${host} cert ${days}d left${days < 21 ? " (renew soon)" : ""}`, { daysLeft: days });
  const checks = [...svcChecks, ...exposureChecks(), ...site, tlsCheck("tls:vps", pubHost, vpsCertDays), tlsCheck("tls:site", siteHost, siteCertDays)];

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
  const step = (label, fn) => { console.log(`\n== deploy ${id}: ${label} ==`); if (dryRun) { console.log(`(dry-run) ${label}`); return { status: 0, stdout: "" }; } const r = fn(); print(label, r); if (r.status !== 0) { console.error(`deploy ${id} FAILED at: ${label}`); process.exit(1); } return r; };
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
      return { status: 0, stdout: `staged ${SITE_PATHS.length} static paths` };
    });
    step("publish to NPM /data/site", () => ssh(`sudo rsync -a --delete ${SITE_STAGE}/ ${SITE_WEB_ROOT}/ && sudo chmod -R a+rX ${SITE_WEB_ROOT}`));
    step("nginx config test", () => ssh("docker exec traffic-controller nginx -t"));
  } else if (id === "winkit") {
    if ((opts.mode || "branch") === "repo") {
      step("rsync server/winkit (excludes .git/.next)", () => rsync(join(REPO_ROOT, "server/winkit") + "/", "~/winkit-runner-src/", [".git", "node_modules", ".next", "out"]));
      // The container has no .git, so /health commit comes from WINKIT_BUILD_SHA
      // in the VPS .env. Branch flow gets it from the checkout; repo mode must
      // pin it to the deployed HEAD or health keeps reporting an old commit.
      step("pin WINKIT_BUILD_SHA to local HEAD", () => {
        const head = run("git", ["-C", REPO_ROOT, "rev-parse", "HEAD"]);
        const sha = head.stdout.trim();
        if (head.status !== 0 || !/^[0-9a-f]{7,64}$/.test(sha)) return { status: 0, stdout: "skipped (not a git checkout) — health commit may be stale" };
        const f = "~/winkit-runner-src/deploy/runner/.env";
        return ssh(`f=${f}; if grep -q '^WINKIT_BUILD_SHA=' $f; then sed -i 's/^WINKIT_BUILD_SHA=.*/WINKIT_BUILD_SHA=${sha}/' $f; else echo 'WINKIT_BUILD_SHA=${sha}' >> $f; fi; grep '^WINKIT_BUILD_SHA=' $f`);
      });
      step("compose up --build winkit-runner", () => ssh("cd ~/winkit-runner-src/deploy/runner && docker compose up -d --build"));
    } else {
      step("VPS branch flow: fetch+checkout winkit-source, compose build", () => ssh("cd ~/winkit-runner-src && git fetch origin winkit-source && git checkout -B winkit-source origin/winkit-source && cd deploy/runner && docker compose up -d --build"));
    }
  }
  console.log(`\ndeploy ${id}: restarting done, health check...`);
  return deployHealthCheck(svc);
}

async function main(argv) {
  const [cmd, arg, arg2] = argv;
  const opts = { dry: dry(argv), mode: argv.find((a) => a.startsWith("--mode="))?.split("=")[1] || (argv.includes("--mode") ? argv[argv.indexOf("--mode") + 1] : undefined) };
  switch (cmd) {
    case "doctor": return cmdDoctor(argv);
    case "health": return cmdHealth();
    case "status": return cmdStatus();
    case "inventory": return cmdInventory();
    case "backup": return cmdBackup();
    case "shell": return cmdShell(argv.includes("--agent"));
    case "logs": if (!arg) fail("logs needs a service id"); return cmdLogs(arg, arg2);
    case "restart": if (!arg) fail("restart needs a service id"); return cmdRestart(arg);
    case "deploy": {
      if (!arg) fail("deploy needs a service id or 'all'");
      const ids = arg === "all" ? REG.services.filter((s) => s.deploy !== "manual").map((s) => s.id) : [arg];
      for (const id of ids) { const c = await deployOne(id, opts); console.log(`${id}: health ${c.ok ? "OK" : "FAIL"} ${c.status ?? c.error ?? ""}`); if (!opts.dry && c.ok === false) process.exit(1); }
      return;
    }
    default:
      console.log("usage: vps.mjs doctor|health|status|inventory|backup|logs <svc> [n]|restart <svc>|deploy <svc|all> [--dry-run] [--mode branch|repo]|shell [--agent]");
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
