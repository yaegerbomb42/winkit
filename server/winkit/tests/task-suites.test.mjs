/**
 * True worker e2e task suites — FIXTURE providers only.
 *
 * No network and no real keys in this file: Google connector actions run
 * through Winkit's real `executeConnectorAction` with an injected fake
 * `fetchImpl`, and the "token" below is a labelled fixture string that the
 * daemon passes through as a bare access token. Live Google behaviour is
 * therefore UNVERIFIED here; what is verified is the real daemon code path
 * (auth-header injection, request shaping, response parsing, audit entries)
 * against a fake upstream.
 *
 * Real Winkit modules are used wherever Winkit exports one. Where Winkit
 * exports no such step, the comment says SEAM and the assertions target the
 * nearest real exported seam instead of pretending test glue is product code:
 *  - task 1: real `web.search` (fixture Brave upstream + labelled fixture
 *    key; fails closed without one) and `drive.search`/`drive.read`, plus
 *    the real playbook compiler (`compilePlaybookPrompt`) and `drive.create`.
 *  - task 2: Winkit exports `parseUnifiedDiff` but no patch-apply function;
 *    the patch is applied with the external `git apply` tool (the same class
 *    of shell tool an agent run uses), then re-checked by Winkit's real
 *    `AutoVerifyLoop` + `detectVerifyCheckCommands`.
 *  - task 3: Winkit has no inbox-classifier export; classification is harness
 *    glue over the real gmail search/read/draft actions. The approval gate
 *    asserted is real product code (pretool-hook classify + approval sets).
 *  - task 5: Winkit has no file-organize export; the plan/apply glue uses
 *    Winkit's real `listWorkspaceFiles` / `fileKind` / `resolveWorkspaceFile`.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { daemon as d, tmp } from "./helpers.mjs";

const pb = await import("../src/lib/playbooks.ts");
const require = createRequire(import.meta.url);
const hook = require("../vm/pretool-hook.cjs");

// Fixture-only bearer value. The daemon treats a stored GOOGLE_ACCESS_TOKEN
// with no refresh token as a pass-through access token, so no token-endpoint
// call (and no network) happens. This is NOT a real credential.
const FIXTURE_TOKEN = "ya29.fixture-token-not-a-real-credential";
const fixtureSecrets = (service) => ({ [service]: JSON.stringify({ GOOGLE_ACCESS_TOKEN: FIXTURE_TOKEN }) });
const resp = (json = {}, { status = 200, text = "" } = {}) => ({
  ok: status < 300, status, json: async () => json, text: async () => text,
});
const runProcess = (file, args, { cwd, input } = {}) => new Promise((resolve, reject) => {
  // A nested `node --test` must not inherit the outer runner's context env:
  // NODE_TEST_CONTEXT makes the child runner exit 0 regardless of results.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawn(file, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (c) => { out += c; });
  child.stderr.on("data", (c) => { out += c; });
  child.on("error", reject);
  child.on("close", (code) => resolve({ code, out }));
  if (input != null) child.stdin.end(input);
});

/* ─────────────────────────── task 1: research -> doc ─────────────────────────── */

