#!/usr/bin/env node
// Wonderments VPS CLI — the ONE way agents/humans operate the Oracle VPS.
// Zero dependencies (Node >= 20 builtins). Registry: ../services.json.
//
//   node ops/scripts/vps.mjs doctor [--json]
//   node ops/scripts/vps.mjs status | inventory | backup
//   node ops/scripts/vps.mjs logs <service> [lines]
//   node ops/scripts/vps.mjs restart <service>
//   node ops/scripts/vps.mjs deploy <service|all> [--dry-run] [--mode branch|repo]
//   node ops/scripts/vps.mjs shell [--agent]
//
// SSH: uses alias from services.json (default `yaeger-vps`, see ../ssh-config.snippet).
// Overrides: VPS_SSH_TARGET=user@host (CI), VPS_SSH_KEY=/path/to/key.

import { spawnSync } from "node:child_process";
import { readFileSync, existsSync, realpathSync } from "node:fs";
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

async function healthCheck(svc, timeoutMs = 8000) {
  if (!svc.healthUrl) return { id: svc.id, ok: null, detail: "no health URL (manual)" };
  const t0 = Date.now();
  try {
    const r = await fetch(svc.healthUrl, { signal: AbortSignal.timeout(timeoutMs), redirect: "follow" });
    await r.arrayBuffer().catch(() => {});
    return { id: svc.id, ok: r.status < 500, status: r.status, ms: Date.now() - t0, url: svc.healthUrl };
  } catch (e) {
    return { id: svc.id, ok: false, error: String(e.cause?.code || e.message), ms: Date.now() - t0, url: svc.healthUrl };
  }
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

async function cmdDoctor(json) {
  const checks = [];
  for (const svc of REG.services) checks.push(await healthCheck(svc));
  const pubHost = new URL(REG.vps.publicBase).hostname;
  const certDays = await tlsDays(pubHost);
  checks.push({ id: "tls-cert", ok: certDays !== null && certDays >= 14, detail: certDays === null ? "unreachable" : `${certDays}d left` });
  const ps = ssh(`docker ps --format "{{.Names}}|{{.Status}}"`);
  const containers = ps.status === 0 ? ps.stdout.trim().split("\n").filter(Boolean) : [];
  checks.push({ id: "ssh+docker", ok: ps.status === 0, detail: ps.status === 0 ? `${containers.length} containers up` : "ssh failed — install ops/ssh-config.snippet alias" });
  const df = ssh(`df -h / | tail -1`);
  const diskOk = /\s(9[0-9]|100)%\s/.test(df.stdout) === false;
  checks.push({ id: "disk", ok: df.status === 0 && diskOk, detail: (df.stdout || "").trim() });
  if (json) { console.log(JSON.stringify({ checks, containers }, null, 2)); }
  else {
    for (const c of checks) console.log(`${c.ok === null ? "?" : c.ok ? "OK " : "FAIL"} ${c.id.padEnd(18)} ${c.detail || (c.url ? `${c.status} ${c.ms}ms ${c.url}` : c.error || "")}`);
    if (containers.length) { console.log("\ncontainers:"); for (const l of containers) console.log("  " + l.split("|").join("  ")); }
  }
  const failed = checks.filter((c) => c.ok === false);
  if (failed.length) { console.error(`\ndoctor: ${failed.length} failing check(s)`); process.exit(1); }
}
async function cmdHealth() {
  for (const svc of REG.services) { const c = await healthCheck(svc); console.log(`${c.ok === null ? "?" : c.ok ? "OK " : "FAIL"} ${c.id.padEnd(18)} ${c.status ?? c.error ?? c.detail ?? ""} ${c.ms ? c.ms + "ms" : ""}`); }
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
  if (svc.deploy === "manual") fail(`${id} is manual (proxy config / litellm) — see ops/README.md, refusing to automate`);
  if (id === "yaeger-api") {
    step("timestamped server.mjs backup on VPS", () => ssh("cd ~/yaeger-api && cp server.mjs server.mjs.bak.$(date +%s) 2>/dev/null; ls server.mjs.bak.* 2>/dev/null | tail -1"));
    step("rsync server/yaeger-api sources (excludes .env)", () => rsync(join(REPO_ROOT, "server/yaeger-api") + "/", "~/yaeger-api/", ["node_modules", ".env", "*.bak.*", ".git"]));
    step("compose up yaeger-api", () => ssh("cd ~/yaeger-api && docker compose up -d yaeger-api"));
  } else if (id === "winkit") {
    if ((opts.mode || "branch") === "repo") {
      step("rsync server/winkit (excludes .git/.next)", () => rsync(join(REPO_ROOT, "server/winkit") + "/", "~/winkit-runner-src/", [".git", "node_modules", ".next", "out"]));
      step("compose up --build winkit-runner", () => ssh("cd ~/winkit-runner-src/deploy/runner && docker compose up -d --build"));
    } else {
      step("VPS branch flow: fetch+checkout winkit-source, compose build", () => ssh("cd ~/winkit-runner-src && git fetch origin winkit-source && git checkout -B winkit-source origin/winkit-source && cd deploy/runner && docker compose up -d --build"));
    }
  } else if (id === "stickshot-mp") {
    step("rsync server/stickshot (excludes .git)", () => rsync(join(REPO_ROOT, "server/stickshot") + "/", "~/stickshot/", [".git", "node_modules"]));
    step("compose up --build stickshot-mp", () => ssh("cd ~/stickshot && docker compose -f deploy/docker-compose.mp.yml up -d --build"));
  } else if (id === "dweebs-server" || id === "gamewithfam-server") {
    const excludes = id === "dweebs-server" ? [".git", "node_modules", "dist", "*.jpg", "dweeb_images", "images"] : [".git", "node_modules", "dist", ".env", "db.json", "analytics.json", ".DS_Store", "server/data"];
    step(`rsync ${svc.repoPath} -> ${svc.vpsDir}`, () => rsync(join(REPO_ROOT, svc.repoPath) + "/", svc.vpsDir.replace("~", "~") + "/", excludes));
    step(`compose up --build ${svc.composeService}`, () => ssh(`cd ~/infra && docker compose up -d --build ${svc.composeService}`));
  }
  console.log(`\ndeploy ${id}: restarting done, health check...`);
  return healthCheck(svc);
}

async function main(argv) {
  const [cmd, arg, arg2] = argv;
  const opts = { dry: dry(argv), mode: argv.find((a) => a.startsWith("--mode="))?.split("=")[1] || (argv.includes("--mode") ? argv[argv.indexOf("--mode") + 1] : undefined) };
  switch (cmd) {
    case "doctor": return cmdDoctor(argv.includes("--json"));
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
