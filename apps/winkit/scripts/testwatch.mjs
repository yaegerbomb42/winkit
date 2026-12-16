#!/usr/bin/env node
// TESTWATCH (builder-20) — test-suite watchtower for WINKIT. Pure Node builtins, no deps.
//
// Wraps the real suite (`npm test` in package.json:
//   node --import ./tests/register-ts-loader.mjs --test tests/*.test.mjs)
// but runs EACH test file as its own child process (node --test, TAP reporter),
// so one crashing file cannot hide the results of the others.
//
// Exit codes: 0 = no hard failures (FLAKY and ENV_BLOCKED are warnings, see below)
//             1 = at least one hard FAIL (ASSERT / MODULE_NOT_FOUND / TIMEOUT / CRASH / UNKNOWN)
//             2 = usage error (bad flags, no files matched)
// FLAKY choice (documented): a file that passes in one run and hard-fails in another
// with --runs > 1 is reported FLAKY, listed separately, and does NOT fail the exit
// code. Rationale: flake signals are for humans/CI dashboards to chase; failing the
// build on a known-flaky file trains people to ignore red builds. Use --runs 1 in a
// strict gate if you want every failure to be hard.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

export const VERSION = "1.0.0";
const TAIL_MAX = 200; // stored output lines per stream per run (stream-drained)

const HELP = `TESTWATCH ${VERSION} — per-file test watchtower (pure Node builtins)

Usage: node scripts/testwatch.mjs [options]

Options:
  --files <spec>        Comma list and/or globs (*, **) of test files, relative to the
                        app root or absolute. Default: tests/*.test.mjs (from package.json test glob).
  --runs <N>            Repeat each file N times for flake detection. Default: 1.
  --timeout-ms <N>      Per-file-per-run timeout; child is SIGKILLed on expiry. Default: 120000.
  --slow-ms <N>         Flag files whose slowest run exceeds N ms as SLOW. Default: 5000.
  --jobs <N>            Max files concurrently. Default: 2 (flagless cap: 4).
  --json-out <path>     Write structured JSON results to path (relative to cwd).
  -h, --help            Show this help.

Verdicts: PASS | FAIL (hard) | FLAKY (warn, exit 0) | ENV_BLOCKED (skip-only, exit 0)
Failure classes: ASSERT, MODULE_NOT_FOUND, ENV_BLOCKED, TIMEOUT, CRASH, UNKNOWN
Exit: 0 no hard FAIL · 1 hard FAIL present · 2 usage error
`;

// ---------------------------------------------------------------- args / root
function parseArgs(argv) {
  const out = { files: null, runs: 1, timeoutMs: 120000, slowMs: 5000, jobs: null, jsonOut: null, help: false };
  const need = (i, flag) => {
    if (i + 1 >= argv.length) throw new Error(`missing value for ${flag}`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    let inline = null;
    const eq = a.indexOf("=");
    if (a.startsWith("--") && eq > 2) { inline = a.slice(eq + 1); a = a.slice(0, eq); }
    const val = () => (inline !== null ? inline : need(i, a));
    const int = (flag) => {
      const v = Number(val());
      if (!Number.isInteger(v)) throw new Error(`${flag} must be an integer, got ${JSON.stringify(inline ?? argv[i + 1])}`);
      return v;
    };
    switch (a) {
      case "-h": case "--help": out.help = true; break;
      case "--files": out.files = val(); if (inline === null) i++; break;
      case "--runs": out.runs = int("--runs"); if (inline === null) i++; break;
      case "--timeout-ms": out.timeoutMs = int("--timeout-ms"); if (inline === null) i++; break;
      case "--slow-ms": out.slowMs = int("--slow-ms"); if (inline === null) i++; break;
      case "--jobs": out.jobs = int("--jobs"); if (inline === null) i++; break;
      case "--json-out": out.jsonOut = val(); if (inline === null) i++; break;
      default: throw new Error(`unknown flag: ${a}\n\n${HELP}`);
    }
  }
  if (out.runs < 1) throw new Error("--runs must be >= 1");
  if (out.timeoutMs < 0) throw new Error("--timeout-ms must be >= 0 (0 = no timeout)");
  if (out.slowMs < 0) throw new Error("--slow-ms must be >= 0");
  if (out.jobs !== null && out.jobs < 1) throw new Error("--jobs must be >= 1");
  return out;
}

function appRoot() {
  // sprint/ lives directly under the app root; fall back to cwd if moved.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const parent = path.resolve(here, "..");
  if (fs.existsSync(path.join(parent, "package.json"))) return parent;
  return process.cwd();
}

function loaderFromPackage(root) {
  // Honour the real suite's loader: scripts.test =
  // "node --import ./tests/register-ts-loader.mjs --test tests/*.test.mjs"
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const m = String(pkg.scripts?.test ?? "").match(/--import\s+(\S+)/);
    if (m && fs.existsSync(path.resolve(root, m[1]))) return m[1];
  } catch { /* fall through: no loader */ }
  return null;
}