test("task 1 research->doc: connector search + read -> real playbook brief -> drive doc artifact", async () => {
  assert.equal(d.CONNECTOR_ACTIONS.has("web.search"), true, "web.search connector action is exported");
  assert.equal(d.CONNECTOR_ACTIONS.has("drive.search"), true);

  // Web search first: fails closed with no key (and never fetches), then
  // returns fixture results through the real action with a labelled fixture key.
  await assert.rejects(
    () => d.executeConnectorAction({
      connector: "conn:web", action: "web.search", args: { query: "on-device models" },
      fetchImpl: async () => { throw new Error("must not fetch without a key"); },
    }),
    /not configured/,
  );
  const web = await d.executeConnectorAction({
    secrets: { web: "fixture-brave-key" },
    connector: "conn:web", action: "web.search", args: { query: "on-device models", count: 3 },
    fetchImpl: async (url, opts) => {
      assert.match(String(url), /q=on-device/);
      assert.equal(opts.headers["x-subscription-token"], "fixture-brave-key");
      return resp({ web: { results: [
        { title: "Alpha overview", url: "https://example.com/alpha", description: "4B parameters on phones" },
        { title: "Beta latency", url: "https://example.com/beta", description: "40ms per token" },
        { title: "Gamma battery", url: "https://example.com/gamma", description: "battery drain constraint" },
      ] } });
    },
  });
  assert.equal(web.count, 3, "web.search returns exactly 3 fixture results");
  assert.deepEqual(web.results.map((r) => r.url),
    ["https://example.com/alpha", "https://example.com/beta", "https://example.com/gamma"]);

  const sources = [
    { id: "src-alpha", name: "alpha-overview.txt", mimeType: "text/plain", body: "Alpha source: on-device models under 4B parameters fit phone memory limits." },
    { id: "src-beta", name: "beta-latency.txt", mimeType: "text/plain", body: "Beta source: latency stays under 40ms per token on a recent phone." },
    { id: "src-gamma", name: "gamma-battery.txt", mimeType: "text/plain", body: "Gamma source: battery drain is the main constraint for all-day use." },
  ];
  const calls = [];
  let uploaded = null;
  let createdMeta = null;
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    calls.push({ method: opts.method || "GET", url: u, body: opts.body });
    assert.equal(opts.headers?.authorization, "Bearer " + FIXTURE_TOKEN, "daemon injects only the fixture access token");
    if (u.startsWith("https://www.googleapis.com/upload/drive/v3/files/")) {
      uploaded = String(opts.body);
      return resp({ id: "doc-fixture-1", name: createdMeta.name });
    }
    if (u.includes("/drive/v3/files?")) {
      return resp({ files: sources.map(({ body, ...meta }) => meta) });
    }
    if (u.includes("alt=media")) {
      const src = sources.find((s) => u.includes("/files/" + s.id));
      return resp({}, { text: src.body });
    }
    if (u.includes("/drive/v3/files/")) {
      const src = sources.find((s) => u.includes("/files/" + s.id));
      const { body, ...meta } = src;
      return resp(meta);
    }
    if (u.endsWith("/drive/v3/files") && opts.method === "POST") {
      createdMeta = JSON.parse(opts.body);
      return resp({ id: "doc-fixture-1", name: createdMeta.name });
    }
    return resp({ error: { message: "unexpected fixture url " + u } }, { status: 404 });
  };

  const audit = [];
  const run = (action, args) => d.executeConnectorAction({
    secrets: fixtureSecrets("gdrive"), connector: "gdrive", action, args,
    audit: (e) => audit.push(e), fetchImpl,
  });

  const found = await run("drive.search", { query: "on-device models" });
  assert.equal(found.files.length, 3, "fixture search returns exactly 3 sources");
  assert.deepEqual(found.files.map((f) => f.id), ["src-alpha", "src-beta", "src-gamma"]);

  const reads = [];
  for (const f of found.files) {
    const r = await run("drive.read", { id: f.id });
    assert.equal(r.mimeType, "text/plain");
    reads.push({ ...f, content: r.content });
  }
  assert.equal(reads.length, 3);
  assert.match(reads[0].content, /4B parameters/);
  assert.match(reads[1].content, /40ms per token/);
  assert.match(reads[2].content, /battery drain/);

  const brief = pb.compilePlaybookPrompt("research-dossier", {
    topic: "On-device small language models",
    questions: "What runs on a phone?\nWhat are the latency limits?",
    depth: "standard",
    minSources: 3,
    includeRecent: true,
    outputFormat: "markdown-with-bib",
    audience: "engineering lead",
  });
  for (const section of ["# Playbook: Deep Research Dossier", "## Objective", "## Execution plan", "## Verification", "## Deliverables"]) {
    assert.ok(brief.includes(section), "compiled brief has " + section);
  }
  assert.ok(brief.includes("Authority: workspace-auto"), "research playbook compiles at workspace-auto authority (network fetch + workspace write)");
  assert.ok(brief.includes("at least 3 independent sources"), "brief binds minSources=3");
  assert.ok(brief.includes("What runs on a phone?"), "brief binds the user questions");

  // Harness synthesis glue (no Winkit summarizer is exported): assemble the
  // dossier markdown from the real brief + real connector reads, then store
  // it through the real drive.create action.
  const doc = [
    "# Research dossier: On-device small language models",
    "",
    "## Executive summary",
    ...reads.map((r) => `- [${r.id}] ${r.content}`),
    "",
    "## Sources",
    ...reads.map((r, i) => `${i + 1}. ${r.name} — ${r.content}`),
    "",
    "## Method",
    brief.split("\n").find((l) => l.startsWith("- Produce a"))?.replace(/^- /, "") || "",
    "",
  ].join("\n");

  const created = await run("drive.create", { name: "research-dossier.md", mimeType: "text/markdown", content: doc });
  assert.equal(created.id, "doc-fixture-1");
  assert.deepEqual(createdMeta, { name: "research-dossier.md", mimeType: "text/markdown" });
  assert.equal(uploaded, doc, "drive.create uploads exactly the compiled doc content");
  assert.equal((doc.match(/\[src-/g) || []).length, 3, "doc cites all 3 sources");
  for (const r of reads) assert.ok(uploaded.includes(r.name) && uploaded.includes(r.content), "doc carries " + r.name);
  assert.ok(doc.split(/\s+/).filter(Boolean).length >= 40, "doc is a substantive artifact (>=40 words)");

  // Quantitative API/audit shape: 1 search + 3 reads (meta+media each) +
  // 1 create (POST + upload PATCH) = 9 upstream calls, 5 audit entries.
  assert.equal(calls.filter((c) => c.method === "GET" && c.url.includes("/drive/v3/files?")).length, 1);
  assert.equal(calls.filter((c) => c.url.includes("alt=media")).length, 3);
  assert.equal(calls.filter((c) => c.method === "POST" && c.url.endsWith("/drive/v3/files")).length, 1);
  assert.equal(calls.filter((c) => c.method === "PATCH").length, 1);
  assert.equal(calls.length, 9);
  assert.deepEqual(audit.map((a) => a.action), ["drive.search", "drive.read", "drive.read", "drive.read", "drive.create"]);
  assert.ok(audit.every((a) => a.approvalRequired === false && a.ok));
  assert.equal(audit[0].count, 3, "audit records the search result count");
});

