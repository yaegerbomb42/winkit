#!/usr/bin/env node
// BUILDER-08 — Winkit 24/7 service generator (launchd + systemd).
//
// Pure Node builtins. Emits service definitions for the Winkit compute daemon
// (public/winkit.mjs, default port 7777) and, in prod mode, the Next.js web app
// (default port 3000, `next start`). This script only WRITES/PRINTS files —
// it never loads, installs, enables, or starts anything.
//
//   node scripts/service.mjs --platform both --mode prod --out ./service-out
//   node scripts/service.mjs --platform launchd --mode dev            # plist to stdout
//   node scripts/service.mjs --platform systemd --mode prod \
//       --port 7777 --web-port 3000 --user winkit --home /var/lib/winkit
//
// Flags:
//   --platform launchd|systemd|both   (default: launchd on macOS, systemd on Linux)
//   --mode     dev|prod               (default: prod; prod also manages the web app)
//   --port     <n>                    daemon port, sets WINKIT_PORT (default 7777)
//   --web-port <n>                    web port (default 3000, prod only)
//   --host     <addr>                 bind host for daemon+web (default 127.0.0.1)
//   --home     <dir>                  Winkit state dir, sets WINKIT_HOME (default ~/.winkit)
//   --workdir  <dir>                  checkout dir, service WorkingDirectory
//                                     (default: parent of this script's dir = apps/winkit)
//   --out      <dir>                  write files there instead of stdout
//   --user     <name>                 service user (systemd User= / launchd system UserName)
//   --scope    system|user            systemd: multi-user.target vs default.target;
//                                     launchd: adds UserName (system) or not (user agent)
//   --restart-sec <n>                 systemd RestartSec + launchd ThrottleInterval (default 5/10)
//   --set-env  KEY=VAL                repeatable; overrides passthrough (never pass secrets)
//   --env-file <path>                 systemd EnvironmentFile=-<path> (ignored, with a
//                                     warning, for launchd — launchd has no env-file concept)
//   --label-prefix <p>                label stem (default com.winkit / winkit-)
//   -h, --help
//
// All generated files are validated before they are printed/written:
// plists get an XML-ish tag-balance + required-key check, units get a
// required-section/key check. Validation failures exit non-zero and
// nothing is emitted.
//
// See sprint/08-service.md for install/uninstall/log/update operations.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DAEMON_PORT_DEFAULT = 7777;
export const WEB_PORT_DEFAULT = 3000;

