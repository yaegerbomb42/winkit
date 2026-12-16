#!/usr/bin/env node
// PREFLIGHT BUILDER-15 — WINKIT cold-start GO/NO-GO gate.
// Pure Node builtins. Implements sprint/01-scout-runner.md §4.3 preflight:
//   node --check, /ping reuse-or-fail port logic, engines pin, ~/.winkit
//   state/disk/backup checks, env-contract sanity (names only, never values),
//   and the embedded-VM sync test (presence always, execution only with --deep).
//
// Usage:
//   node scripts/preflight.mjs [--json] [--deep] [--root <dir>] [--home <dir>]
// Exit: 1 iff any check FAILs. VERDICT: GO / NO-GO (n blockers). Deterministic row order.
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

const PINNED_NODE_MAJOR = 20; // Scout recommendation: require >=20, recommend 22 LTS. package.json has no `engines` today.
const RECOMMENDED_NODE = "22 LTS";
const MIN_FREE_BYTES = 2 * 1024 * 1024 * 1024;
const BACKUP_WARN_BYTES = 50 * 1024 * 1024;
// Only vars .env.example instructs to "put real values in .env.local" for seed:admin (.env.example:4-6).
const REQUIRED_ENV = ["WINKIT_ADMIN_EMAIL", "WINKIT_ADMIN_PASSWORD"];
const ENV_FILES = [".env.development.local", ".env.local", ".env.production.local", ".env.development", ".env.production", ".env"];

