#!/usr/bin/env node
// Winkit doctor: is this install healthy?
//
//   node scripts/doctor.mjs                    # uses ~/.winkit + http://127.0.0.1:7777
//   node scripts/doctor.mjs --dry-run --json   # local checks only, no network
//   ~/.winkit/bin/winkit doctor
//
// Checks: daemon reachable, runner mode, vault key status (configured / not —
// never key values or fingerprints), ports, disk, and web/daemon version skew.
// A missing token is reported as skipped, not as success. The token itself is
// never printed, logged or included in --json output.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseVersion, versionSkew } from "../shared/version.mjs";
import { readInstallConfig } from "./lib/install-config.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
export const MIN_NODE_MAJOR = 22;

/* ───────────────────────── args ───────────────────────── */

export function parseArgs(argv = []) {
  const out = {
    prefix: process.env.WINKIT_PREFIX || path.join(os.homedir(), ".winkit"),
    daemonUrl: null,
    webUrl: null,
    token: null,
    json: false,
    strict: false,
    dryRun: false,
    allowRemoteToken: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--prefix") out.prefix = val();
    else if (a === "--daemon-url") out.daemonUrl = val();
    else if (a === "--web-url") out.webUrl = val();
    else if (a === "--token") out.token = val();
    else if (a === "--json") out.json = true;
    else if (a === "--strict") out.strict = true;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--allow-remote-token") out.allowRemoteToken = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`unknown option ${a}`);
  }
  out.prefix = path.resolve(out.prefix.replace(/^~(?=$|\/)/, os.homedir()));
  return out;
}

/** Read the operator token for local checks. Returns null when absent; never logs it. */
export function readOperatorToken(prefix, explicit) {
  if (explicit) return String(explicit).trim() || null;
  if (process.env.WINKIT_TOKEN) return String(process.env.WINKIT_TOKEN).trim() || null;
  try {
    const t = fs.readFileSync(path.join(prefix, "token"), "utf8").trim();
    return t || null;
  } catch {
    return null;
  }
}

/** Loopback daemon URLs are the only ones that receive the operator token by default. */
export function isLoopbackUrl(raw) {
  try {
    const u = new URL(raw);
    const h = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return h === "localhost" || h === "::1" || /^127\.\d+\.\d+\.\d+$/.test(h);
  } catch { return false; }
}

/** TCP probe target for a daemon/web URL: its real host, scheme default port. */
export function probeTarget(raw) {
  const u = new URL(raw);
  return { host: u.hostname.replace(/^\[|\]$/g, ""), port: Number(u.port || (u.protocol === "https:" ? 443 : 80)) };
}

/* ───────────────────────── version ───────────────────────── */

// Single source of truth lives in shared/version.mjs (doctor + machines re-export; no UI surface reads it yet).
export { parseVersion, versionSkew };

/* ───────────────────────── checks ───────────────────────── */

/**
 * Pure check collector. Everything is injected so tests can exercise every
 * branch without a daemon, network or real disk.
 *
 * @param {{
 *   platform?: string, nodeVersion?: string, prefix: string,
 *   daemonUrl: string, webUrl: string|null,
 *   tokenProvided?: boolean, offline?: boolean,
 *   ping?: {ok: boolean, status?: number, json?: any, error?: string} | null,
 *   health?: {ok: boolean, json?: any} | null,
 *   providers?: {ok: boolean, status?: number, json?: any, error?: string} | null,
 *   ports?: {daemon?: boolean, web?: boolean} | null,
 *   disk?: {freeGb: number, totalGb?: number} | null,
 *   prefixMode?: number | null,
 *   webVersion?: string | null,
 * }} input
 */
