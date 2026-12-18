#!/usr/bin/env node
// wonderments.mjs — unified CLI entrypoint for the repo's own tooling.
//
// It dispatches to the existing scripts; it introduces no competing workflow:
//   - offline repo checks and lookups run right here
//   - VPS operations pass straight through to ops/scripts/vps.mjs
//
//   node ops/scripts/wonderments.mjs help
//   node ops/scripts/wonderments.mjs list              # service registry
//   node ops/scripts/wonderments.mjs check             # offline repo checks
//   node ops/scripts/wonderments.mjs api [filter]      # API route map lookup
//   node ops/scripts/wonderments.mjs storage           # persistence scan
//   node ops/scripts/wonderments.mjs doctor|health|status|inventory|backup|
//        logs|restart|deploy|shell [...args]           # -> vps.mjs
//
// Zero dependencies (Node >= 20 builtins).

import { spawnSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const OPS_DIR = resolve(SCRIPTS_DIR, "..");
const REPO_ROOT = resolve(OPS_DIR, "..");

// Offline repo checks, in a deliberate order: cheap and structural first.
const CHECKS = [
  ["bridge-integrity", ["check-bridge.mjs"]],
  ["env+secrets-audit", ["audit-env.mjs"]],
  ["api-route-drift", ["api-routes.mjs", "--check"]],
  ["storage-scan", ["audit-storage.mjs"]],
];

const VPS_COMMANDS = new Set(["doctor", "health", "status", "inventory", "backup", "logs", "restart", "deploy", "shell"]);

function runScript(file, args) {
  const r = spawnSync(process.execPath, [join(SCRIPTS_DIR, file), ...args], { stdio: "inherit", cwd: REPO_ROOT });
  return r.status ?? 1;
}

function cmdList() {
  const reg = JSON.parse(readFileSync(join(OPS_DIR, "services.json"), "utf8"));
  console.log("VPS: " + reg.vps.publicBase + "  (ssh alias: " + reg.vps.sshAlias + ")\n");
  for (const s of reg.services) {
    console.log(
      s.id.padEnd(22) +
      "deploy=" + String(s.deploy).padEnd(7) +
      "container=" + String(s.container).padEnd(22) +
      (s.healthUrl || "no health URL")
    );
  }
  console.log("\nlive truth: make doctor");
}

function cmdApi(filter) {
  const file = join(OPS_DIR, "api-routes.json");
  if (!existsSync(file)) {
    console.error("error: ops/api-routes.json is missing - run: node ops/scripts/api-routes.mjs --write");
    process.exit(2);
  }
  const art = JSON.parse(readFileSync(file, "utf8"));
  const q = (filter || "").toLowerCase();
  const rows = art.routes.filter((r) => !q || r.pattern.toLowerCase().includes(q));
  for (const r of rows) {
    console.log(r.pattern.padEnd(36) + " " + r.match.padEnd(7) + " " + (r.methods.join(",") || "n/a").padEnd(16) + " L" + r.lines.join(",L"));
  }
  console.log("");
  console.log(rows.length + " of " + art.routes.length + " routes" + (q ? ' matching "' + q + '"' : "") + " - full doc: ops/API-ROUTES.md");
}

function cmdHelp() {
  console.log(
    "wonderments - unified repo CLI\n" +
    "\n" +
    "  wonderments list                 service registry (ops/services.json)\n" +
    "  wonderments check                offline repo checks (bridge, env+secrets, route drift, storage)\n" +
    "  wonderments api [filter]         yaeger-api route map (ops/API-ROUTES.md)\n" +
    "  wonderments storage              persistence touchpoint scan\n" +
    "  wonderments <vps-cmd> [args]     passthrough to ops/scripts/vps.mjs:\n" +
    "                                   " + [...VPS_COMMANDS].join(" ") + "\n" +
    "\n" +
    "examples:\n" +
    "  node ops/scripts/wonderments.mjs check\n" +
    "  node ops/scripts/wonderments.mjs api mp\n" +
    "  node ops/scripts/wonderments.mjs logs yaeger-api 200\n" +
    "  make check                       same as 'check' via Makefile\n"
  );
}

const [cmd, ...rest] = process.argv.slice(2);
if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
  cmdHelp();
  process.exit(0);
}
if (cmd === "list") { cmdList(); process.exit(0); }
if (cmd === "api") { cmdApi(rest[0]); process.exit(0); }
if (cmd === "check") {
  console.log("wonderments check - offline repo checks\n");
  const failed = [];
  for (const [name, args] of CHECKS) {
    console.log("== " + name + " ==");
    const status = runScript(args[0], args.slice(1));
    console.log("");
    if (status !== 0) failed.push(name);
  }
  if (failed.length) {
    console.error("check: FAILED (" + failed.join(", ") + ")");
    process.exit(1);
  }
  console.log("check: all green");
  process.exit(0);
}
if (cmd === "storage") process.exit(runScript("audit-storage.mjs", rest));
if (VPS_COMMANDS.has(cmd)) process.exit(runScript("vps.mjs", [cmd, ...rest]));
console.error('error: unknown command "' + cmd + '"\n');
cmdHelp();
process.exit(2);