// Non-secret daemon flags forwarded from the generator's own environment when
// set. Deliberately excludes anything secret-shaped (tokens, passwords, keys):
// those belong in .env.local (web, loaded by Next) or the Winkit secret vault
// (daemon), never baked into a generated plist/unit.
const ENV_PASSTHROUGH = [
  "WINKIT_HOSTED",
  "WINKIT_HOSTED_ADMIN_ONLY",
  "WINKIT_HOSTED_FREE_SLOTS",
  "WINKIT_POOL_SIZE",
  "WINKIT_POOL_PRESET",
  "WINKIT_POOL_TTL_MS",
  "WINKIT_ADMIN_WORKSPACE",
  "WINKIT_COMPACT",
  "WINKIT_COMPACT_AT",
  "WINKIT_COMPACT_KEEP",
  "WINKIT_IDLE_PAUSE_MS",
  "WINKIT_IDLE_STOP_MS",
  "WINKIT_MAX_TOKENS",
  "WINKIT_ALLOWED_HOSTS",
  "WINKIT_ALLOWED_ORIGINS",
  "WINKIT_DEFER_DOCKER_START",
];

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function parseArgs(argv = []) {
  const opts = {
    platform: undefined, // resolved in buildConfig by process.platform
    mode: "prod",
    port: DAEMON_PORT_DEFAULT,
    webPort: WEB_PORT_DEFAULT,
    host: "127.0.0.1",
    home: undefined, // resolved in buildConfig
    workdir: undefined, // resolved in buildConfig
    out: undefined,
    user: undefined,
    scope: "system",
    restartSec: 5,
    throttleSec: 10,
    labelPrefix: "com.winkit",
    setEnv: [],
    envFile: undefined,
    help: false,
  };

  const needValue = (flag, i) => {
    if (i + 1 >= argv.length) throw new Error(`missing value for ${flag}`);
    return argv[i + 1];
  };
  const parsePort = (flag, v) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`${flag} must be an integer 1-65535, got: ${v}`);
    return n;
  };

  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    let flag = raw;
    let inline;
    if (raw.startsWith("--") && raw.includes("=")) {
      const eq = raw.indexOf("=");
      flag = raw.slice(0, eq);
      inline = raw.slice(eq + 1);
    }
    const value = () => (inline !== undefined ? inline : needValue(flag, i));
    const take = () => {
      if (inline === undefined) i++;
    };

    switch (flag) {
      case "-h":
      case "--help":
        opts.help = true;
        break;
      case "--platform": {
        const v = value(); take();
        if (!["launchd", "systemd", "both"].includes(v)) throw new Error(`--platform must be launchd|systemd|both, got: ${v}`);
        opts.platform = v;
        break;
      }
      case "--mode": {
        const v = value(); take();
        if (!["dev", "prod"].includes(v)) throw new Error(`--mode must be dev|prod, got: ${v}`);
        opts.mode = v;
        break;
      }
      case "--port": opts.port = parsePort("--port", value()); take(); break;
      case "--web-port": opts.webPort = parsePort("--web-port", value()); take(); break;
      case "--host": opts.host = String(value()); take(); break;
      case "--home": opts.home = String(value()); take(); break;
      case "--workdir": opts.workdir = String(value()); take(); break;
      case "--out": opts.out = String(value()); take(); break;
      case "--user": opts.user = String(value()); take(); break;
      case "--scope": {
        const v = value(); take();
        if (!["system", "user"].includes(v)) throw new Error(`--scope must be system|user, got: ${v}`);
        opts.scope = v;
        break;
      }
      case "--restart-sec": {
        const n = Number(value()); take();
        if (!Number.isInteger(n) || n < 1) throw new Error(`--restart-sec must be a positive integer, got: ${n}`);
        opts.restartSec = n;
        break;
      }
      case "--label-prefix": opts.labelPrefix = String(value()); take(); break;
      case "--env-file": opts.envFile = String(value()); take(); break;
      case "--set-env": {
        const v = String(value()); take();
        const eq = v.indexOf("=");
        if (eq < 1 || !ENV_NAME_RE.test(v.slice(0, eq))) throw new Error(`--set-env expects KEY=VAL with a valid env name, got: ${v}`);
        opts.setEnv.push([v.slice(0, eq), v.slice(eq + 1)]);
        break;
      }
      default:
        throw new Error(`unknown flag: ${raw} (try --help)`);
    }
  }
  return opts;
}

function expandHome(p, userHome) {
  if (p === "~") return userHome;
  if (p.startsWith("~/") || p.startsWith("~\\")) return path.join(userHome, p.slice(2));
  return p;
}

function homeForUser(username) {
  if (!username) return os.homedir();
  let current = "";
  try { current = os.userInfo().username; } catch { current = ""; }
  if (username === current) return os.homedir();
  return process.platform === "darwin" ? `/Users/${username}` : `/home/${username}`;
}

function currentUsername() {
  try { return os.userInfo().username || ""; } catch { return process.env.USER || ""; }
}

/** Extra PATH entries so launchd/systemd minimal environments can find node/docker/colima. */
function composedPath(nodePath) {
  const parts = [];
  const add = (p) => { if (p && !parts.includes(p)) parts.push(p); };
  add(path.dirname(nodePath));
  if (process.env.PATH) for (const p of process.env.PATH.split(path.delimiter)) add(p);
  for (const p of ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]) add(p);
  return parts.join(path.delimiter);
}