export function doctorChecks(input) {
  const checks = [];
  const add = (id, label, status, detail) => checks.push({ id, label, status, detail });
  const platform = input.platform || process.platform;
  const nodeVersion = input.nodeVersion || process.versions.node;
  const major = Number(String(nodeVersion).split(".")[0]);
  const offline = !!input.offline;

  add("platform", "platform", platform === "darwin" || platform === "linux" ? "ok" : "warn", `${platform} ${os.arch()}${platform === "darwin" || platform === "linux" ? "" : " (Winkit targets macOS/Linux; use WSL2 on Windows)"}`);
  add("node", "node", major >= MIN_NODE_MAJOR ? "ok" : "fail", `v${nodeVersion}${major >= MIN_NODE_MAJOR ? "" : ` is too old (need >= ${MIN_NODE_MAJOR})`}`);

  if (offline) {
    add("daemon", "daemon", "skip", `not probed (--dry-run); would check ${input.daemonUrl}`);
    add("runner", "runner mode", "skip", "not probed (--dry-run)");
    add("vault", "vault keys", "skip", "not probed (--dry-run); only configured/not-configured would be shown");
    add("version", "version skew", "skip", "not probed (--dry-run)");
  } else {
    const ping = input.ping;
    if (!ping || !ping.ok || !ping.json || ping.json.winkit !== true) {
      add("daemon", "daemon", "fail", `unreachable at ${input.daemonUrl}${ping?.error ? ` (${ping.error})` : ping?.status ? ` (HTTP ${ping.status})` : ""} — start it with the helper (node scripts/helper.mjs) or ${path.join(input.prefix, "bin", "winkit")} start, then re-run doctor`);
    } else {
      add("daemon", "daemon", "ok", `reachable at ${input.daemonUrl}${ping.json.version ? ` (v${ping.json.version})` : ""}`);
    }

    const health = input.health;
    if (!health || !health.ok || !health.json) {
      add("runner", "runner mode", "warn", "could not read /health; is this really a Winkit daemon?");
    } else if (health.json.runner === true) {
      add("runner", "runner mode", "ok", `runner mode: headless jobs${health.json.vmAttach ? ", local VM attached as a tool" : "; VM disabled (set WINKIT_RUNNER_VM_ATTACH=1 to attach one)"}`);
    } else {
      add("runner", "runner mode", "ok", `VM mode (local computer-use)${health.json.vmAttach ? "; runner VM attach allowed" : ""}`);
    }

    if (!input.tokenProvided) {
      add("vault", "vault keys", "skip", input.tokenWithheld
        ? "daemon URL is not loopback, so the operator token was withheld (pass --allow-remote-token only for a daemon you trust over TLS); key status not checked"
        : "no daemon token supplied (set --token, WINKIT_TOKEN or pair first); key status not checked");
    } else {
      const p = input.providers;
      if (!p || !p.ok || !p.json) {
        add("vault", "vault keys", p?.status === 401 || p?.status === 403 ? "fail" : "warn", p?.status === 401 || p?.status === 403 ? "daemon rejected the token" : `could not read provider status${p?.status ? ` (HTTP ${p.status})` : ""}`);
      } else {
        const profiles = Array.isArray(p.json.profiles) ? p.json.profiles : [];
        const configured = profiles.filter((x) => x && x.credentialMeta && x.credentialMeta.hasSecret === true).length;
        add("vault", "vault keys", profiles.length === 0 ? "warn" : configured === 0 ? "warn" : "ok", `${configured}/${profiles.length} provider profiles have a key in the vault${profiles.length === 0 ? " (no profiles yet; add one in the web app)" : configured === 0 ? " (add a key in the web app)" : ""}`);
      }
    }

    const pingVersion = ping?.ok && ping.json ? ping.json.version : null;
    const skew = versionSkew(input.webVersion, pingVersion);
    add("version", "version skew", skew.level === "ok" ? "ok" : skew.level === "warn" ? "warn" : skew.level === "mismatch" ? "fail" : "warn", skew.message);
  }

  // Local-model lane: a stranger's first task needs Ollama up with a model,
  // or a BYO key in the vault — say which is missing instead of silence.
  if (input.ollama === undefined) {
    add("ollama", "ollama", "skip", offline ? "not probed (--dry-run)" : "not probed");
  } else if (!input.ollama || !input.ollama.online) {
    add("ollama", "ollama", "warn", `not responding at ${input.ollamaUrl || "http://127.0.0.1:11434"} — local-model lane is down; run the helper (node scripts/helper.mjs) to install/start it, or add your own key in the web app`);
  } else if (!input.ollama.models?.length) {
    add("ollama", "ollama", "warn", "running but no models downloaded — run the helper to pull the model recommended for this machine");
  } else {
    add("ollama", "ollama", "ok", `running with ${input.ollama.models.length} model(s): ${input.ollama.models.slice(0, 3).join(", ")}${input.ollama.models.length > 3 ? ", …" : ""}`);
  }

  // Runner (--no-vm) mode executes the agent CLI on this machine; VM mode
  // carries it in the image, so absence is a warning with the fix, not a fail.
  if (input.agentCli === undefined) {
    add("agent-cli", "agent cli", "skip", "not probed");
  } else if (input.agentCli?.ok) {
    add("agent-cli", "agent cli", "ok", `${input.agentCli.bin || "claude"} found (runner mode can execute tasks)`);
  } else {
    add("agent-cli", "agent cli", "warn", `no agent CLI on PATH (${input.agentCli?.bin || "claude"}) — runner mode cannot run tasks until Claude Code is installed or WINKIT_CLAUDE_BIN is set; VM mode does not need it`);
  }

  if (!input.ports) {
    add("ports", "ports", "skip", "not probed (--dry-run)");
  } else {
    const bad = [];
    if (input.ports.daemon === false) bad.push(`daemon port closed (${input.daemonUrl})`);
    if (input.webUrl && input.ports.web === false) bad.push(`web port closed (${input.webUrl})`);
    if (bad.length) add("ports", "ports", input.ports.daemon === false ? "fail" : "warn", bad.join("; "));
    else add("ports", "ports", "ok", `daemon ${input.ports.daemon ? "open" : "closed"}${input.webUrl ? `, web ${input.ports.web ? "open" : "closed"}` : ""}`);
  }

  if (input.docker === undefined) {
    add("docker", "docker", "skip", offline ? "not probed (--dry-run)" : "not probed");
  } else if (!input.docker || !input.docker.ok) {
    add("docker", "docker", "warn", "Docker engine unreachable — local VM / computer-use needs it (start Docker Desktop or colima)");
  } else {
    const d = input.docker;
    const memGiB = Number(d.memGiB) || 0;
    const small = (Number(d.cpus) || 0) < 6 || memGiB < 12;
    add("docker", "docker", small ? "warn" : "ok",
      `engine reachable${d.context ? ` (context ${d.context})` : ""}: ${d.cpus || "?"} CPU, ${memGiB ? memGiB.toFixed(1) + " GiB" : "? memory"}` +
      (small ? `; VM headroom is tight (want 6+ CPU / 12+ GiB)${d.context === "colima" ? " — colima stop && colima start --cpu 6 --memory 12 --disk 60" : " — raise it in your Docker engine settings"}` : ""));
  }

  if (!input.disk) {
    add("disk", "disk", "skip", "not measured");
  } else {
    const free = Number(input.disk.freeGb);
    const status = !Number.isFinite(free) ? "warn" : free < 1 ? "fail" : free < 5 ? "warn" : "ok";
    add("disk", "disk", status, !Number.isFinite(free) ? "could not measure free space" : `${free.toFixed(1)} GB free at ${input.prefix}${status === "ok" ? "" : status === "warn" ? " (low; keep 5 GB+ for workspaces/checkpoints)" : " (critically low)"}`);
  }

  if (input.prefixMode != null) {
    const mode = input.prefixMode & 0o777;
    add("prefix", "install dir", mode === 0o700 ? "ok" : "warn", `${input.prefix} is ${mode.toString(8)}${mode === 0o700 ? "" : " (expected 700: it holds the vault and sessions)"}`);
  } else {
    add("prefix", "install dir", "skip", `${input.prefix} does not exist yet (nothing installed)`);
  }

  const fails = checks.filter((c) => c.status === "fail").length;
  const warns = checks.filter((c) => c.status === "warn").length;
  const oks = checks.filter((c) => c.status === "ok").length;
  const skips = checks.filter((c) => c.status === "skip").length;
  return {
    ok: fails === 0,
    checks,
    summary: { ok: oks, warn: warns, fail: fails, skip: skips },
    webVersion: input.webVersion ?? null,
    daemonUrl: input.daemonUrl,
    webUrl: input.webUrl ?? null,
  };
}