// ---------------------------------------------------------------- file specs (pure-builtin glob: *, **)
function segToRe(seg) {
  return new RegExp("^" + seg.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*").replaceAll("?", ".") + "$");
}
function globWalk(baseDir, segments) {
  if (segments.length === 0) return [baseDir];
  const [head, ...rest] = segments;
  if (head === "**") {
    const out = globWalk(baseDir, rest);
    let entries = [];
    try { entries = fs.readdirSync(baseDir, { withFileTypes: true }); } catch { return out; }
    for (const e of entries) {
      if (e.isDirectory() && e.name !== "node_modules" && !e.name.startsWith(".")) {
        out.push(...globWalk(path.join(baseDir, e.name), segments));
      }
    }
    return out;
  }
  if (!/[*?]/.test(head)) return globWalk(path.join(baseDir, head), rest);
  let entries = [];
  try { entries = fs.readdirSync(baseDir, { withFileTypes: true }); } catch { return []; }
  const re = segToRe(head);
  const out = [];
  for (const e of entries.filter(e => re.test(e.name)).sort((a, b) => a.name.localeCompare(b.name))) {
    out.push(...globWalk(path.join(baseDir, e.name), rest));
  }
  return out;
}
function expandFiles(root, filesArg) {
  const specs = filesArg.split(",").map(s => s.trim()).filter(Boolean);
  const seen = new Set();
  const out = [];
  for (const spec of specs) {
    const absolute = path.isAbsolute(spec);
    const base = absolute ? path.parse(spec).root : root;
    const rel = absolute ? spec.slice(path.parse(spec).root.length) : spec;
    const segments = rel.split("/").filter(s => s && s !== ".");
    const found = /[*?]/.test(spec)
      ? globWalk(base, segments).filter(p => { try { return fs.statSync(p).isFile(); } catch { return false; } }).sort()
      : [absolute ? spec : path.resolve(root, spec)];
    for (const f of found) {
      // Display name: relative to root when inside it, else the absolute path.
      const inside = !path.relative(root, f).startsWith("..");
      const label = inside ? path.relative(root, f) : f;
      if (!seen.has(f)) { seen.add(f); out.push({ spec: label, absPath: f }); }
    }
  }
  return out;
}

// ---------------------------------------------------------------- TAP parsing + classification
const ENV_SKIP_RE = /TEST_DATABASE_URL|DATABASE_URL|set\s+[A-Z_][A-Z0-9_]*\s+to\s+run/i;
function parseTap(lines) {
  const summary = {};
  for (const k of ["tests", "pass", "fail", "cancelled", "skipped", "todo"]) {
    const m = lines.join("\n").match(new RegExp(`^# ${k} (\\d+)`, "m"));
    summary[k] = m ? Number(m[1]) : null;
  }
  const perTest = new Map(); // name -> "pass" | "fail" | "skip"
  const skipReasons = [];
  for (const line of lines) {
    // Top-level TAP lines are unindented; indented lines are subtests of a file-level test.
    const m = line.match(/^(ok|not ok)\s+\d+\s+-\s+(.*)$/);
    if (!m) continue;
    const rest = m[2];
    const skip = rest.match(/^(.*?)\s+#\s*SKIP\s*(.*)$/i);
    if (m[1] === "ok" && skip) { perTest.set(skip[1].trim(), "skip"); skipReasons.push(skip[2].trim()); }
    else perTest.set(rest.trim(), m[1] === "ok" ? "pass" : "fail");
  }
  if (summary.tests === null) {
    summary.pass = [...perTest.values()].filter(v => v === "pass").length;
    summary.fail = [...perTest.values()].filter(v => v === "fail").length;
    summary.skipped = [...perTest.values()].filter(v => v === "skip").length;
    summary.tests = perTest.size;
    summary.cancelled = summary.todo = 0;
  }
  return { ...summary, perTest, skipReasons };
}
function classify({ timedOut, exitCode, tap, combined }) {
  const classes = [];
  const fail = tap.fail ?? 0, skip = tap.skipped ?? 0;
  if (timedOut) classes.push("TIMEOUT");
  if (/ERR_MODULE_NOT_FOUND|Cannot find module/.test(combined)) classes.push("MODULE_NOT_FOUND");
  const envBlocked = skip > 0 && (ENV_SKIP_RE.test(combined) || tap.skipReasons.some(r => ENV_SKIP_RE.test(r)));
  if (envBlocked) classes.push("ENV_BLOCKED");
  const hasTapSummary = /^# tests \d+/m.test(combined);
  if (fail > 0) {
    if (/AssertionError|ERR_ASSERTION|\+ actual - expected|actual:|expected:/.test(combined)) classes.push("ASSERT");
    else if (tap.tests === 0 && exitCode !== 0) classes.push("CRASH");
    else classes.push("UNKNOWN");
  } else if (tap.tests === 0 && !timedOut && !classes.includes("MODULE_NOT_FOUND")) {
    classes.push(exitCode !== 0 || !hasTapSummary ? "CRASH" : "UNKNOWN");
  }
  let verdict;
  if (timedOut || fail > 0 || classes.includes("CRASH") || classes.includes("MODULE_NOT_FOUND")) verdict = "FAIL";
  else if (envBlocked) verdict = "ENV_BLOCKED";
  else verdict = "PASS";
  return { verdict, classes, envBlocked };
}

// ---------------------------------------------------------------- one child run (stream-drained, tail-capped)
function runOnce(root, loaderRel, target, timeoutMs) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const finish = (r) => resolve({ durationMs: Date.now() - t0, ...r });
    if (!fs.existsSync(target.absPath)) {
      return finish({
        exitCode: null, timedOut: false, missing: true,
        tap: null, verdict: "FAIL", classes: ["MODULE_NOT_FOUND"], envBlocked: false,
        tail: [`file not found: ${target.absPath}`], stderrTail: [],
      });
    }
    const argv = [];
    if (loaderRel) argv.push("--import", loaderRel);
    argv.push("--test", "--test-reporter=tap", target.absPath);
    let child;
    try {
      child = spawn(process.execPath, argv, { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      return finish({ exitCode: null, timedOut: false, tap: null, verdict: "FAIL", classes: ["CRASH"], envBlocked: false, tail: [], stderrTail: [String(e)] });
    }
    let timedOut = false;
    let timer = null;
    if (timeoutMs > 0) {
      timer = setTimeout(() => { timedOut = true; try { child.kill("SIGKILL"); } catch (e) { console.error(`testwatch: timeout SIGKILL failed: ${e.code || e.message}`); } }, timeoutMs);
    }
    const mkSink = () => ({ lines: [], buf: "" });
    const outSink = mkSink(), errSink = mkSink();
    const onData = (sink) => (chunk) => {
      sink.buf += chunk.toString("utf8");
      let idx;
      while ((idx = sink.buf.indexOf("\n")) >= 0) {
        sink.lines.push(sink.buf.slice(0, idx));
        sink.buf = sink.buf.slice(idx + 1);
        if (sink.lines.length > TAIL_MAX * 2) sink.lines.splice(0, sink.lines.length - TAIL_MAX);
      }
    };
    child.stdout.on("data", onData(outSink));
    child.stderr.on("data", onData(errSink));
    let settled = false;
    child.on("error", (e) => {
      if (settled) return; settled = true;
      if (timer) clearTimeout(timer);
      errSink.lines.push(String(e));
      finish({ exitCode: null, timedOut, tap: null, verdict: "FAIL", classes: ["CRASH"], envBlocked: false, tail: outSink.lines.slice(-TAIL_MAX), stderrTail: errSink.lines.slice(-TAIL_MAX) });
    });
    child.on("close", (code) => {
      if (settled) return; settled = true;
      if (timer) clearTimeout(timer);
      if (outSink.buf) outSink.lines.push(outSink.buf);
      if (errSink.buf) errSink.lines.push(errSink.buf);
      const tail = outSink.lines.slice(-TAIL_MAX);
      const stderrTail = errSink.lines.slice(-TAIL_MAX);
      const tap = parseTap(tail.length === TAIL_MAX ? tail : outSink.lines);
      const c = classify({ timedOut, exitCode: code, tap, combined: [...tail, ...stderrTail].join("\n") });
      finish({ exitCode: code, timedOut, tap, ...c, tail, stderrTail });
    });
  });
}

// ---------------------------------------------------------------- per-file (N runs) + flake detection
async function runTarget(root, loaderRel, target, cfg) {
  const runs = [];
  for (let i = 0; i < cfg.runs; i++) {
    const r = await runOnce(root, loaderRel, target, cfg.timeoutMs);
    runs.push({
      run: i + 1, verdict: r.verdict, classifications: r.classes, envBlocked: r.envBlocked,
      exitCode: r.exitCode, timedOut: r.timedOut, missing: !!r.missing,
      tests: r.tap?.tests ?? 0, pass: r.tap?.pass ?? 0, fail: r.tap?.fail ?? 0,
      skipped: r.tap?.skipped ?? 0, durationMs: r.durationMs,
      tail: r.tail, stderrTail: r.stderrTail,
      _perTest: r.tap ? [...r.tap.perTest.entries()] : [],
    });
  }
  const hardFails = runs.filter(r => r.verdict === "FAIL").length;
  const softPass = runs.filter(r => r.verdict === "PASS" || r.verdict === "ENV_BLOCKED").length;
  let verdict;
  if (cfg.runs > 1 && hardFails > 0 && softPass > 0) verdict = "FLAKY";
  else if (hardFails > 0) verdict = "FAIL";
  else if (runs.every(r => r.verdict === "ENV_BLOCKED")) verdict = "ENV_BLOCKED";
  else verdict = "PASS";
  // Per-test flake: same test name with both pass and fail across runs.
  const byName = new Map();
  for (const r of runs) for (const [name, st] of r._perTest) {
    if (!byName.has(name)) byName.set(name, new Set());
    byName.get(name).add(st);
  }
  const flakyTests = [...byName.entries()].filter(([, s]) => s.has("pass") && s.has("fail")).map(([n]) => n);
  const last = runs[runs.length - 1];
  const flags = [];
  if (runs.some(r => r.durationMs > cfg.slowMs)) flags.push("SLOW");
  return {
    file: target.spec, verdict,
    classifications: [...new Set(runs.flatMap(r => r.classifications))],
    envBlocked: runs.some(r => r.envBlocked),
    flags, flakyTests,
    tests: last.tests, pass: last.pass, fail: last.fail, skipped: last.skipped,
    durationMs: runs.reduce((a, r) => a + r.durationMs, 0),
    maxRunMs: Math.max(...runs.map(r => r.durationMs)),
    runs: runs.map(({ _perTest, ...rest }) => rest),
  };
}

// ---------------------------------------------------------------- main
async function main() {
  let cfg;
  try { cfg = parseArgs(process.argv.slice(2)); }
  catch (e) { console.error(`testwatch: ${e.message}`); process.exit(2); }
  if (cfg.help) { console.log(HELP); process.exit(0); }

  const root = appRoot();
  const loaderRel = loaderFromPackage(root);
  const filesArg = cfg.files ?? "tests/*.test.mjs"; // default glob from package.json test script
  const targets = expandFiles(root, filesArg);
  if (targets.length === 0) {
    console.error(`testwatch: no files matched --files ${JSON.stringify(filesArg)} (root: ${root})`);
    process.exit(2);
  }
  // Safety: never more than 4 concurrent unless --jobs was given explicitly.
  const jobs = cfg.jobs ?? 2;
  if (cfg.jobs === null && jobs > 4) { console.error("testwatch: internal jobs cap violated"); process.exit(2); }

  const started = Date.now();
  const results = new Array(targets.length);
  let next = 0;
  async function worker() {
    while (true) {
      const i = next++;
      if (i >= targets.length) return;
      results[i] = await runTarget(root, loaderRel, targets[i], cfg);
    }
  }
  await Promise.all(Array.from({ length: Math.min(jobs, targets.length) }, worker));
  const wallMs = Date.now() - started;

  results.sort((a, b) => b.durationMs - a.durationMs); // slowest first
  const width = Math.min(60, Math.max(24, ...results.map(r => r.file.length)));
  console.log(`TESTWATCH ${VERSION} — ${targets.length} file(s), runs=${cfg.runs}, jobs=${jobs}, timeout=${cfg.timeoutMs}ms, slow>${cfg.slowMs}ms${loaderRel ? `, loader=${loaderRel}` : ", no loader"}`);
  console.log(`${"file".padEnd(width)} ${"tests".padStart(5)} ${"pass".padStart(5)} ${"fail".padStart(4)} ${"skip".padStart(4)} ${"ms".padStart(8)}  verdict (class/flags)`);
  for (const r of results) {
    const tag = [r.verdict, r.classifications.length ? `[${r.classifications.join(",")}]` : "", ...r.flags].filter(Boolean).join(" ");
    console.log(`${r.file.padEnd(width)} ${String(r.tests).padStart(5)} ${String(r.pass).padStart(5)} ${String(r.fail).padStart(4)} ${String(r.skipped).padStart(4)} ${String(r.durationMs).padStart(8)}  ${tag}`);
    if (r.verdict === "FLAKY") for (const t of r.flakyTests) console.log(`${"".padEnd(width)} FLAKY-TEST ${t}`);
  }
  const tot = (k) => results.reduce((a, r) => a + r[k], 0);
  const nFlaky = results.filter(r => r.verdict === "FLAKY").length;
  const nEnv = results.filter(r => r.verdict === "ENV_BLOCKED").length;
  const nFail = results.filter(r => r.verdict === "FAIL").length;
  console.log(`TOTAL files=${results.length} tests=${tot("tests")} pass=${tot("pass")} fail=${tot("fail")} skip=${tot("skipped")} flakyFiles=${nFlaky} envBlockedFiles=${nEnv} hardFailFiles=${nFail} wall=${wallMs}ms`);
  if (nFlaky) console.error(`testwatch: ${nFlaky} FLAKY file(s) — warning only, exit code unaffected (see --help)`);

  if (cfg.jsonOut) {
    const doc = {
      tool: "testwatch", version: VERSION, generatedAt: new Date().toISOString(), root,
      config: { filesArg, runs: cfg.runs, timeoutMsPerFile: cfg.timeoutMs, slowMs: cfg.slowMs, jobs, loader: loaderRel },
      totals: {
        files: results.length, tests: tot("tests"), pass: tot("pass"), fail: tot("fail"), skipped: tot("skipped"),
        flakyFiles: nFlaky, envBlockedFiles: nEnv, hardFailFiles: nFail, wallMs,
      },
      // counts above are from each file's LAST run; full per-run data is under results[].runs
      results,
    };
    fs.writeFileSync(path.resolve(process.cwd(), cfg.jsonOut), JSON.stringify(doc, null, 2) + "\n");
    console.error(`testwatch: wrote ${cfg.jsonOut}`);
  }
  process.exit(nFail > 0 ? 1 : 0); // FLAKY / ENV_BLOCKED / SLOW never fail the build (documented in HELP)
}

if (IS_MAIN) main().catch((e) => { console.error(`testwatch: ${e.stack || e}`); process.exit(2); });
