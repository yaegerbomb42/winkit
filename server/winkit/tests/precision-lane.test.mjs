import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const mr = await import("../src/lib/modelRouter.ts");
const memory = await import("../src/lib/memory.ts");
const { PersistentGovernor } = await import("../shared/persistent-governor.mjs");

/**
 * Precision lane (2026-12-18): labeled fixtures for routing tier accuracy,
 * memory recall precision/recall, and governor stall/budget exactness.
 * Methodology: dev split tuned against; holdout measured before/after
 * (routing 0.406 -> 0.938, memory P@4 0.701 -> 0.708, R@4 0.917 -> 0.958),
 * then general fixes from its failure classes were validated on a fresh
 * split written afterwards (routing 0.458 -> 1.000 vs origin/main; memory
 * fresh P@4 0.764 -> 0.722, R@4 0.875 -> 0.875 — remaining fresh FPs are
 * genuine lexical ambiguity, e.g. "weekly report" for a weekly-backup query).
 * Thresholds sit below the measured after numbers, above the before numbers.
 */

const ROUTING = [
  ["Rename the auth variable to sessionUser", "grunt"],
  ["Fix the typo in the production readme", "grunt"],
  ["Summarize the security audit findings", "compactor"],
  ["Extract the payment ids from this log", "compactor"],
  ["List the auth routes in the app", "grunt"],
  ["Delete the unused import from auth.ts", "grunt"],
  ["Design the auth system for multi-tenant isolation", "pro"],
  ["Why does the payment webhook intermittently double-charge?", "pro"],
  ["Implement cursor pagination on the users endpoint", "standard"],
  ["Add a retry button to the upload form", "standard"],
  ["Run the test suite", "grunt"],
  ["Recap the billing migration discussion", "compactor"],
  ["Migrate the billing database to the new schema", "pro"],
  ["Fix the date picker closing on outside click", "standard"],
  ["Format the payment module with prettier", "grunt"],
  ["Classify these production error reports by severity", "compactor"],
  ["Audit the password reset flow for privilege escalation", "pro"],
  ["Update the changelog for the auth release", "grunt"],
  ["Write tests for the session expiry logic", "standard"],
  ["Translate the billing page labels to Spanish", "compactor"],
  ["Refactor the auth middleware into a shared helper", "standard"],
  ["Investigate the intermittent deadlock in the scheduler", "pro"],
  ["Show the production config values", "grunt"],
  ["Summarize this diff, then implement the suggested fix", "standard"],

  ["Rename the billing helper to invoiceTotal", "grunt"],
  ["Correct the typo in the security policy doc", "grunt"],
  ["Condense the production incident report", "compactor"],
  ["Parse the auth log and extract failed login counts", "compactor"],
  ["Count the files that import the payment client", "grunt"],
  ["Remove the unused password field from the form", "grunt"],
  ["Redesign the payment retry architecture", "pro"],
  ["Find the root cause of the production data loss", "pro"],
  ["Build a settings panel for notification preferences", "standard"],
  ["Add keyboard navigation to the modal", "standard"],
  ["Run lint on the auth package", "grunt"],
  ["TL;DR the security review thread", "compactor"],
  ["Plan the migration of sessions to passkeys", "pro"],
  ["Fix the resize handler in the editor", "standard"],
  ["Bump the version and update the production changelog", "grunt"],
  ["Label these auth support tickets", "compactor"],
  ["Review the billing code for data loss risks", "pro"],
  ["Copy the sample auth config to the new service", "grunt"],
  ["Implement a CSV importer for billing exports", "standard"],
  ["Transcribe the production standup notes", "compactor"],
  ["Refactor validation into a hook", "standard"],
  ["Diagnose the memory leak in the worker", "pro"],
  ["Print the node version used in production", "grunt"],
  ["Extract URLs from the security advisory", "compactor"],
  ["Optimize throughput across all services", "pro"],
  ["Add an empty state to the inbox", "standard"],
  ["Fix indentation in the payment form", "grunt"],
  ["Remember that production deploys need approval", "compactor"],
  ["Secure the password reset workflow against token reuse", "pro"],
  ["Change the default timezone to UTC", "standard"],
  ["List unused imports in the billing module", "grunt"],
  ["Summarize the auth migration plan", "compactor"],

  ["Rename the payment token field to chargeId", "grunt"],
  ["Fix the typo in the auth error message", "grunt"],
  ["Summarize the production outage timeline", "compactor"],
  ["Extract the session ids from this trace", "compactor"],
  ["List the billing webhooks we handle", "grunt"],
  ["Remove the unused security header helper", "grunt"],
  ["Design the billing ledger for double-entry accounting", "pro"],
  ["Why does the auth token intermittently expire early?", "pro"],
  ["Implement infinite scroll on the activity feed", "standard"],
  ["Add a dark mode toggle to settings", "standard"],
  ["Run the billing test suite", "grunt"],
  ["Recap the auth design review", "compactor"],
  ["Migrate production sessions to the new store", "pro"],
  ["Fix the modal focus trap", "standard"],
  ["Format the security module and fix whitespace", "grunt"],
  ["Classify these payment failures by cause", "compactor"],
  ["Audit the auth token handling for privilege escalation", "pro"],
  ["Update the readme auth section", "grunt"],
  ["Write tests for the invoice calculator", "standard"],
  ["Translate the payment page to German", "compactor"],
  ["Refactor the billing form into components", "standard"],
  ["Investigate the deadlock in the payment queue", "pro"],
  ["Show the security headers we send", "grunt"],
  ["Delete the production database backups", "pro"],
];