/* ───────────────────────── probes ───────────────────────── */

async function fetchJson(url, token) {
  try {
    const r = await fetch(url, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(4000),
    });
    const json = await r.json().catch(() => null);
    return { ok: r.ok, status: r.status, json };
  } catch (e) {
    return { ok: false, status: 0, json: null, error: String(e && e.message ? e.message : e) };
  }
}

function portOpen(port, host = "127.0.0.1", timeoutMs = 800) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host });
    const done = (v) => {
      s.destroy();
      resolve(v);
    };
    s.setTimeout(timeoutMs, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

function dockerInfo() {
  try {
    const out = execFileSync("docker", ["info", "--format", "{{.NCPU}}|{{.MemTotal}}"], { encoding: "utf8", timeout: 15000 }).trim();
    const [cpus, mem] = out.split("|");
    let context = "";
    try { context = execFileSync("docker", ["context", "show"], { encoding: "utf8", timeout: 5000 }).trim(); } catch {}
    return { ok: true, cpus: Number(cpus) || 0, memGiB: (Number(mem) || 0) / 1024 ** 3, context };
  } catch {
    return { ok: false };
  }
}

function diskFree(dir) {
  try {
    let p = path.resolve(dir);
    while (!fs.existsSync(p) && path.dirname(p) !== p) p = path.dirname(p);
    const st = fs.statfsSync(p);
    const freeGb = (st.bavail * st.bsize) / 1e9;
    const totalGb = (st.blocks * st.bsize) / 1e9;
    return { freeGb, totalGb };
  } catch {
    return null;
  }
}

function prefixMode(prefix) {
  try {
    return fs.statSync(prefix).mode;
  } catch {
    return null;
  }
}

function packageVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")).version || null;
  } catch {
    return null;
  }
}

async function ollamaProbe(baseUrl) {
  try {
    const r = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return { online: false, models: [] };
    const j = await r.json().catch(() => ({}));
    return { online: true, models: (j.models || []).map((m) => m.name || m.model).filter(Boolean) };
  } catch { return { online: false, models: [] }; }
}