/* ─────────────────────────── task 2: code fix ─────────────────────────── */

test("task 2 code fix: failing fixture -> real parseUnifiedDiff -> git apply -> real AutoVerifyLoop passes", async () => {
  // SEAM: Winkit exports parseUnifiedDiff but no apply-patch function, so the
  // apply step uses the external `git apply` tool (agent-shell class) and the
  // assertions pin the real parser seam + the real verify loop around it.
  const dir = tmp("winkit-task-codefix-");
  const buggy = "export function add(a, b) {\n  return a - b;\n}\n";
  const fixed = "export function add(a, b) {\n  return a + b;\n}\n";
  fs.writeFileSync(path.join(dir, "calc.mjs"), buggy);
  fs.writeFileSync(path.join(dir, "calc.test.mjs"), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { add } from './calc.mjs';",
    "test('add sums pairs', () => {",
    "  assert.equal(add(2, 3), 5);",
    "  assert.equal(add(-1, 1), 0);",
    "  assert.equal(add(0, 0), 0);",
    "});",
    "",
  ].join("\n"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "fixture-calc", private: true, scripts: { test: "node --test calc.test.mjs" } }));

  const runCheck = () => runProcess(process.execPath, ["--test", "calc.test.mjs"], { cwd: dir });

  const before = await runCheck();
  assert.equal(before.code, 1, "fixture test fails on the buggy code");
  assert.match(before.out, /pass 0/);
  assert.match(before.out, /fail 1/);

  // Real Winkit check detection over the fixture manifest: exactly the
  // package:test command, nothing else.
  const commands = d.detectVerifyCheckCommands({ packageJson: fs.readFileSync(path.join(dir, "package.json"), "utf8") });
  assert.deepEqual(commands.map((c) => c.id), ["package:test"]);
  assert.equal(commands[0].label, "npm test");
  assert.equal(d.isCodeFilePath("calc.mjs"), true);
  assert.equal(d.isCodeFilePath("README.md"), false);

  // Real verify loop pre-fix (maxRepairs 0 = badge-only): failed in 1 attempt.
  const execCheck = async (cmd) => {
    assert.equal(cmd.id, "package:test");
    const r = await runCheck();
    return { ok: r.code === 0, output: r.out };
  };
  const preLoop = new d.AutoVerifyLoop({ config: { enabled: true, maxRepairs: 0 }, deps: { execCheck } });
  const preBadge = await preLoop.run({ changedFiles: ["calc.mjs"], commands });
  assert.equal(preBadge.status, "failed");
  assert.equal(preBadge.attempts, 1);
  assert.equal(preBadge.repairs, 0);

  const patch = [
    "--- a/calc.mjs",
    "+++ b/calc.mjs",
    "@@ -1,3 +1,3 @@",
    " export function add(a, b) {",
    "-  return a - b;",
    "+  return a + b;",
    " }",
    "",
  ].join("\n");
  const parsed = d.parseUnifiedDiff(patch);
  assert.equal(parsed.hunks.length, 1, "parser yields exactly 1 hunk");
  assert.equal(parsed.truncated, false);
  const lines = parsed.hunks[0].lines;
  assert.equal(lines.filter((l) => l.type === "-").length, 1);
  assert.equal(lines.filter((l) => l.type === "+").length, 1);
  assert.equal(lines.filter((l) => l.type === " ").length, 2);
  assert.equal(lines.find((l) => l.type === "-").text, "  return a - b;");
  assert.equal(lines.find((l) => l.type === "+").text, "  return a + b;");

  const applied = await runProcess("git", ["apply", "-"], { cwd: dir, input: patch });
  assert.equal(applied.code, 0, "git apply accepts the patch: " + applied.out);
  assert.equal(fs.readFileSync(path.join(dir, "calc.mjs"), "utf8"), fixed, "file content is exactly the fixed source");

  const after = await runCheck();
  assert.equal(after.code, 0, "fixture test passes after the patch");
  assert.match(after.out, /pass 1/);
  assert.match(after.out, /fail 0/);

  const postLoop = new d.AutoVerifyLoop({ config: { enabled: true, maxRepairs: 0 }, deps: { execCheck } });
  const postBadge = await postLoop.run({ changedFiles: ["calc.mjs"], commands });
  assert.equal(postBadge.status, "passed");
  assert.equal(postBadge.attempts, 1);
  assert.equal(postBadge.repairs, 0);
  assert.equal(postBadge.command, "npm test");
});

