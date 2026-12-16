#!/usr/bin/env node
// COMMITLINT (builder-129) — conventional-subject checker tuned to THIS repo's log.
// Modes:
//   check [--subject <s> | --message-file <f>] [--config <json>] [--root <path>] [--json]
//   log-audit [--limit N] [--root <path>] [--subjects-file <f|->] [--config <json>] [--json]
// Exit: check 1 on any FAIL rule (warnings never fail) · audit always 0 (evidence) · 2 usage.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(HERE, "..");

// Defaults derived from `git log --format=%s -n 200` census (see sprint/129-commitlint.md):
// types present in log: deploy build feat dweebs chore fix style revert docs test refactor ci
// (perf absent from log — excluded here, add via --config if wanted).
// Length: 35/200 subjects >72 (warn band), 15 >90, 7 >120 — FAIL threshold tuned to 120
// (see report rationale); warn threshold stays at the conventional 72.
export const DEFAULT_CONFIG = {
  types: ["feat", "fix", "chore", "docs", "test", "refactor", "build", "ci", "deploy", "dweebs", "style", "revert"],
  scopes: ["pages", "daemon", "dweebs", "status", "drive", "hub", "unified", "src", "scripts", "mobile", "config", "compute", "supervisor", "winkit", "theme", "ci", "gitignore", "journal", "ui"], // +ci/gitignore: freeze-stack programme areas (136 audit); +journal/ui: observability surfaces (freeze-2 resume)
  warnOver: 72,
  failOver: 120,
  bannedStarts: ["fix bug", "stuff", "wip", "todo", "asdf"],
};

export function mergeConfig(over) {
  const cfg = { ...DEFAULT_CONFIG };
  if (!over) return cfg;
  for (const k of ["types", "scopes", "bannedStarts"]) if (Array.isArray(over[k])) cfg[k] = over[k];
  for (const k of ["warnOver", "failOver"]) if (Number.isFinite(Number(over[k]))) cfg[k] = Number(over[k]);
  return cfg;
}