function agentCliProbe() {
  const bin = process.env.WINKIT_CLAUDE_BIN || "claude";
  try {
    execFileSync(bin, ["--version"], { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "pipe"] });
    return { ok: true, bin };
  } catch { return { ok: false, bin }; }
}

/** deps: { diskFree?, fetchJson?, portOpen?, ollamaProbe?, agentCliProbe? } — injected in tests so disk/network never flake. */
export async function runDoctor(opts, deps = {}) {
  const cfg = readInstallConfig(opts.prefix);
  const daemonUrl = String(opts.daemonUrl || cfg?.daemonUrl || process.env.WINKIT_DAEMON_URL || "http://127.0.0.1:7777").replace(/\/+$/, "");
  const webUrl = opts.webUrl !== null ? String(opts.webUrl).replace(/\/+$/, "") : cfg?.webUrl || null;
  const rawToken = readOperatorToken(opts.prefix, opts.token);
  const tokenAllowed = isLoopbackUrl(daemonUrl) || !!opts.allowRemoteToken;
  const token = tokenAllowed ? rawToken : null;
  const webVersion = packageVersion();

  const input = {
    prefix: opts.prefix,
    daemonUrl,
    webUrl,
    tokenProvided: !!token,
    tokenWithheld: !!rawToken && !tokenAllowed,
    offline: !!opts.dryRun,
    webVersion,
    prefixMode: prefixMode(opts.prefix),
    disk: opts.disk ?? (deps.diskFree ? deps.diskFree(opts.prefix) : diskFree(opts.prefix)),
    docker: opts.dryRun ? undefined : (deps.dockerInfo ? deps.dockerInfo() : dockerInfo()),
    ollamaUrl: String(process.env.WINKIT_OLLAMA_URL || "http://127.0.0.1:11434").replace(/\/+$/, ""),
    agentCli: deps.agentCliProbe ? deps.agentCliProbe() : agentCliProbe(),
  };
  if (!opts.dryRun) input.ollama = deps.ollamaProbe ? await deps.ollamaProbe(input.ollamaUrl) : await ollamaProbe(input.ollamaUrl);
  if (!opts.dryRun) {
    const fetchFn = deps.fetchJson || fetchJson;
    const portFn = deps.portOpen || portOpen;
    const ping = await fetchFn(daemonUrl + "/ping");
    input.ping = ping;
    input.health = ping.ok ? await fetchFn(daemonUrl + "/health") : null;
    input.providers = token ? await fetchFn(daemonUrl + "/providers", token) : null;
    const dt = probeTarget(daemonUrl);
    const wt = webUrl ? probeTarget(webUrl) : null;
    input.ports = { daemon: await portFn(dt.port, dt.host), ...(wt ? { web: await portFn(wt.port, wt.host) } : {}) };
  }
  return doctorChecks(input);
}

function print(report, json) {
  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  console.log(`\nWinkit doctor${report.daemonUrl ? `  ${report.daemonUrl}` : ""}\n`);
  for (const c of report.checks) {
    const tag = c.status === "ok" ? "ok  " : c.status === "warn" ? "warn" : c.status === "fail" ? "FAIL" : "skip";
    console.log(`  [${tag}] ${c.label.padEnd(12)} ${c.detail}`);
  }
  const s = report.summary;
  console.log(`\n${s.ok} ok, ${s.warn} warn, ${s.fail} fail, ${s.skip} skipped\n`);
}

const HELP = `Winkit doctor

Usage: node scripts/doctor.mjs [options]

Options:
  --prefix <dir>     Install root (default: ~/.winkit)
  --daemon-url <u>   Daemon URL (default: install.json, else http://127.0.0.1:7777)
  --web-url <u>      Web app URL (default: install.json)
  --token <t>        Daemon token (default: $WINKIT_TOKEN, else <prefix>/token)
  --dry-run          Local checks only: no network probes
  --allow-remote-token  Send the operator token to a non-loopback daemon URL
                     (default: token only ever goes to loopback)
  --json             Machine-readable report
  --strict           Exit non-zero on warnings too
  -h, --help         This help

Exit code: 0 healthy, 1 failures (or warnings with --strict), 2 bad usage.
`;

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(String(e.message || e));
    process.exitCode = 2;
    return;
  }
  if (opts.help) {
    console.log(HELP);
    return;
  }
  const report = await runDoctor(opts);
  print(report, opts.json);
  const fails = report.summary.fail > 0;
  const warns = report.summary.warn > 0;
  process.exitCode = fails || (opts.strict && warns) ? 1 : 0;
}

// Symlink-safe self-invocation (see install.mjs invokedDirectly).
function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (invokedDirectly()) {
  await main();
}