/* ─────────────────────────── task 3: inbox triage draft ─────────────────────────── */

test("task 3 inbox triage: gmail fixture -> classify -> draft created, send gated by approval", async () => {
  const inbox = new Map([
    ["m-invoice", { from: "billing@fixture.example", subject: "Invoice 42 due Friday", snippet: "Invoice 42 is due", body: "Invoice 42 for fixture services is due Friday. Please arrange payment." }],
    ["m-meeting", { from: "sam@fixture.example", subject: "Can we meet Tuesday to plan launch?", snippet: "Meet Tuesday?", body: "Could we meet Tuesday at 10:00 to plan the launch? Please reply with a time that works." }],
    ["m-news", { from: "digest@fixture.example", subject: "Weekly digest: three stories", snippet: "Weekly digest", body: "Three fixture stories this week: local transit expands, library hours grow, market steady." }],
    ["m-promo", { from: "deals@fixture.example", subject: "50% off fixture widgets", snippet: "Half price", body: "Sale ends soon: 50% off all fixture widgets. Buy now and save." }],
  ]);
  const calls = [];
  let draftRaw = null;
  let sendCalls = 0;
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    calls.push({ method: opts.method || "GET", url: u, body: opts.body });
    assert.equal(opts.headers?.authorization, "Bearer " + FIXTURE_TOKEN);
    if (u.includes("/messages?")) return resp({ messages: [...inbox.keys()].map((id) => ({ id, threadId: "t-" + id })) });
    if (u.includes("/drafts/send") || u.endsWith("/messages/send")) { sendCalls++; return resp({ id: "sent-fixture" }); }
    if (u.endsWith("/drafts") && opts.method === "POST") {
      draftRaw = Buffer.from(JSON.parse(opts.body).message.raw, "base64url").toString("utf8");
      return resp({ id: "draft-fixture-1", message: { id: "m-draft-1" } });
    }
    const idMatch = u.match(/\/messages\/([^/?]+)/);
    if (idMatch && inbox.has(idMatch[1])) {
      const m = inbox.get(idMatch[1]);
      const headers = [
        { name: "From", value: m.from }, { name: "Subject", value: m.subject }, { name: "Date", value: "Mon, 15 Dec 2026 09:00:00 +0000" },
      ];
      if (u.includes("format=metadata")) return resp({ id: idMatch[1], threadId: "t-" + idMatch[1], snippet: m.snippet, payload: { headers } });
      if (u.includes("format=full")) {
        return resp({
          id: idMatch[1], threadId: "t-" + idMatch[1],
          payload: { mimeType: "text/plain", headers, body: { data: Buffer.from(m.body, "utf8").toString("base64url") } },
        });
      }
    }
    return resp({ error: { message: "unexpected fixture url " + u } }, { status: 404 });
  };
  const audit = [];
  const run = (action, args) => d.executeConnectorAction({
    secrets: fixtureSecrets("gmail"), connector: "gmail", action, args,
    audit: (e) => audit.push(e), fetchImpl,
  });

  const found = await run("email.search", { query: "", limit: 10 });
  assert.equal(found.messages.length, 4, "fixture inbox search returns exactly 4 messages");
  assert.deepEqual(found.messages.map((m) => m.subject), [...inbox.values()].map((m) => m.subject));

  const reads = [];
  for (const m of found.messages) reads.push(await run("email.read", { id: m.id }));
  assert.equal(reads.length, 4);
  assert.match(reads[0].body, /Invoice 42/);
  assert.match(reads[1].body, /meet Tuesday at 10:00/);

  // SEAM: Winkit exports no inbox classifier. This keyword bucketing is
  // harness glue; the quantitative assertions pin its output counts, and
  // everything downstream (draft, approval gate) is real Winkit code.
  const classifyMsg = (m) => {
    const t = (m.subject + " " + m.body).toLowerCase();
    if (/\binvoice\b|\bdue\b|\bpayment\b/.test(t)) return "action-payment";
    if (/\bmeet\b|reply/.test(t)) return "action-reply";
    if (/sale|% off|\bdeal\b/.test(t)) return "promo";
    return "read-later";
  };
  const buckets = {};
  for (const m of reads) buckets[classifyMsg(m)] = [...(buckets[classifyMsg(m)] || []), m.id];
  assert.deepEqual(Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, v.length])),
    { "action-payment": 1, "action-reply": 1, promo: 1, "read-later": 1 });
  assert.deepEqual(buckets["action-reply"], ["m-meeting"]);

  // Real approval gates (product code, checked BEFORE any send could run):
  assert.equal(d.CONNECTOR_APPROVAL_ACTIONS.has("email.send"), true);
  assert.equal(d.CONNECTOR_APPROVAL_ACTIONS.has("email.draft"), false);
  assert.equal(hook.classify("mcp__winkit-connectors__email_send", { to: "sam@fixture.example" }).decision, "ask",
    "pretool hook requires approval for connector email_send");
  assert.equal(hook.classify("mcp__winkit-connectors__email_draft", { to: "sam@fixture.example", subject: "Re: Can we meet Tuesday to plan launch?" }).decision, "allow",
    "pretool hook allows email_draft without approval");
  assert.equal(d.evaluateToolApproval(null, "mcp__winkit-connectors__email_send", {}).requiresApproval, true,
    "daemon tool-approval mirror also gates email_send");

  const target = reads.find((m) => m.id === "m-meeting");
  const draft = await run("email.draft", {
    to: target.from, subject: "Re: " + target.subject,
    body: "Thanks Sam — Tuesday at 10:00 works for me to plan the launch.",
  });
  assert.equal(draft.draftId, "draft-fixture-1");
  assert.equal(draft.messageId, "m-draft-1");
  assert.match(draftRaw, /^To: sam@fixture\.example$/m);
  assert.match(draftRaw, /^Subject: Re: Can we meet Tuesday to plan launch\?$/m);
  assert.ok(draftRaw.includes("Tuesday at 10:00 works for me"));

  // Quantitative gate outcome: exactly 1 draft POST, 0 send calls anywhere.
  assert.equal(calls.filter((c) => c.method === "POST" && c.url.endsWith("/drafts")).length, 1);
  assert.equal(sendCalls, 0, "email.send was NOT called without approval");
  assert.equal(calls.filter((c) => c.url.includes("/send")).length, 0);
  assert.deepEqual(audit.map((a) => a.action),
    ["email.search", "email.read", "email.read", "email.read", "email.read", "email.draft"]);
  assert.ok(audit.every((a) => a.approvalRequired === false), "no audited action required approval");
  assert.ok(!JSON.stringify(audit).includes("Tuesday at 10:00 works"), "audit carries no draft body");
});