export function buildConfig(opts) {
  const warnings = [];
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const user = opts.user ?? (opts.scope === "system" ? currentUsername() : currentUsername());
  const userHome = homeForUser(user);
  const workdir = path.resolve(expandHome(opts.workdir || path.resolve(scriptDir, ".."), userHome));
  const winkitHome = path.resolve(expandHome(opts.home || path.join(userHome, ".winkit"), userHome));
  const platform = opts.platform || (process.platform === "darwin" ? "launchd" : process.platform === "linux" ? "systemd" : "both");
  // process.execPath may be a version-pinned Homebrew Cellar path
  // (/opt/homebrew/Cellar/node/<ver>/bin/node) which vanishes on `brew upgrade`.
  // Prefer the stable symlink (/opt/homebrew/bin/node) when it exists.
  let nodePath = process.execPath;
  const cellar = nodePath.match(/^(.*)\/Cellar\/[^/]+\/[^/]+(\/bin\/node)$/);
  if (cellar) {
    const stable = cellar[1] + cellar[2];
    if (fs.existsSync(stable)) nodePath = stable;
  }

  // The daemon module imports ../shared/*.mjs and ../vm relative to its own
  // location, so the canonical entry is public/winkit.mjs (as scripts/dev.mjs
  // uses). Fall back to a top-level winkit.mjs if that is what exists.
  const publicEntry = path.join(workdir, "public", "winkit.mjs");
  const rootEntry = path.join(workdir, "winkit.mjs");
  let daemonEntry = publicEntry;
  if (fs.existsSync(publicEntry)) daemonEntry = publicEntry;
  else if (fs.existsSync(rootEntry)) daemonEntry = rootEntry;
  else warnings.push(`daemon entry not found under ${workdir} (looked for public/winkit.mjs, winkit.mjs); emitting public/winkit.mjs anyway — re-run on the target host or pass --workdir`);

  const nextBin = path.join(workdir, "node_modules", "next", "dist", "bin", "next");
  if (opts.mode === "prod") {
    if (!fs.existsSync(workdir)) warnings.push(`--workdir does not exist: ${workdir}`);
    else if (!fs.existsSync(path.join(workdir, "package.json"))) warnings.push(`no package.json in --workdir ${workdir}; prod web unit needs a built Next app there (npm ci && npm run build)`);
    if (!fs.existsSync(path.join(workdir, ".next", "BUILD_ID"))) warnings.push(`prod web: no .next/BUILD_ID in ${workdir} yet — run npm run build before installing the web service`);
    if (!fs.existsSync(nextBin)) warnings.push(`prod web: next binary not found at ${nextBin} — run npm ci in the workdir before installing`);
  }
  if (!fs.existsSync(path.join(winkitHome, "logs"))) {
    warnings.push(`log directory ${path.join(winkitHome, "logs")} does not exist yet; create it before installing (mkdir -p) — launchd will not start the job without it`);
  }
  if (opts.envFile && platform !== "systemd") {
    warnings.push("--env-file is systemd-only and will be ignored for launchd output; on macOS export the vars before generating, or rely on .env.local (web) / the Winkit vault (daemon)");
  }

  const env = new Map();
  env.set("PATH", composedPath(nodePath));
  env.set("HOME", userHome);
  env.set("WINKIT_HOME", winkitHome);
  env.set("WINKIT_PORT", String(opts.port));
  env.set("WINKIT_HOST", opts.host);
  env.set("WINKIT_APP", `http://localhost:${opts.webPort}`);
  if (opts.mode === "dev" && !opts.setEnv.some(([k]) => k === "WINKIT_DEFER_DOCKER_START")) {
    // Match scripts/dev.mjs: don't boot Docker/Colima until a Local VM session asks.
    env.set("WINKIT_DEFER_DOCKER_START", "1");
  }
  for (const k of ENV_PASSTHROUGH) {
    if (process.env[k] !== undefined && process.env[k] !== "" && !env.has(k)) env.set(k, process.env[k]);
  }
  for (const [k, v] of opts.setEnv) env.set(k, v);

  const webEnv = new Map(env);
  webEnv.set("PORT", String(opts.webPort));
  webEnv.set("HOSTNAME", opts.host);
  if (opts.mode === "prod") webEnv.set("NODE_ENV", "production");

  const stem = opts.labelPrefix.replace(/\.$/, "");
  return {
    opts,
    warnings,
    platform,
    mode: opts.mode,
    workdir,
    winkitHome,
    userHome,
    user,
    userExplicit: opts.user !== undefined,
    nodePath,
    daemonEntry,
    nextBin,
    daemonPort: opts.port,
    webPort: opts.webPort,
    host: opts.host,
    env,
    webEnv,
    restartSec: opts.restartSec,
    throttleSec: opts.throttleSec,
    scope: opts.scope,
    envFile: opts.envFile ? path.resolve(expandHome(opts.envFile, userHome)) : undefined,
    labelDaemon: `${stem}.daemon`,
    labelWeb: `${stem}.web`,
    unitDaemon: `${stem.replace(/^com\./, "").replace(/\./g, "-")}-daemon.service`,
    unitWeb: `${stem.replace(/^com\./, "").replace(/\./g, "-")}-web.service`,
    logDir: path.join(winkitHome, "logs"),
  };
}