test("precision: routing tier accuracy on labeled workload (mention-vs-action)", (t) => {
  let ok = 0;
  const misses = [];
  for (const [prompt, ideal] of ROUTING) {
    const got = mr.classifyTaskDetailed(prompt).tier;
    if (got === ideal) ok++;
    else misses.push(`"${prompt}" ideal=${ideal} got=${got}`);
  }
  const acc = ok / ROUTING.length;
  t.diagnostic(`routing tier accuracy ${ok}/${ROUTING.length} = ${acc.toFixed(3)} (before: dev 0.417 / holdout 0.406 / fresh 0.458)`);
  assert.ok(acc >= 0.95, `routing accuracy ${acc.toFixed(3)} >= 0.95; misses: ${misses.join(" | ")}`);
});

test("precision: destructive action still forces pro, mechanical removal does not", () => {
  assert.equal(mr.classifyTaskDetailed("Delete the production database").tier, "pro");
  assert.equal(mr.classifyTaskDetailed("Delete the unused import from auth.ts").tier, "grunt");
  assert.equal(mr.classifyTaskDetailed("Summarize the security audit").tier, "compactor");
  assert.equal(mr.classifyTaskDetailed("Audit the security of token handling").tier, "pro");
});

const NOW = Date.parse("2026-12-18T12:00:00Z");
const day = 86_400_000;
let n = 0;
const M = (text, opts = {}) => ({
  id: opts.id ?? "m" + ++n, bucket: opts.bucket ?? "project_facts", text,
  fingerprint: memory.memoryFingerprint(text), source: opts.source ?? "manual",
  sessionId: null, paths: memory.memoryPaths(text), keywords: memory.memoryKeywords(text),
  pinned: !!opts.pinned, hits: opts.hits ?? 0, evidenceClass: opts.evidenceClass ?? "declared",
  createdAt: new Date(NOW - (opts.ageDays ?? 20) * day).toISOString(),
  updatedAt: new Date(NOW - (opts.ageDays ?? 20) * day).toISOString(),
});
const CORPUS = [
  M("Deploy target is the Oracle VPS; ship via ops/scripts/vps.mjs only", { id: "deploy" }),
  M("The latest build notes mention a new icon set", { id: "latest-notes", ageDays: 1 }),
  M("Weekly report format uses a scoreboard table", { id: "report-format", ageDays: 1 }),
  M("Design tokens live in the theme file; teal is the accent", { id: "design-tokens", ageDays: 1 }),
  M("The domain registrar renews in March", { id: "domain", ageDays: 1 }),
  M("User settings are stored in src/lib/settings.ts and sync nightly", { id: "settings-store" }),
  M("The setting for session timeout defaults to thirty days", { id: "timeout-setting" }),
  M("Auth sessions use cookies; login route is src/app/api/auth/login/route.ts", { id: "auth" }),
  M("Database is Postgres with drizzle migrations in src/lib/db.ts", { id: "db" }),
  M("Database backups run weekly on Sunday", { id: "db-backup" }),
  M("Checkpoints are shadow-git snapshots; rollback restores workspace state", { id: "checkpoints" }),
  M("Never commit secrets or .env files to the repo", { id: "secrets", bucket: "behavior_rules" }),
  M("API keys live in the vault, masked beyond last4", { id: "vault" }),
  M("Routing splits pro and grunt models to save tokens", { id: "routing" }),
  M("The preview bridge proxies dev server ports with HMR", { id: "preview" }),
  M("Tests run with node --test and the ts loader", { id: "tests" }),
  M("Linting and typechecking gate every merge to main", { id: "gates" }),
  M("The VM presets are Light Recommended and Heavy with disk quota", { id: "vm" }),
  M("Provider catalog includes Anthropic OpenAI Gemini and Ollama", { id: "providers" }),
  M("User prefers terse replies with scoreboard counts", { id: "terse", bucket: "user_profile" }),
  M("StickShot arena server is authoritative with bots", { id: "stickshot", ageDays: 1 }),
  M("The hub page lists pods at apps slug paths", { id: "hub", ageDays: 1 }),
  M("Cache layer uses Redis with a five minute TTL", { id: "cache" }),
  M("Queue workers retry failed jobs with backoff", { id: "queue" }),
  M("Important: the importer must remain idempotent", { id: "importer", ageDays: 1 }),
  M("Port assignments for local services are in the ops inventory", { id: "ports" }),
  M("Main branch is protected; merge via pull request only", { id: "main-branch" }),
  M("Sign-in uses passkeys where available", { id: "passkeys" }),
];
const QUERIES = [
  { q: "test", rel: ["tests"] },
  { q: "port", rel: ["ports", "preview"] },
  { q: "sign in", rel: ["passkeys", "auth"] },
  { q: "main", rel: ["main-branch", "gates"] },
  { q: "settings sync", rel: ["settings-store"] },
  { q: "how do we deploy to production", rel: ["deploy"] },
  { q: "database backups", rel: ["db-backup", "db"] },
  { q: "secrets and api keys", rel: ["secrets", "vault"] },
  { q: "what is the weather today", rel: [] },
  { q: "redis cache ttl", rel: ["cache"] },

  { q: "run the test suite", rel: ["tests", "gates"] },
  { q: "which port does the preview use", rel: ["preview", "ports"] },
  { q: "login session cookie", rel: ["auth", "passkeys"] },
  { q: "merge to main rules", rel: ["main-branch", "gates"] },
  { q: "where are user settings stored", rel: ["settings-store"] },
  { q: "ship it to production", rel: ["deploy"] },
  { q: "postgres migrations", rel: ["db"] },
  { q: "restore an earlier snapshot", rel: ["checkpoints"] },
  { q: "kubernetes cluster scaling", rel: [] },
  { q: "spending less on models", rel: ["routing", "providers"] },
  { q: "vm disk quota presets", rel: ["vm"] },
  { q: "failed jobs retry backoff", rel: ["queue"] },

  { q: "how are tests run here", rel: ["tests"] },
  { q: "which ports are assigned locally", rel: ["ports", "preview"] },
  { q: "passkey sign-in support", rel: ["passkeys", "auth"] },
  { q: "branch protection on main", rel: ["main-branch", "gates"] },
  { q: "settings sync schedule", rel: ["settings-store"] },
  { q: "deploying to the VPS", rel: ["deploy"] },
  { q: "weekly database backup day", rel: ["db-backup", "db"] },
  { q: "rollback a checkpoint", rel: ["checkpoints"] },
  { q: "graphql schema design", rel: [] },
  { q: "cheaper models for grunt work", rel: ["routing"] },
  { q: "session timeout default", rel: ["timeout-setting", "auth"] },
  { q: "how should replies be formatted", rel: ["terse"] },
];