const argv = process.argv.slice(2);
const flag = (n) => argv.includes("--" + n);
const argVal = (n) => { const i = argv.indexOf("--" + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : null; };
if (flag("help") || flag("h")) {
  console.log("Usage: node scripts/preflight.mjs [--json] [--deep] [--root <dir>] [--home <dir>]");
  process.exit(0);
}
const ROOT = path.resolve(argVal("root") || path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
const HOME_DIR = path.resolve(argVal("home") || process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit"));
const DEEP = flag("deep");
const JSON_OUT = flag("json");

const results = [];
const add = (name, status, detail, fix) => results.push({ name, status, detail, fix });
const fmtBytes = (n) => {
  if (!Number.isFinite(n)) return "unknown";
  if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(2) + " GiB";
  if (n >= 1024 ** 2) return (n / 1024 ** 2).toFixed(1) + " MiB";
  return n + " B";
};
const firstLine = (s, max = 220) => String(s || "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean)[0]?.slice(0, max) || "";

// ---------- 1. Node version ----------
if (IS_MAIN) {
  let requiredMajor = PINNED_NODE_MAJOR;
  let enginesRaw = null;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    if (pkg.engines && pkg.engines.node) enginesRaw = String(pkg.engines.node);
  } catch {}
  if (enginesRaw) {
    const min = enginesRaw.match(/>=\s*(\d+)/);
    if (min) requiredMajor = Number(min[1]);
  }
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  const nodeOk = nodeMajor >= requiredMajor;
  add("node.version", nodeOk ? "PASS" : "FAIL",
    `node ${process.version}; pinned requirement >=${requiredMajor} (${RECOMMENDED_NODE} recommended)${enginesRaw ? `; package.json engines="${enginesRaw}"` : "; package.json has no engines field"}`,
    nodeOk ? "none required" : `install Node >=${requiredMajor} (${RECOMMENDED_NODE} recommended), e.g. via your version manager, then re-run preflight`);
  add("node.engines", enginesRaw ? "PASS" : "WARN",
    enginesRaw ? `package.json engines.node = "${enginesRaw}"` : "package.json declares no engines.node (unpinned)",
    enginesRaw ? "none required" : `add "engines": { "node": ">=${PINNED_NODE_MAJOR}" } to package.json so every host resolves the same floor`);

  // ---------- 2. Canonical daemon path + stray root + syntax ----------
  const DAEMON = path.join(ROOT, "public", "winkit.mjs");
  const daemonExists = fs.existsSync(DAEMON);
  add("daemon.path", daemonExists ? "PASS" : "FAIL",
    daemonExists ? `public/winkit.mjs exists (${fmtBytes(fs.statSync(DAEMON).size)})` : "public/winkit.mjs MISSING",
    daemonExists ? "none required" : "move/restore the daemon to public/winkit.mjs (sprint/01-scout-runner.md §2.1); do not leave it at the app root");

  const strayRoot = path.join(ROOT, "winkit.mjs");
  add("daemon.stray-root", fs.existsSync(strayRoot) ? "WARN" : "PASS",
    fs.existsSync(strayRoot) ? "stray root winkit.mjs also present — two daemon copies will drift" : "no stray root winkit.mjs",
    fs.existsSync(strayRoot) ? "delete or gitignore the root copy after confirming public/winkit.mjs is canonical (git mv)" : "none required");

  const syntaxTargets = [];
  if (daemonExists) syntaxTargets.push("public/winkit.mjs");
  try {
    for (const f of fs.readdirSync(path.join(ROOT, "scripts")).filter((f) => f.endsWith(".mjs")).sort()) syntaxTargets.push(`scripts/${f}`);
  } catch (e) { add("syntax.enumerate", "WARN", `could not list scripts/ for syntax check: ${firstLine(e.message)}`, "check that scripts/ exists and is readable"); }
  const syntaxFails = [];
  for (const rel of syntaxTargets) {
    const r = spawnSync(process.execPath, ["--check", path.join(ROOT, rel)], { cwd: ROOT, encoding: "utf8", timeout: 15000 });
    if (r.status !== 0) syntaxFails.push(`${rel}: ${firstLine(r.stderr || r.error?.message || "exit " + r.status)}`);
  }
  add("syntax.node-check", syntaxFails.length ? "FAIL" : "PASS",
    syntaxFails.length ? `${syntaxFails.length} file(s) failed node --check -> ${syntaxFails.join(" ; ")}` : `node --check OK on ${syntaxTargets.length} file(s) (daemon + scripts/*.mjs)`,
    syntaxFails.length ? "fix the listed file(s) until `node --check <file>` exits 0, then re-run preflight" : "none required");

  // ---------- 3. Daemon imports cleanly in a child (proves ../shared + ../vm resolution) ----------
  if (!daemonExists) {
    add("daemon.import", "WARN", "skipped: public/winkit.mjs missing (see daemon.path)", "restore public/winkit.mjs, then re-run");
  } else {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-preflight-home-"));
    try {
      const code = `import(${JSON.stringify(pathToFileURL(DAEMON).href)}).then(m=>{console.log("IMPORT_OK exports="+Object.keys(m).length)}).catch(e=>{console.error("IMPORT_FAIL "+(e.code||"NO_CODE")+" "+String(e.message||e).split("\\n")[0]);process.exit(3)})`;
      const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
        cwd: ROOT, encoding: "utf8", timeout: 15000,
        env: { ...process.env, WINKIT_HOME: tmpHome, WINKIT_NO_AUTO_DOCKER: "1", WINKIT_DEFER_DOCKER_START: "1" },
      });
      const out = (r.stdout || "").trim();
      const err = (r.stderr || "").trim().split("\n")[0] || "";
      if (r.status === 0 && out.startsWith("IMPORT_OK")) {
        add("daemon.import", "PASS", `child import OK (${out}); ../shared + ../vm resolution proven, IS_MAIN prevented server start`, "none required");
      } else {
        add("daemon.import", "FAIL", `child import failed (exit ${r.status}, ${r.error ? r.error.code || r.error.message : "see stderr"}): ${err || out}`, "fix the import error (usually a missing ../shared/*.mjs or wrong daemon location), then re-run; details: node --check public/winkit.mjs && node -e \"import('./public/winkit.mjs')\"");
      }
    } finally {
      try { fs.rmSync(tmpHome, { recursive: true, force: true }); } catch {}
    }
  }

  // ---------- 4. Dependencies + build ----------
  const nextBin = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");
  const depsOk = fs.existsSync(path.join(ROOT, "node_modules")) && fs.existsSync(nextBin);
  add("deps.node_modules", depsOk ? "PASS" : "FAIL",
    depsOk ? "node_modules present and node_modules/next/dist/bin/next exists" : "node_modules and/or the next binary is MISSING",
    depsOk ? "none required" : `from the app root run exactly: npm ci   (then re-run preflight; npm ci is QA/install-owned, this gate never installs)`);
  const buildId = path.join(ROOT, ".next", "BUILD_ID");
  add("build.next", fs.existsSync(buildId) ? "PASS" : "WARN",
    fs.existsSync(buildId) ? ".next/BUILD_ID present (production build exists)" : ".next/BUILD_ID absent (no production build; dev/.next cache does not count)",
    fs.existsSync(buildId) ? "none required" : "for production run `npm run build` before `next start`; dev mode (npm run dev) does not need it");

  // ---------- 5. Ports 3000 / 7777: free, winkit-owned, or foreign-owned ----------
  function portOpen(port, host = "127.0.0.1", timeoutMs = 800) {
    return new Promise((resolve) => {
      const s = net.connect({ port, host });
      const done = (v) => { s.destroy(); resolve(v); };
      s.setTimeout(timeoutMs, () => done(false));
      s.once("connect", () => done(true));
      s.once("error", () => done(false));
    });
  }
  async function winkitPing(port) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/ping`, { signal: AbortSignal.timeout(1500) });
      const j = await r.json().catch(() => ({}));
      return r.ok && j && j.winkit === true;
    } catch { return false; }
  }
  async function httpResponds(port) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1500), redirect: "manual" });
      return Number.isInteger(r.status);
    } catch { return false; }
  }
  {
    // 3000 (web): free PASS; winkit daemon ping on it = wrong-port WARN; HTTP-answering = assumed web-owned PASS; TCP-only = foreign FAIL.
    const open3000 = await portOpen(3000);
    if (!open3000) add("ports.3000", "PASS", "port 3000 free", "none required");
    else if (await winkitPing(3000)) add("ports.3000", "WARN", "port 3000 answers winkit /ping — a daemon is bound to the web port", "stop it via its supervisor unit and bind the daemon to WINKIT_PORT (default 7777); keep web on 3000");
    else if (await httpResponds(3000)) add("ports.3000", "PASS", "port 3000 already serving HTTP (assumed winkit web / Next)", "leave it running; restart only via its supervisor unit, never by killing the PID blindly");
    else add("ports.3000", "FAIL", "port 3000 is TCP-open but answers neither winkit /ping nor HTTP (foreign-owned)", "identify the owner (`lsof -nP -iTCP:3000`), stop it or move winkit web to a free PORT and set WINKIT_APP accordingly");
  }
  {
    // 7777 (daemon): free PASS; winkit /ping PASS (reuse); anything else FAIL (mirrors dev.mjs reuse-or-refuse, scout §1.2).
    const open7777 = await portOpen(7777);
    if (!open7777) add("ports.7777", "PASS", "port 7777 free", "none required");
    else if (await winkitPing(7777)) add("ports.7777", "PASS", "port 7777 already serving winkit /ping (daemon running; reuse, do not double-start)", "manage it via its supervisor unit; a cold start should reuse or cleanly stop it first");
    else add("ports.7777", "FAIL", "port 7777 occupied by a foreign process (no winkit /ping)", "identify the owner (`lsof -nP -iTCP:7777`), stop it, or set WINKIT_PORT to a free port AND mirror it in the web/launcher env (WINKIT_DAEMON_PORT must match)");
  }

  // ---------- 6. State root: exists/creatable, writable, disk, backup reminder ----------
  function deepestExisting(p) {
    let cur = p;
    while (!fs.existsSync(cur)) { const parent = path.dirname(cur); if (parent === cur) break; cur = parent; }
    return cur;
  }
  function isWritableDir(dir) {
    try { fs.accessSync(dir, fs.constants.W_OK | fs.constants.X_OK); return true; } catch { return false; }
  }
  let stateStat = null;
  try { stateStat = fs.statSync(HOME_DIR); } catch {}
  if (stateStat && !stateStat.isDirectory()) {
    add("state.root", "FAIL", `${HOME_DIR} exists but is not a directory`, `remove/replace the file at ${HOME_DIR} or point WINKIT_HOME elsewhere, then re-run`);
  } else if (stateStat) {
    add("state.root", isWritableDir(HOME_DIR) ? "PASS" : "FAIL",
      `${HOME_DIR} exists and is ${isWritableDir(HOME_DIR) ? "writable" : "NOT writable"}`,
      isWritableDir(HOME_DIR) ? "none required" : `fix ownership/permissions on ${HOME_DIR} (daemon needs write for token/vault/sessions/runs)`);
  } else {
    const ancestor = deepestExisting(HOME_DIR);
    const creatable = isWritableDir(ancestor);
    add("state.root", creatable ? "WARN" : "FAIL",
      `${HOME_DIR} missing; nearest existing ancestor ${ancestor} is ${creatable ? "writable (daemon auto-creates on start)" : "NOT writable"}`,
      creatable ? `first boot will create it; pre-create with: mkdir -p ${HOME_DIR}` : `create it as a writable dir: mkdir -p ${HOME_DIR} (fix ancestor permissions first)`);
  }
  try {
    const st = fs.statfsSync(deepestExisting(HOME_DIR));
    const free = Number(st.bavail) * Number(st.bsize);
    const total = Number(st.blocks) * Number(st.bsize);
    add("state.disk", free >= MIN_FREE_BYTES ? "PASS" : "FAIL",
      `${fmtBytes(free)} free of ${fmtBytes(total)} on the state-root filesystem (need >= ${fmtBytes(MIN_FREE_BYTES)})`,
      free >= MIN_FREE_BYTES ? "none required" : `free at least ${fmtBytes(MIN_FREE_BYTES - free)} more (Docker images + workspaces grow ${HOME_DIR}) or move WINKIT_HOME to a larger volume`);
  } catch (e) {
    add("state.disk", "WARN", `fs.statfs unavailable (${e.code || e.message})`, "check free disk manually (`df -h` on the state-root path) before cold start");
  }
  function dirSizeBytes(dir, cap = 50000) {
    let total = 0, seen = 0;
    const stack = [dir];
    while (stack.length && seen < cap) {
      const cur = stack.pop();
      let entries;
      try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        if (++seen > cap) break;
        const p = path.join(cur, e.name);
        try {
          if (e.isDirectory()) stack.push(p);
          else if (e.isFile()) total += fs.lstatSync(p).size;
        } catch {}
      }
    }
    return total;
  }
  if (stateStat && stateStat.isDirectory()) {
    const size = dirSizeBytes(HOME_DIR);
    const parent = path.dirname(HOME_DIR);
    let backupName = null;
    try {
      backupName = fs.readdirSync(parent).find((n) => /winkit/i.test(n) && /(backup|bak)/i.test(n)) || null;
    } catch {}
    if (size > BACKUP_WARN_BYTES && !backupName) {
      add("state.backup", "WARN", `${HOME_DIR} is ${fmtBytes(size)} (> ${fmtBytes(BACKUP_WARN_BYTES)}) and no sibling backup dir (winkit*backup*/winkit*bak*) found in ${parent}`,
        `snapshot before upgrade/cold-start, e.g.: tar -czf "${parent}/winkit-backup-$(date +%F).tgz" -C "${parent}" "${path.basename(HOME_DIR)}"`);
    } else {
      add("state.backup", "PASS", backupName ? `state ${fmtBytes(size)}; sibling backup found: ${backupName}` : `state ${fmtBytes(size)} (<= ${fmtBytes(BACKUP_WARN_BYTES)}; backup reminder n/a)`, "none required");
    }
  } else {
    add("state.backup", "PASS", "state root not present yet; backup check n/a until first boot populates it", "none required (snapshot after first successful boot, before upgrades)");
  }

  // ---------- 7. Env sanity (names only — values are never printed) ----------
  function parseEnvKeys(file, { commented = false } = {}) {
    const keys = new Map(); // key -> nonEmpty(bool)  [value never retained beyond emptiness]
    let text = "";
    try { text = fs.readFileSync(file, "utf8"); } catch { return keys; }
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const isComment = line.startsWith("#");
      if (isComment && !commented) continue;
      const body = isComment ? line.replace(/^#+\s*/, "") : line;
      const m = body.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (!m) continue;
      keys.set(m[1], m[2].trim().replace(/^["']|["']$/g, "").length > 0);
    }
    return keys;
  }
  {
    const examplePath = path.join(ROOT, ".env.example");
    if (!fs.existsSync(examplePath)) {
      add("env.contract", "FAIL", ".env.example MISSING — the documented env contract is gone", "restore .env.example from git (`git checkout -- .env.example`) before launch");
    } else {
      const documented = new Set(parseEnvKeys(examplePath, { commented: true }).keys());
      add("env.contract", "PASS", `.env.example documents ${documented.size} variable(s) (commented examples included)`, "none required");
      const present = new Map();
      const foundFiles = [];
      for (const name of ENV_FILES) {
        const p = path.join(ROOT, name);
        if (!fs.existsSync(p)) continue;
        foundFiles.push(name);
        for (const [k, nonEmpty] of parseEnvKeys(p)) present.set(k, (present.get(k) || false) || nonEmpty);
      }
      const unknown = [...present.keys()].filter((k) => !documented.has(k)).sort();
      add("env.unknown", unknown.length ? "WARN" : "PASS",
        foundFiles.length ? (unknown.length ? `${foundFiles.join(", ")} set undocumented var(s): ${unknown.join(", ")} (names only)` : `all ${present.size} var(s) in ${foundFiles.join(", ")} are documented in .env.example`) : "no .env* files present (defaults apply)",
        unknown.length ? "document each listed var in .env.example or remove it from the env file (it may be a typo the app ignores)" : "none required");
      const missingReq = REQUIRED_ENV.filter((k) => !(present.get(k) || (k in process.env && String(process.env[k]).trim().length > 0)));
      add("env.required", missingReq.length ? "WARN" : "PASS",
        missingReq.length ? `required-for-admin var(s) missing/empty everywhere: ${missingReq.join(", ")} (app still runs; seed:admin will fail)` : "WINKIT_ADMIN_EMAIL + WINKIT_ADMIN_PASSWORD are set (values not shown)",
        missingReq.length ? `set ${missingReq.join(" and ")} in .env.local (gitignored) per .env.example:4-6, then run: npm run seed:admin` : "none required");
    }
  }

  // ---------- 8. Embedded-VM sync: presence always; execution only with --deep ----------
  {
    const testFile = path.join(ROOT, "tests", "embedded-vm-sync.test.mjs");
    let presenceOk = false, presenceDetail = "";
    if (!fs.existsSync(testFile)) presenceDetail = "tests/embedded-vm-sync.test.mjs MISSING";
    else {
      const src = fs.readFileSync(testFile, "utf8");
      presenceOk = src.includes("EMBEDDED_VM_FILES") && src.includes("sync-embedded-vm");
      presenceDetail = presenceOk ? "embedded-vm-sync test present and asserts EMBEDDED_VM_FILES vs vm/ sources" : "test file present but does not assert EMBEDDED_VM_FILES/sync-embedded-vm";
    }
    add("embedded.sync.presence", presenceOk ? "PASS" : "FAIL", presenceDetail,
      presenceOk ? "none required" : "restore tests/embedded-vm-sync.test.mjs from git; it is the drift guard for vm/ embedded copies");
    if (DEEP) {
      if (!presenceOk) {
        add("embedded.sync.deep", "WARN", "skipped: presence check failed", "fix embedded.sync.presence first, then re-run with --deep");
      } else {
        const r = spawnSync(process.execPath, ["--test", "tests/embedded-vm-sync.test.mjs"], { cwd: ROOT, encoding: "utf8", timeout: 60000, maxBuffer: 1024 * 1024 });
        const combined = `${r.stdout || ""}\n${r.stderr || ""}`;
        const passLine = combined.match(/pass\s+\d+/)?.[0] || "";
        if (r.status === 0) add("embedded.sync.deep", "PASS", `node --test tests/embedded-vm-sync.test.mjs passed (${passLine || "exit 0"})`, "none required");
        else add("embedded.sync.deep", "FAIL", `embedded-vm-sync test FAILED (exit ${r.status}): ${firstLine(combined.match(/AssertionError[^\n]*/)?.[0] || combined)}`, "operator decision: run `node scripts/sync-embedded-vm.mjs` to regenerate EMBEDDED_VM_FILES from vm/, then re-run with --deep");
      }
    }
  }

  // ---------- Output ----------
  const blockers = results.filter((r) => r.status === "FAIL").length;
  const warnings = results.filter((r) => r.status === "WARN").length;
  const verdict = blockers ? "NO-GO" : "GO";
  if (JSON_OUT) {
    console.log(JSON.stringify({
      gate: "winkit-preflight", verdict, blockers, warnings,
      meta: { root: ROOT, winkitHome: HOME_DIR, deep: DEEP, node: process.version, pinnedNode: `>=${requiredMajor}`, recommendedNode: RECOMMENDED_NODE },
      checks: results,
    }, null, 2));
  } else {
    console.log(`WINKIT PREFLIGHT  root=${ROOT}`);
    console.log(`state=${HOME_DIR}  node=${process.version} (pinned >=${requiredMajor})  deep=${DEEP}`);
    console.log("-".repeat(72));
    for (const r of results) console.log(`${r.status.padEnd(4)} ${r.name.padEnd(22)} ${r.detail}  | fix: ${r.fix}`);
    console.log("-".repeat(72));
    console.log(`VERDICT: ${verdict} (${blockers} blockers${warnings ? `, ${warnings} warnings` : ""})`);
  }
  process.exit(blockers ? 1 : 0);

}