/* ---------------- escaping ---------------- */

export function xmlEscape(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** systemd: %% escapes a literal percent; wrap in double quotes when the value needs it. */
export function systemdEscape(s) {
  let v = String(s).replace(/%/g, "%%");
  if (/[\s"']/.test(v)) v = '"' + v.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
  return v;
}

function envLines(env) {
  return [...env.entries()].map(([k, v]) => `Environment=${k}=${systemdEscape(v)}`);
}

/* ---------------- launchd plist ---------------- */

function plistDict(cfg, { label, args, env, outLog, errLog }) {
  const argLines = args.map((a) => `\t\t<string>${xmlEscape(a)}</string>`).join("\n");
  const envLinesPlist = [...env.entries()]
    .map(([k, v]) => `\t\t<key>${xmlEscape(k)}</key>\n\t\t<string>${xmlEscape(v)}</string>`)
    .join("\n");
  // UserName belongs in a system daemon (/Library/LaunchDaemons), not a
  // per-user agent: only emit it when --user was passed explicitly.
  const userName = cfg.scope === "system" && cfg.userExplicit && cfg.user
    ? `\n\t<key>UserName</key>\n\t<string>${xmlEscape(cfg.user)}</string>`
    : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Winkit ${label} — generated by scripts/service.mjs; do not edit by hand, regenerate.
     mode=${cfg.mode} daemon_port=${cfg.daemonPort} web_port=${cfg.webPort} workdir=${cfg.workdir} winkit_home=${cfg.winkitHome} -->
<plist version="1.0">
<dict>
\t<key>Label</key>
\t<string>${xmlEscape(label)}</string>
\t<key>ProgramArguments</key>
\t<array>
${argLines}
\t</array>
\t<key>WorkingDirectory</key>
\t<string>${xmlEscape(cfg.workdir)}</string>
\t<key>RunAtLoad</key>
\t<true/>
\t<key>KeepAlive</key>
\t<dict>
\t\t<key>Crashed</key>
\t\t<true/>
\t\t<key>SuccessfulExit</key>
\t\t<false/>
\t</dict>
\t<key>ThrottleInterval</key>
\t<integer>${cfg.throttleSec}</integer>${userName}
\t<key>EnvironmentVariables</key>
\t<dict>
${envLinesPlist}
\t</dict>
\t<key>StandardOutPath</key>
\t<string>${xmlEscape(outLog)}</string>
\t<key>StandardErrorPath</key>
\t<string>${xmlEscape(errLog)}</string>
</dict>
</plist>
`;
}

export function buildLaunchdPlist(cfg, kind) {
  if (kind === "daemon") {
    return plistDict(cfg, {
      label: cfg.labelDaemon,
      args: [cfg.nodePath, cfg.daemonEntry, `http://localhost:${cfg.webPort}`, "--no-open"],
      env: cfg.env,
      outLog: path.join(cfg.logDir, "daemon.out.log"),
      errLog: path.join(cfg.logDir, "daemon.err.log"),
    });
  }
  return plistDict(cfg, {
    label: cfg.labelWeb,
    args: [cfg.nodePath, cfg.nextBin, "start", "--port", String(cfg.webPort), "--hostname", cfg.host],
    env: cfg.webEnv,
    outLog: path.join(cfg.logDir, "web.out.log"),
    errLog: path.join(cfg.logDir, "web.err.log"),
  });
}