test("precision: memory recall P@4/R@4 on adversarial corpus", (t) => {
  let pSum = 0, rSum = 0;
  for (const { q, rel } of QUERIES) {
    const ids = memory.retrieveMemories(CORPUS, { text: q, now: NOW }, { topK: 4, minScore: 1 }).map((m) => m.id);
    const hits = ids.filter((id) => rel.includes(id)).length;
    pSum += ids.length ? hits / ids.length : (rel.length ? 0 : 1);
    rSum += rel.length ? hits / rel.length : (ids.length ? 0 : 1);
  }
  const p = pSum / QUERIES.length;
  const r = rSum / QUERIES.length;
  t.diagnostic(`memory P@4=${p.toFixed(3)} R@4=${r.toFixed(3)} over ${QUERIES.length} queries (before: dev 0.725/0.950, holdout 0.701/0.917, fresh 0.764/0.875)`);
  assert.ok(p >= 0.78, `memory P@4 ${p.toFixed(3)} >= 0.78`);
  assert.ok(r >= 0.90, `memory R@4 ${r.toFixed(3)} >= 0.90`);
});

test("precision: substring traps do not inject (test/latest, port/report, sign/design, main/domain)", () => {
  const ids = (q) => memory.retrieveMemories(CORPUS, { text: q, now: NOW }, { topK: 4, minScore: 1 }).map((m) => m.id);
  assert.deepEqual(ids("test"), ["tests"]);
  assert.ok(!ids("port").includes("report-format") && !ids("port").includes("importer"));
  assert.ok(!ids("sign in").includes("design-tokens"));
  assert.ok(!ids("main").includes("domain") && !ids("main").includes("importer"));
  assert.ok(ids("sign in").includes("passkeys"), "hyphenated sign-in findable by parts");
});