/* ─────────────────────────── task 4: schedule + remind ─────────────────────────── */

test("task 4 schedule+remind: create -> due enqueue exactly once -> reminder fires once, survives disk reload", () => {
  const ws = "task-suite-sched";
  const t0 = 1_800_000_000_000;
  const reloadSchedules = () => d.normalizeSchedulerStore(JSON.parse(fs.readFileSync(d.SCHEDULER_FILE, "utf8")), t0);
  const reloadGoals = () => d.normalizeGoalsStore(JSON.parse(fs.readFileSync(d.GOALS_FILE, "utf8")), t0);

  const schedule = d.createRunSchedule(ws, {
    prompt: "Review the fixture report", name: "fixture-review", everyMinutes: 60,
  }, t0);
  assert.match(schedule.id, /^s-[a-z0-9]+$/);
  assert.equal(schedule.nextRunAt, t0 + 60 * 60_000);
  assert.equal(schedule.enabled, true);

  // Survives reload from disk before anything fires.
  let store = reloadSchedules();
  assert.equal(store.schedules.filter((s) => s.workspaceId === ws).length, 1);
  assert.equal(store.schedules.find((s) => s.id === schedule.id).nextRunAt, t0 + 3_600_000);

  // Firing is exactly-once at the persisting API: run-now enqueues once, the
  // second run-now dedupes against the active item.
  const first = d.runScheduleNow(ws, schedule.id, t0 + 1_000);
  assert.equal(first.enqueued, true);
  assert.equal(first.item.status, "queued");
  assert.equal(first.item.scheduleId, schedule.id);
  const second = d.runScheduleNow(ws, schedule.id, t0 + 2_000);
  assert.equal(second.enqueued, false, "second run-now does not stack a duplicate");
  assert.equal(second.active.id, first.item.id);

  store = reloadSchedules();
  const queued = store.queue.filter((q) => q.scheduleId === schedule.id);
  assert.equal(queued.length, 1, "exactly one queued item after two run-now calls");
  assert.equal(queued[0].status, "queued");

  const claimed = d.claimNextQueueItem(store, ws, t0 + 3_000);
  assert.equal(claimed.id, first.item.id);
  assert.equal(claimed.status, "running");
  assert.equal(claimed.attempts, 1);
  assert.equal(d.claimNextQueueItem(store, ws, t0 + 3_001), null, "a claimed item cannot be claimed twice");
  const finished = d.finishQueueItem(store, claimed.id, { status: "done", runId: "fixture-run-1" }, t0 + 4_000);
  assert.equal(finished.status, "done");
  const schedAfter = store.schedules.find((s) => s.id === schedule.id);
  assert.equal(schedAfter.lastRunId, "fixture-run-1");
  assert.equal(schedAfter.lastStatus, "done");
  assert.equal(schedAfter.history.length, 1);

  // Reminder lifecycle on the same workspace, persisted to goals.json.
  const reminder = d.createReminder(ws, { title: "Review fixture report", detail: "Fixture detail", dueAt: t0 + 5_000 }, t0);
  assert.equal(reminder.status, "pending");
  assert.equal(reminder.deliveries, 0);
  assert.equal(reloadGoals().reminders.filter((r) => r.workspaceId === ws).length, 1, "reminder persisted to disk");

  assert.equal(d.goalsTick(t0 + 4_999).filter((r) => r.workspaceId === ws).length, 0, "not due yet");
  const fired = d.goalsTick(t0 + 5_000).filter((r) => r.workspaceId === ws);
  assert.equal(fired.length, 1, "reminder fires exactly once when due");
  assert.equal(fired[0].id, reminder.id);
  assert.equal(d.goalsTick(t0 + 6_000).filter((r) => r.workspaceId === ws).length, 0, "no refire on the next tick");

  const snap = d.goalsSnapshot(reloadGoals(), ws, t0 + 6_000);
  const saved = snap.reminders.find((r) => r.id === reminder.id);
  assert.equal(saved.status, "delivered");
  assert.equal(saved.deliveries, 1);
  assert.equal(saved.deliveredAt, t0 + 5_000);

  // Cleanup: leave no schedule/reminder for this workspace behind.
  d.deleteReminder(ws, reminder.id);
  d.deleteRunSchedule(ws, schedule.id);
  assert.equal(reloadGoals().reminders.filter((r) => r.workspaceId === ws).length, 0);
  assert.equal(reloadSchedules().schedules.filter((s) => s.workspaceId === ws).length, 0);
});