/* ---------------- systemd units ---------------- */

function systemdUnit(cfg, kind) {
  const isWeb = kind === "web";
  const exec = isWeb
    ? [cfg.nodePath, cfg.nextBin, "start", "--port", String(cfg.webPort), "--hostname", cfg.host].map(systemdEscape).join(" ")
    : [cfg.nodePath, cfg.daemonEntry, `http://localhost:${cfg.webPort}`, "--no-open"].map(systemdEscape).join(" ");
  const env = isWeb ? cfg.webEnv : cfg.env;
  const wantedBy = cfg.scope === "user" ? "default.target" : "multi-user.target";
  const after = isWeb
    ? `After=network-online.target ${cfg.unitDaemon}\nWants=network-online.target ${cfg.unitDaemon}`
    : "After=network-online.target docker.service\nWants=network-online.target";
  const lines = [
    `# Winkit ${isWeb ? "web app (Next.js, prod)" : "compute daemon"} — generated by scripts/service.mjs; do not edit by hand, regenerate.`,
    `# mode=${cfg.mode} daemon_port=${cfg.daemonPort} web_port=${cfg.webPort} workdir=${cfg.workdir} winkit_home=${cfg.winkitHome}`,
    "[Unit]",
    `Description=Winkit ${isWeb ? `web app (Next.js start, port ${cfg.webPort})` : `compute daemon (port ${cfg.daemonPort})`}`,
    after,
    "StartLimitIntervalSec=120s",
    "StartLimitBurst=5",
    "",
    "[Service]",
    "Type=simple",
  ];
  // User= applies to system units; a --user (user-manager) unit already runs as its owner.
  if (cfg.scope === "system" && cfg.user) lines.push(`User=${cfg.user}`);
  lines.push(`WorkingDirectory=${systemdEscape(cfg.workdir)}`);
  if (cfg.envFile) lines.push(`EnvironmentFile=-${systemdEscape(cfg.envFile)}`);
  lines.push(...envLines(env));
  lines.push(
    `ExecStart=${exec}`,
    `Restart=on-failure`,
    `RestartSec=${cfg.restartSec}s`,
    "TimeoutStopSec=30s",
    "StandardOutput=journal",
    "StandardError=journal",
    `# To log to files instead of the journal, replace the two lines above with:`,
    `# StandardOutput=append:${path.join(cfg.logDir, isWeb ? "web.log" : "daemon.log")}`,
    `# StandardError=append:${path.join(cfg.logDir, isWeb ? "web.err.log" : "daemon.err.log")}`,
    "",
    "[Install]",
    `WantedBy=${wantedBy}`,
    "",
  );
  return lines.join("\n");
}

export function buildSystemdUnit(cfg, kind) {
  return systemdUnit(cfg, kind === "daemon" ? "daemon" : kind);
}

/* ---------------- validation ---------------- */