const FORMAT_RE = /^([a-z]+)(?:\(([^)]+)\))?:\s+(.+)$/;
export function isExempt(subject) {
  if (/^Merge /.test(subject)) return "merge";
  if (/^Revert\s+"/.test(subject)) return "revert";
  return null;
}
export function checkSubject(subject, config = DEFAULT_CONFIG) {
  const violations = [], warnings = [];
  const fail = (rule, message) => violations.push({ rule, message });
  const warn = (rule, message) => warnings.push({ rule, message });
  const exempt = isExempt(subject);
  if (exempt) return { ok: true, exempt, violations, warnings, parsed: null };
  if (/^WIP:\s+/i.test(subject)) {
    return { ok: true, exempt: null, violations, warnings: [{ rule: "wip-prefix", message: "WIP: prefix allowed explicitly — subject otherwise unchecked" }], parsed: null };
  }
  const m = subject.match(FORMAT_RE);
  if (!m) {
    fail("format", "subject must match `type(scope): subject` or `type: subject`");
    return { ok: false, exempt: null, violations, warnings, parsed: null };
  }
  const [, type, scope, rest] = m;
  if (!config.types.includes(type)) fail("type", `type "${type}" not in allowlist [${config.types.join(", ")}]`);
  if (scope !== undefined && !config.scopes.includes(scope)) fail("scope", `scope "${scope}" not in allowlist [${config.scopes.join(", ")}]`);
  // Tuned from log-audit evidence (sprint/129-commitlint.md): legitimate uppercase starts
  // are common (acronyms SSE/CEO/DRIVE, proper nouns, numeric counts) — warn, don't fail.
  if (!/^[a-z]/.test(rest)) warn("subject-case", "subject text should start lowercase (acronyms/proper nouns excepted by convention)");
  if (rest.endsWith(".")) fail("trailing-period", "subject must not end with a period (body carries detail)");
  const lower = rest.toLowerCase();
  for (const b of config.bannedStarts) {
    if (lower.startsWith(b)) { fail("banned-start", `subject starts with banned starter "${b}"`); break; }
  }
  if (subject.length > config.failOver) fail("length-max", `subject is ${subject.length} chars (fail over ${config.failOver})`);
  else if (subject.length > config.warnOver) warn("length-warn", `subject is ${subject.length} chars (warn over ${config.warnOver})`);
  return { ok: violations.length === 0, exempt: null, violations, warnings, parsed: { type, scope: scope ?? null, subject: rest } };
}

export function checkMessage(text, config = DEFAULT_CONFIG) {
  const lines = text.split("\n").filter(l => !l.startsWith("#"));
  while (lines.length && lines[0].trim() === "") lines.shift();
  const subject = (lines[0] || "").trimEnd();
  const result = checkSubject(subject, config);
  const violations = [...result.violations], warnings = [...result.warnings];
  // Body separator: anything non-empty on line 2 means the body starts immediately
  // after the subject without the required blank line.
  if (lines.length > 1 && (lines[1] || "").trim() !== "") {
    violations.push({ rule: "body-separator", message: "body must be separated from subject by a blank line" });
  }
  return { ...result, ok: violations.length === 0 && result.ok, subject, violations, warnings };
}

export function census(subjects) {
  const types = {}, scopes = {};
  let exempt = 0;
  for (const s of subjects) {
    if (isExempt(s)) { exempt++; continue; }
    const m = s.match(FORMAT_RE);
    if (m) {
      types[m[1]] = (types[m[1]] || 0) + 1;
      if (m[2]) scopes[m[2]] = (scopes[m[2]] || 0) + 1;
    }
  }
  return { types, scopes, exempt };
}

export function auditSubjects(subjects, config = DEFAULT_CONFIG) {
  const checked = subjects.map(s => ({ subject: s, ...checkSubject(s, config) }));
  const applicable = checked.filter(c => !c.exempt);
  const passed = applicable.filter(c => c.ok);
  const offenders = applicable.filter(c => !c.ok)
    .map(c => ({ subject: c.subject, rules: c.violations.map(v => v.rule) }));
  return {
    total: subjects.length,
    exempt: subjects.length - applicable.length,
    applicable: applicable.length,
    passed: passed.length,
    failed: offenders.length,
    complianceRate: applicable.length ? +(passed.length / applicable.length).toFixed(4) : 1,
    census: census(subjects),
    offenders,
  };
}

function loadConfig(file) {
  if (!file) return DEFAULT_CONFIG;
  return mergeConfig(JSON.parse(fs.readFileSync(path.resolve(file), "utf8")));
}
function gitSubjects(root, limit) {
  const r = spawnSync("git", ["log", "--format=%s", `-n`, String(limit)], { cwd: root, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git log failed: ${String(r.stderr).trim()}`);
  return String(r.stdout).split("\n").filter(l => l.length > 0);
}

function main() {
  const args = process.argv.slice(2);
  const mode = args[0];
  const flag = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
  const has = (n) => args.includes(n);
  try {
    if (mode === "check") {
      const config = loadConfig(flag("--config") || process.env.COMMITLINT_CONFIG || undefined); // env override: freeze-day scoped config
      let result;
      if (flag("--message-file")) {
        result = checkMessage(fs.readFileSync(path.resolve(flag("--message-file")), "utf8"), config);
      } else if (flag("--subject") !== undefined) {
        result = { subject: flag("--subject"), ...checkSubject(flag("--subject"), config) };
      } else { console.error("check requires --subject <s> or --message-file <f>"); process.exitCode = 2; return; }
      if (has("--json")) {
        console.log(JSON.stringify(result, null, 2));
      } else if (result.exempt) {
        console.log(`PASS (exempt: ${result.exempt} commit) — ${result.subject}`);
      } else {
        for (const v of result.violations) console.log(`FAIL ${v.rule}: ${v.message}`);
        for (const w of result.warnings) console.log(`WARN ${w.rule}: ${w.message}`);
        console.log(result.ok ? `PASS ${result.subject}` : `FAIL ${result.subject}`);
      }
      process.exitCode = result.ok ? 0 : 1;
      return;
    }
    if (mode === "log-audit") {
      const config = loadConfig(flag("--config") || process.env.COMMITLINT_CONFIG || undefined); // env override: freeze-day scoped config
      const root = path.resolve(flag("--root", DEFAULT_ROOT));
      const limit = Number(flag("--limit", 200));
      let subjects;
      const sf = flag("--subjects-file");
      if (sf === "-") subjects = fs.readFileSync(0, "utf8").split("\n").filter(l => l.trim() !== "");
      else if (sf) subjects = fs.readFileSync(path.resolve(sf), "utf8").split("\n").filter(l => l.trim() !== "");
      else subjects = gitSubjects(root, limit);
      const report = auditSubjects(subjects, config);
      if (has("--json")) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(`log-audit: total=${report.total} exempt=${report.exempt} applicable=${report.applicable} passed=${report.passed} failed=${report.failed} compliance=${(report.complianceRate * 100).toFixed(1)}%`);
        console.log(`types: ${JSON.stringify(report.census.types)}`);
        console.log(`scopes: ${JSON.stringify(report.census.scopes)}`);
        console.log("worst offenders (first 20):");
        for (const o of report.offenders.slice(0, 20)) console.log(`  [${o.rules.join(",")}] ${o.subject.slice(0, 110)}`);
      }
      process.exitCode = 0;
      return;
    }
    console.error("usage: 129-commitlint.mjs check (--subject <s>|--message-file <f>) [--config <json>] [--json]\n       129-commitlint.mjs log-audit [--limit N] [--root <path>] [--subjects-file <f|->] [--config <json>] [--json]");
    process.exitCode = 2;
  } catch (e) {
    console.error(`129-commitlint: ${e && e.message ? e.message : e}`);
    process.exitCode = 2;
  }
}

if (process.argv[1] && (() => { try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })()) main();