/* ─────────────────────────── task 5: file organize ─────────────────────────── */

test("task 5 file organize: messy tmp dir -> plan via real listWorkspaceFiles/fileKind -> apply, no data loss", () => {
  // SEAM: Winkit exports no organize command. The plan/apply below is harness
  // glue, but the inventory, kind classification, path validation and blocked
  // -name policy are Winkit's real exported file modules.
  const root = path.join(tmp("winkit-task-organize-"), "workspace");
  const spec = {
    "report.md": "# Report\nroot report\n",
    "notes.txt": "notes root\n",
    "data.csv": "a,b\n1,2\n",
    "photo.png": "PNG-FIXTURE-BYTES",
    "script.mjs": "export const x = 1;\n",
    "archive.zip": "PK-fixture-bytes",
    README: "plain readme no ext\n",
    "sub/report.md": "# Report\nnested report\n",
  };
  for (const [rel, content] of Object.entries(spec)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  }
  fs.writeFileSync(path.join(root, ".env"), "FIXTURE_SECRET_SHOULD_STAY=1\n");
  fs.mkdirSync(path.join(root, "node_modules", "pkg"), { recursive: true });
  fs.writeFileSync(path.join(root, "node_modules", "pkg", "index.js"), "noise\n");

  const KIND_DIR = { markdown: "docs", text: "files", image: "images", code: "code", other: "misc" };
  const DEST_DIRS = new Set(Object.values(KIND_DIR));
  const organizePlan = () => {
    const { files } = d.listWorkspaceFiles(root);
    const pending = files
      .filter((f) => !DEST_DIRS.has(f.path.split("/")[0]))
      .sort((a, b) => a.path.localeCompare(b.path));
    const used = new Set();
    return pending.map((f) => {
      const dir = KIND_DIR[f.kind];
      let name = f.name;
      let n = 2;
      while (used.has(dir + "/" + name)) name = f.name.replace(/(\.[^.]+)?$/, "-" + n++ + "$1");
      used.add(dir + "/" + name);
      return { from: f.path, to: dir + "/" + name, kind: f.kind };
    });
  };

  const before = d.listWorkspaceFiles(root);
  assert.equal(before.truncated, false);
  assert.equal(before.files.length, 8, "inventory lists the 8 deliverables (not .env, not node_modules)");
  assert.ok(!before.files.some((f) => f.path.includes(".env") || f.path.includes("node_modules")));
  const kindCounts = {};
  for (const f of before.files) kindCounts[f.kind] = (kindCounts[f.kind] || 0) + 1;
  assert.deepEqual(kindCounts, { markdown: 2, text: 2, image: 1, code: 1, other: 2 });
  const contentsBefore = new Set(Object.values(spec));

  const plan = organizePlan();
  assert.equal(plan.length, 8, "plan moves all 8 messy files");
  assert.deepEqual(plan.map((p) => p.to).sort(), [
    "code/script.mjs", "docs/report-2.md", "docs/report.md", "files/data.csv",
    "files/notes.txt", "images/photo.png", "misc/README", "misc/archive.zip",
  ].sort());

  for (const step of plan) {
    // Source validated by the real workspace-file resolver before any move.
    assert.equal(d.resolveWorkspaceFile(root, step.from).rel, step.from);
    const destAbs = path.join(root, step.to);
    assert.equal(fs.existsSync(destAbs), false, "no pre-existing destination clobbered: " + step.to);
    fs.mkdirSync(path.dirname(destAbs), { recursive: true });
    fs.renameSync(path.join(root, step.from), destAbs);
  }

  const after = d.listWorkspaceFiles(root);
  assert.equal(after.files.length, 8, "same 8 files after organizing");
  assert.deepEqual(after.files.map((f) => f.path).sort(), plan.map((p) => p.to).sort());
  const layout = {};
  for (const f of after.files) layout[f.path.split("/")[0]] = (layout[f.path.split("/")[0]] || 0) + 1;
  assert.deepEqual(layout, { docs: 2, files: 2, images: 1, code: 1, misc: 2 });

  // No data loss: the exact content multiset is preserved, collisions keep
  // their distinct bodies, and each destination resolves via the real seam.
  const contentsAfter = after.files.map((f) => fs.readFileSync(path.join(root, f.path), "utf8")).sort();
  assert.deepEqual(contentsAfter, [...contentsBefore].sort());
  assert.equal(fs.readFileSync(path.join(root, "docs/report.md"), "utf8"), spec["report.md"]);
  assert.equal(fs.readFileSync(path.join(root, "docs/report-2.md"), "utf8"), spec["sub/report.md"]);
  for (const f of after.files) {
    const resolved = d.resolveWorkspaceFile(root, f.path);
    assert.equal(resolved.rel, f.path);
    assert.equal(d.fileKind(f.name), f.kind);
  }
  assert.ok(after.files.every((f) => f.path.includes("/")), "no deliverable left at the top level");

  // Blocked secret file is untouched and never listed.
  assert.equal(d.isBlockedFileName(".env"), true);
  assert.equal(fs.readFileSync(path.join(root, ".env"), "utf8"), "FIXTURE_SECRET_SHOULD_STAY=1\n");

  // Idempotent: a second plan over the organized tree moves nothing.
  assert.equal(organizePlan().length, 0);
  assert.equal(d.listWorkspaceFiles(root).files.length, 8);
});