/** Basic XML-ish check: tag stack balance + required plist keys. Returns {ok, errors, warnings}. */
export function validatePlist(text, label = "plist") {
  const errors = [];
  const warnings = [];
  if (!/^\s*<\?xml\s/.test(text)) errors.push(`${label}: missing XML declaration`);
  if (!/<!DOCTYPE plist/.test(text)) errors.push(`${label}: missing plist DOCTYPE`);

  const tagRe = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<![^>]*>|<\/?([A-Za-z][\w:.-]*)((?:\s[^<>]*?)?)(\/?)>/g;
  const stack = [];
  let m;
  while ((m = tagRe.exec(text)) !== null) {
    const full = m[0];
    if (full.startsWith("<?") || full.startsWith("<!--") || full.startsWith("<!")) continue;
    const tag = m[1];
    const selfClosing = m[3] === "/" || full.endsWith("/>");
    if (full.startsWith("</")) {
      const open = stack.pop();
      if (open !== tag) errors.push(`${label}: closing </${tag}> but open stack top is <${open ?? "none"}>`);
    } else if (!selfClosing) {
      stack.push(tag);
    }
  }
  if (stack.length) errors.push(`${label}: unclosed tags: ${stack.join(", ")}`);

  // Bare & in text content (outside tags) would be malformed XML.
  const textOnly = text.replace(/<[^>]*>/g, "");
  if (/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/.test(textOnly)) {
    errors.push(`${label}: unescaped & in text content`);
  }

  for (const key of ["Label", "ProgramArguments", "WorkingDirectory", "RunAtLoad", "KeepAlive", "StandardOutPath", "StandardErrorPath", "EnvironmentVariables"]) {
    if (!text.includes(`<key>${key}</key>`)) errors.push(`${label}: missing required key ${key}`);
  }
  if (!/<key>RunAtLoad<\/key>\s*<true\s*\/>/.test(text)) errors.push(`${label}: RunAtLoad must be <true/>`);
  if (!/<key>KeepAlive<\/key>/.test(text)) errors.push(`${label}: KeepAlive missing (job will not respawn)`);
  return { ok: errors.length === 0, errors, warnings };
}

/** Required-section/key check for a systemd unit. `wantedBy` is checked when provided. */
export function validateSystemdUnit(text, label = "unit", wantedBy) {
  const errors = [];
  const warnings = [];
  const has = (re) => re.test(text);
  for (const section of ["[Unit]", "[Service]", "[Install]"]) {
    if (!text.includes(section)) errors.push(`${label}: missing section ${section}`);
  }
  const required = [
    [/^Description=.+/m, "Description="],
    [/^ExecStart=\S+/m, "ExecStart="],
    [/^WorkingDirectory=\S+/m, "WorkingDirectory="],
    [/^Restart=on-failure\s*$/m, "Restart=on-failure"],
    [/^RestartSec=\S+/m, "RestartSec="],
    [/^Type=simple\s*$/m, "Type=simple"],
  ];
  for (const [re, name] of required) if (!has(re)) errors.push(`${label}: missing/invalid ${name}`);
  if (wantedBy) {
    if (!text.includes(`WantedBy=${wantedBy}`)) errors.push(`${label}: WantedBy must be ${wantedBy} for this scope`);
  } else if (!/^WantedBy=\S+/m.test(text)) {
    errors.push(`${label}: missing WantedBy=`);
  }
  const execCount = (text.match(/^ExecStart=/gm) || []).length;
  if (execCount !== 1) errors.push(`${label}: expected exactly one ExecStart=, found ${execCount}`);
  return { ok: errors.length === 0, errors, warnings };
}

/* ---------------- file plan + main ---------------- */

export function planFiles(cfg) {
  const files = [];
  if (cfg.platform === "launchd" || cfg.platform === "both") {
    files.push({ name: `${cfg.labelDaemon}.plist`, kind: "daemon", platform: "launchd", content: buildLaunchdPlist(cfg, "daemon") });
    if (cfg.mode === "prod") files.push({ name: `${cfg.labelWeb}.plist`, kind: "web", platform: "launchd", content: buildLaunchdPlist(cfg, "web") });
  }
  if (cfg.platform === "systemd" || cfg.platform === "both") {
    files.push({ name: cfg.unitDaemon, kind: "daemon", platform: "systemd", content: buildSystemdUnit(cfg, "daemon") });
    if (cfg.mode === "prod") files.push({ name: cfg.unitWeb, kind: "web", platform: "systemd", content: buildSystemdUnit(cfg, "web") });
  }
  return files;
}

