#!/usr/bin/env node
/**
 * check-bridge.mjs — Winkit-only app audit for the static site.
 *
 * The site ships exactly one app (apps/winkit, a Next.js Pages export served
 * by its own daemon), so there is no shared API bridge block to keep in sync.
 * This check enforces that shape and audits apps/winkit/index.html:
 *   - apps/ contains only the winkit directory, with an index.html
 *   - no YAEGER_API_BRIDGE markers (the bridge is retired)
 *   - every *sslip.io host is the canonical VPS host, and no plain
 *     http://…sslip.io URL appears
 *   - no localhost production URLs
 *
 * Usage: node ops/scripts/check-bridge.mjs [repoRoot] [options]
 *   --json          print a JSON result object instead of human text
 *   --report <path> also write a Markdown report
 *   --bridge-only   accepted for compatibility; same audit
 *   --mp-warn       accepted for compatibility; no-op
 *   --help          this text
 * Exit codes: 0 = pass (warnings allowed), 1 = failures, 2 = usage
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
const opts = { json: false, report: null, repoRoot: null };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--json") opts.json = true;
  else if (a === "--mp-warn" || a === "--bridge-only") { /* compatibility no-ops */ }
  else if (a === "--report") opts.report = argv[++i] || null;
  else if (a.startsWith("--report=")) opts.report = a.slice("--report=".length);
  else if (a === "--help" || a === "-h") {
    console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 24).join("\n"));
    process.exit(0);
  } else if (a.startsWith("--")) {
    console.error(`unknown option: ${a}\nusage: node ops/scripts/check-bridge.mjs [repoRoot] [--json] [--report <path>]`);
    process.exit(2);
  } else if (!opts.repoRoot) opts.repoRoot = a;
  else { console.error(`unexpected argument: ${a}`); process.exit(2); }
}
if (argv.includes("--report") && !opts.report) { console.error("--report needs a path"); process.exit(2); }

const REPO_ROOT = resolve(opts.repoRoot || join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const APPS_DIR = join(REPO_ROOT, "apps");
const CANONICAL_HOST = "147-224-158-118.sslip.io";

function isAllowedSslip(host) {
  const h = host.toLowerCase().replace(/\.$/, "").replace(/^\*\./, "");
  return h === CANONICAL_HOST || h === "147.224.158.118.sslip.io"
    || /^[a-z0-9-]+\.147\.224\.158\.118\.sslip\.io$/.test(h);
}
function findAll(text, re) {
  const hits = [];
  for (const m of text.matchAll(re)) {
    hits.push({ line: text.slice(0, m.index ?? 0).split("\n").length, match: m[0].slice(0, 90) });
  }
  return hits;
}

const slugs = existsSync(APPS_DIR)
  ? readdirSync(APPS_DIR, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()
  : [];

const appAudits = slugs.map((slug) => {
  const rel = `apps/${slug}/index.html`;
  const full = join(REPO_ROOT, rel);
  const problems = [];
  const fail = (check, message) => problems.push({ severity: "FAIL", check, message });
  if (slug !== "winkit") fail("apps", `apps/${slug}/ exists — the site is Winkit-only`);
  let html = "";
  if (!existsSync(full)) fail("index", `${rel} is missing`);
  else html = readFileSync(full, "utf8");
  if (html.includes("YAEGER_API_BRIDGE")) fail("bridge", "retired YAEGER_API_BRIDGE markers present");
  const hosts = [...new Set([...html.matchAll(/[a-z0-9][a-z0-9.-]*sslip\.io/gi)].map((m) => m[0].toLowerCase()))].sort();
  const badHosts = hosts.filter((h) => !isAllowedSslip(h));
  if (badHosts.length) fail("sslip", `non-canonical sslip host(s): ${badHosts.join(", ")}`);
  const insecure = findAll(html, /http:\/\/[^\s"'<>]*sslip\.io[^\s"'<>]*/gi);
  if (insecure.length) fail("sslip", `plain http:// sslip URL(s) at line(s): ${insecure.map((h) => h.line).join(", ")}`);
  const localhostOutside = findAll(html, /(?:https?|wss?):\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?[^\s"'<>)]*/gi);
  if (localhostOutside.length) fail("localhost", `localhost production URL(s) at line(s): ${localhostOutside.map((h) => `${h.line} (${h.match})`).join("; ")}`);
  const title = (html.match(/<title>([^<]*)/i)?.[1] || "").trim().replace(/\s+/g, " ").slice(0, 80);
  return {
    slug, file: rel, title, kind: "app", bridge: "n/a", mp: "n/a",
    sslip: badHosts.length || insecure.length ? "bad-host" : hosts.length ? "ok" : "n/a",
    hosts, badHosts, localhostOutside, problems,
    verdict: problems.length ? "FAIL" : "PASS",
  };
});
if (!slugs.includes("winkit")) {
  appAudits.push({ slug: "winkit", file: "apps/winkit/index.html", title: "", kind: "app", bridge: "n/a", mp: "n/a", sslip: "n/a", hosts: [], badHosts: [], localhostOutside: [], problems: [{ severity: "FAIL", check: "apps", message: "apps/winkit/ is missing" }], verdict: "FAIL" });
}

const failures = appAudits.flatMap((a) => a.problems).length;
const exitCode = failures > 0 ? 1 : 0;
const summary = {
  canonical: null,
  scannedHtml: appAudits.length,
  drift: { ok: appAudits.filter((a) => a.verdict === "PASS").length, drift: 0, missing: failures, broken: 0, skipped: 0 },
  apps: appAudits.map((a) => ({ slug: a.slug, verdict: a.verdict, bridge: a.bridge, mp: a.mp, sslip: a.sslip })),
  failures,
};

if (opts.report) {
  const lines = ["# App audit — Winkit-only site", "",
    `Generated ${new Date().toISOString().slice(0, 10)} by \`node ops/scripts/check-bridge.mjs --report ${opts.report}\`. Overall: **${exitCode === 0 ? "PASS" : "FAIL"}** (${failures} failure(s)).`, ""];
  for (const a of appAudits) {
    lines.push(`- ${a.slug}: **${a.verdict}** (sslip: ${a.sslip})`);
    for (const p of a.problems) lines.push(`  - ${p.severity} [${p.check}] ${p.message}`);
  }
  writeFileSync(resolve(REPO_ROOT, opts.report), lines.join("\n") + "\n");
}

if (opts.json) {
  console.log(JSON.stringify({ generatedAt: new Date().toISOString(), exitCode, summary, apps: appAudits }, null, 2));
  process.exit(exitCode);
}
for (const a of appAudits) {
  console.log(`${a.verdict.padEnd(5)} ${a.slug.padEnd(16)} sslip=${a.sslip.padEnd(10)} localhost-prod=${a.localhostOutside.length}`);
  for (const p of a.problems) console.log(`      ${p.severity} [${p.check}] ${p.message}`);
}
if (opts.report) console.log(`report written: ${opts.report}`);
if (failures > 0) { console.error(`FAIL: ${failures} failure(s)`); process.exit(1); }
console.log("PASS: Winkit-only app audit clean");
process.exit(0);