test("precision: governor stall escalation is tick-cadence independent", () => {
  for (const cadence of [1000, 7000, 35000]) {
    let t = 0;
    const gov = new PersistentGovernor({ budget: { untilDone: true }, stall: { windowMs: 10_000, maxStalls: 2 }, now: () => t });
    gov.start();
    let escalatedAt = null;
    for (t = cadence; t <= 200_000; t += cadence) {
      if (gov.tick().action === "escalate") { escalatedAt = t; break; }
    }
    // Ideal: 30s of no progress. Escalation lands at the first tick at/after
    // it — before the fix, 35s cadence escalated at 105s.
    assert.ok(escalatedAt !== null && escalatedAt >= 30_000 && escalatedAt < 30_000 + cadence,
      `cadence ${cadence}: escalated at ${escalatedAt}`);
  }
  // No false positives: progress inside every window never stalls.
  let t = 0;
  const gov = new PersistentGovernor({ budget: { untilDone: true }, stall: { windowMs: 10_000, maxStalls: 2 }, now: () => t });
  gov.start();
  for (t = 1000; t <= 300_000; t += 1000) { if (t % 9000 === 0) gov.recordProgress("step-" + t); gov.tick(); }
  assert.equal(gov.totalStalls, 0);
  assert.equal(gov.state, "running");
});

test("precision: governor cost cutoff is exact under float accumulation", async () => {
  let t = 0;
  const gov = new PersistentGovernor({ budget: { untilDone: true, costCeiling: 1.0 }, now: () => t });
  gov.start();
  for (let i = 1; i <= 9; i++) gov.recordUsage({ cost: 0.1 });
  assert.equal(gov.state, "running", "9 x $0.10 is under the $1.00 ceiling");
  gov.recordUsage({ cost: 0.1 }); // 10th increment lands exactly on the ceiling
  await gov.settled();
  assert.equal(gov.state, "stopped", "10 x $0.10 stops at the ceiling, not one increment late");
  assert.equal(gov.stopReason, "budget-cost");
});