const HELP = `Winkit 24/7 service generator — emits launchd plists and/or systemd units. Never installs/loads anything.

Usage:
  node scripts/service.mjs [options]

Options:
  --platform launchd|systemd|both   default: launchd on macOS, systemd on Linux
  --mode     dev|prod                prod also manages the web app (next start); dev = daemon only
  --port     <n>                     daemon port / WINKIT_PORT (default 7777)
  --web-port <n>                     web port (default 3000)
  --host     <addr>                  bind host (default 127.0.0.1)
  --home     <dir>                   Winkit state dir / WINKIT_HOME (default ~/.winkit)
  --workdir  <dir>                   checkout dir (default: parent of sprint/ = apps/winkit)
  --out      <dir>                   write files to dir instead of stdout
  --user     <name>                  service user (systemd User= / launchd system UserName)
  --scope    system|user             systemd multi-user.target vs default.target (default system)
  --restart-sec <n>                  systemd RestartSec (default 5); launchd ThrottleInterval is 10
  --set-env  KEY=VAL                 repeatable extra env (never pass secrets)
  --env-file <path>                  systemd EnvironmentFile=-<path> (systemd only)
  --label-prefix <p>                 default com.winkit
  -h, --help

Examples:
  node scripts/service.mjs --platform both --mode prod --out ./service-out
  node scripts/service.mjs --platform launchd --mode dev
  node scripts/service.mjs --platform systemd --mode prod --user winkit --home /var/lib/winkit --out /tmp/winkit-service

See sprint/08-service.md for install/uninstall/logs/update operations.`;

function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(`error: ${e.message}\n\n${HELP}`);
    process.exit(2);
  }
  if (opts.help) {
    console.log(HELP);
    return;
  }

  let cfg;
  try {
    cfg = buildConfig(opts);
  } catch (e) {
    console.error(`error: ${e.message}`);
    process.exit(2);
  }
  for (const w of cfg.warnings) console.error(`warning: ${w}`);
  if (cfg.mode === "dev") {
    console.error("note: dev mode manages the daemon only; run the web app yourself (npm run dev:web, or npm run dev)");
  }

  const files = planFiles(cfg);
  const wantedBy = cfg.scope === "user" ? "default.target" : "multi-user.target";
  let failed = false;
  for (const f of files) {
    const r = f.platform === "launchd" ? validatePlist(f.content, f.name) : validateSystemdUnit(f.content, f.name, wantedBy);
    for (const e of r.errors) console.error(`validation error: ${e}`);
    for (const w of r.warnings) console.error(`warning: ${w}`);
    if (!r.ok) failed = true;
    else console.error(`ok: ${f.name} validated (${f.platform}, ${f.kind}, mode=${cfg.mode})`);
  }
  if (failed) {
    console.error("error: validation failed; nothing emitted");
    process.exit(1);
  }

  if (opts.out) {
    const outDir = path.resolve(expandHome(opts.out, cfg.userHome));
    fs.mkdirSync(outDir, { recursive: true });
    for (const f of files) {
      const dest = path.join(outDir, f.name);
      fs.writeFileSync(dest, f.content, { mode: 0o644 });
      console.log(`wrote ${dest} (${Buffer.byteLength(f.content)} bytes)`);
    }
    console.log(cfg.mode === "prod"
      ? "done: daemon + web units written. NOT installed — see sprint/08-service.md to install."
      : "done: daemon unit written (dev mode: web not managed). NOT installed — see sprint/08-service.md.");
  } else {
    for (const f of files) {
      if (files.length > 1) console.error(`--- ${f.name} ---`);
      process.stdout.write(f.content);
      if (!f.content.endsWith("\n")) process.stdout.write("\n");
    }
  }
}

const isMain = (() => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) main();
