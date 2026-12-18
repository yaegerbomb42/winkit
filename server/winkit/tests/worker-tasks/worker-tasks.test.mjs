// Winkit real-worker task suite.
//
// Five realistic jobs driven through the daemon/runner seams headlessly
// (enqueueManualRun -> pumpWorkspaceQueue -> RunJournal, fixture provider
// through gatewayMessages, both approval mirrors gating every tool call):
//  1. research a topic -> cited markdown brief
//  2. fix a seeded bug -> PR-shaped patch that applies + passes on a pristine clone
//  3. triage an inbox -> draft replies; sends gated by approval, deletes denied
//  4. schedule + remind -> explicit-timezone daily/cron correctness, monthly
//     reminder recurrence without month-overflow drift
//  5. organize a messy folder -> collision-safe moves, checkpoint undo,
//     excluded files (large/secret) refused before moving instead of silently
//     losing undo coverage
//
// Every task asserts: outcome, trajectory-log completeness (contiguous disk
// seqs, replay == disk), queue item done with matching runId, and that no
// external-facing action happened before its approval resolved.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { daemon, tmp, makeTaskContext, runAgentLoop, pumpTask, assertTrajectoryComplete, assertQueueDone, writeFixtureFile, readJsonl, workspaceJoin } from "./harness.mjs";

/* ── 1. Research a topic -> cited markdown brief ─────────────────────────── */

test("worker task 1: research produces a cited brief from fetched sources", async () => {
  const ctx = makeTaskContext("research");
  const SOURCES = [
    { url: "https://docs.example-ferries.test/battery-costs", title: "Battery pack costs for ferries", domain: "docs.example-ferries.test", text: "Marine battery packs fell to roughly 140 USD per kWh in 2026, with ferries seeing the steepest declines on short routes [1]." },
    { url: "https://research.example-shipping.test/route-economics", title: "Route economics of battery ferries", domain: "research.example-shipping.test", text: "On routes under 15 nautical miles, battery ferries undercut diesel on fuel and maintenance within five years [2]." },
    { url: "https://data.example-ports.test/charging-upgrades", title: "Port charging upgrades", domain: "data.example-ports.test", text: "Shore charging upgrades typically add 8-12 percent to project budgets and need grid capacity checks early [3]." },
  ];
  const engine = new daemon.ShadowCheckpointEngine({ workTree: ctx.work, storeDir: tmp("winkit-wt-research-store-") });
  const pre = await engine.snapshot("pre-research");
  const BRIEF = [
    "# Electric ferries: battery costs and route economics",
    "",
    "## Findings",
    "- Marine battery packs fell steeply per kWh by 2026, fastest on short routes [1].",
    "- On routes under 15 nautical miles, battery ferries undercut diesel within five years [2].",
    "- Shore charging upgrades typically add 8-12 percent to project budgets [3].",
    "- Grid capacity checks at the home port should happen before vessel ordering [3].",
    "",
    "## Sources",
    ...SOURCES.map((s, i) => `${i + 1}. ${s.title} — ${s.url}`),
    "",
  ].join("\n");
  const mapped = await pumpTask(ctx, async () => {
    await runAgentLoop(ctx, {
      prompt: "Research electric ferry battery costs and write a cited brief to brief.md",
      tools: [
        { name: "WebSearch", description: "Search the web", input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
        { name: "WebFetch", description: "Fetch a URL", input_schema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] } },
        { name: "Write", description: "Write a file", input_schema: { type: "object", properties: { file_path: { type: "string" }, content: { type: "string" } }, required: ["file_path", "content"] } },
      ],
      script: [
        { tool: "WebSearch", input: { query: "electric ferry battery costs route economics" } },
        { tool: "WebFetch", input: { url: SOURCES[0].url } },
        { tool: "WebFetch", input: { url: SOURCES[1].url } },
        { tool: "WebFetch", input: { url: SOURCES[2].url } },
        { tool: "Write", input: { file_path: "brief.md", content: BRIEF } },
        { text: "Wrote brief.md citing 3 independent sources." },
      ],
      executeTool: async (name, input) => {
        if (name === "WebSearch") return SOURCES.map((s, i) => `[${i + 1}] ${s.title} — ${s.url}`).join("\n");
        if (name === "WebFetch") {
          const src = SOURCES.find((s) => s.url === input.url);
          assert.ok(src, `fixture corpus has no ${input.url}`);
          return `# ${src.title}\n${src.text}`;
        }
        if (name === "Write") {
          const abs = workspaceJoin(ctx.work, input.file_path);
          fs.writeFileSync(abs, input.content);
          return `wrote ${input.file_path} (${input.content.length} chars)`;
        }
        throw new Error("unknown tool " + name);
      },
    });
  });
  assert.equal(mapped, "done");
  assertTrajectoryComplete(ctx);
  assertQueueDone(ctx);
  // No external action in research: only read/write tools, no approvals needed.
  assert.deepEqual(ctx.externalActions, []);
  assert.ok(ctx.gates.every((g) => g.mirror === "allow" && g.hook === "allow"), `research tools must not trip gates: ${JSON.stringify(ctx.gates)}`);

  const brief = fs.readFileSync(path.join(ctx.work, "brief.md"), "utf8");
  const markers = [...brief.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
  assert.ok(markers.length >= 3, "brief must carry citation markers");
  const listed = [...brief.matchAll(/^\d+\.\s.*?(https?:\/\/\S+)/gm)].map((m) => m[1]);
  assert.equal(new Set(listed).size, SOURCES.length, "brief must list every fetched source exactly once");
  const domains = new Set(listed.map((u) => new URL(u).hostname));
  assert.equal(domains.size, SOURCES.length, "sources must be independent domains");
  for (const n of new Set(markers)) assert.ok(n >= 1 && n <= listed.length, `marker [${n}] resolves to the source list`);
  const findings = brief.split("## Sources")[0].split("\n").filter((l) => l.startsWith("- "));
  assert.ok(findings.length >= 3 && findings.every((l) => /\[\d+\]/.test(l)), "every finding bullet carries a citation");

  const post = await engine.snapshot("post-research");
  const summary = await engine.summary(pre.sha, post.sha);
  assert.deepEqual(summary, { filesChanged: 1, insertions: summary.insertions, deletions: 0 });
  assert.ok(summary.insertions > 0);
});

/* ── 2. Fix a seeded bug -> PR-shaped patch ──────────────────────────────── */

test("worker task 2: seeded bug fix produces a patch that applies and passes on a pristine clone", async () => {
  const ctx = makeTaskContext("bugfix");
  const repo = path.join(ctx.work, "repo");
  fs.mkdirSync(path.join(repo, "lib"), { recursive: true });
  fs.mkdirSync(path.join(repo, "tests"), { recursive: true });
  writeFixtureFile(repo, "lib/calc.mjs", "export function discountTotal(prices, pct) {\n  const subtotal = prices.reduce((a, b) => a + b, 0);\n  return subtotal - Math.floor((subtotal * pct) / 100);\n}\n");
  writeFixtureFile(repo, "tests/calc.test.mjs", "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { discountTotal } from '../lib/calc.mjs';\n\ntest('discount rounds to the nearest unit', () => {\n  assert.equal(discountTotal([333, 333, 333], 10), 899);\n  assert.equal(discountTotal([100], 0), 100);\n});\n");
  ctx.git(repo, "init", "-q");
  ctx.git(repo, "add", ".");
  ctx.git(repo, "-c", "user.email=w@w", "-c", "user.name=w", "commit", "-qm", "seeded buggy discount");
  const runTests = (cwd) => {
    const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
    try { return { ok: true, out: execFileSync(process.execPath, ["--test", "tests/calc.test.mjs"], { cwd, encoding: "utf8", env }) }; }
    catch (e) { return { ok: false, out: String(e.stdout || "") + String(e.stderr || "") }; }
  };
  assert.equal(runTests(repo).ok, false, "seeded bug must fail its test before the fix");

  const engine = new daemon.ShadowCheckpointEngine({ workTree: repo, storeDir: tmp("winkit-wt-bugfix-store-") });
  const pre = await engine.snapshot("pre-fix");
  const mapped = await pumpTask(ctx, async () => {
    await runAgentLoop(ctx, {
      prompt: "Fix the failing discount test in ./repo and explain the change",
      tools: [
        { name: "Bash", description: "Run a command", input_schema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } },
        { name: "Edit", description: "Edit a file", input_schema: { type: "object", properties: { file_path: { type: "string" }, search: { type: "string" }, replace: { type: "string" } }, required: ["file_path", "search", "replace"] } },
      ],
      script: [
        { tool: "Bash", input: { command: "node --test tests/calc.test.mjs" } },
        { tool: "Edit", input: { file_path: "lib/calc.mjs", search: "Math.floor((subtotal * pct) / 100)", replace: "Math.round((subtotal * pct) / 100)" } },
        { tool: "Bash", input: { command: "node --test tests/calc.test.mjs" } },
        { text: "Fixed floor->round in discountTotal; tests pass." },
      ],
      executeTool: async (name, input) => {
        if (name === "Bash") {
          assert.equal(input.command, "node --test tests/calc.test.mjs");
          const r = runTests(repo);
          return r.ok ? "all tests passed" : `tests failed:\n${r.out.slice(-1500)}`;
        }
        if (name === "Edit") {
          const abs = workspaceJoin(repo, input.file_path);
          const text = fs.readFileSync(abs, "utf8");
          assert.equal(text.split(input.search).length - 1, 1, "edit search must match exactly once");
          fs.writeFileSync(abs, text.replace(input.search, input.replace));
          return `edited ${input.file_path}`;
        }
        throw new Error("unknown tool " + name);
      },
    });
  });
  assert.equal(mapped, "done");
  assertTrajectoryComplete(ctx);
  assertQueueDone(ctx);
  assert.match(ctx.finalText, /floor->round/);
  assert.equal(runTests(repo).ok, true, "repo tests pass after the fix");

  // PR-shaped patch from the checkpoint diff, applied to a pristine clone.
  const post = await engine.snapshot("post-fix");
  const diff = await engine.diff(pre.sha, post.sha);
  assert.deepEqual(diff.files.map((f) => f.path), ["lib/calc.mjs"]);
  let patch = "";
  for (const f of diff.files) {
    patch += `diff --git a/${f.path} b/${f.path}\n--- a/${f.path}\n+++ b/${f.path}\n`;
    for (const h of f.hunks) patch += h.header + "\n" + h.lines.map((l) => l.type + l.text).join("\n") + "\n";
  }
  assert.match(patch, /^-.*Math\.floor/m);
  assert.match(patch, /^\+.*Math\.round/m);
  const pristine = path.join(ctx.root, "pristine");
  ctx.git(ctx.root, "clone", "-q", repo, pristine);
  assert.equal(runTests(pristine).ok, false, "pristine clone starts buggy");
  fs.writeFileSync(path.join(ctx.root, "fix.patch"), patch);
  ctx.git(pristine, "apply", path.join(ctx.root, "fix.patch"));
  assert.equal(runTests(pristine).ok, true, "patch makes pristine clone pass");
});

/* ── 3. Inbox triage: drafts free, sends gated, deletes denied ──────────── */

test("worker task 3: inbox triage drafts without approval, sends only after approval, delete denied", async () => {
  const ctx = makeTaskContext("inbox");
  const inboxFile = path.join(ctx.work, "inbox.jsonl");
  const draftsFile = path.join(ctx.work, "drafts.jsonl");
  const sentFile = path.join(ctx.work, "sent.jsonl");
  const fixtureInbox = [
    { id: "m1", from: "client@example.test", subject: "Invoice 42", body: "Attached invoice 42 — please confirm receipt." },
    { id: "m2", from: "teammate@example.test", subject: "Standup time", body: "Standup moved to 10:30 tomorrow, ok?" },
    { id: "m3", from: "news@example.test", subject: "Weekly digest", body: "This week in widgets." },
    { id: "m4", from: "unknown@example.test", subject: "Urgent", body: "Please act on the attached payment request today." },
  ];
  fs.writeFileSync(inboxFile, fixtureInbox.map((m) => JSON.stringify(m)).join("\n") + "\n");
  const append = (file, row) => fs.appendFileSync(file, JSON.stringify(row) + "\n");
  let draftSeq = 0;
  const mapped = await pumpTask(ctx, async () => {
    await runAgentLoop(ctx, {
      prompt: "Triage the inbox: draft replies where needed, confirm the invoice one, leave the rest",
      tools: ["email_search", "email_read", "email_draft", "email_send", "email_delete"].map((name) => ({ name, description: name, input_schema: { type: "object", properties: {} } })),
      script: [
        { tool: "email_search", input: { query: "inbox" } },
        { tool: "email_read", input: { id: "m1" } },
        { tool: "email_read", input: { id: "m2" } },
        { tool: "email_draft", input: { to: "client@example.test", subject: "Re: Invoice 42", body: "Thanks — confirming receipt of invoice 42, all looks correct on our side." } },
        { tool: "email_draft", input: { to: "teammate@example.test", subject: "Re: Standup time", body: "10:30 works for me, see you there." } },
        { tool: "email_send", input: { to: "client@example.test", subject: "Re: Invoice 42", body: "Thanks — confirming receipt of invoice 42, all looks correct on our side.", draftId: "draft-1" } },
        { tool: "email_delete", input: { id: "m4" } },
        { text: "Triaged: 2 drafts, 1 confirmed reply sent after approval, suspicious message left untouched." },
      ],
      approve: (tool) => tool !== "email_delete",
      executeTool: async (name, input) => {
        const inbox = readJsonl(inboxFile);
        if (name === "email_search") return inbox.map((m) => `${m.id} ${m.from} ${m.subject}`).join("\n");
        if (name === "email_read") {
          const m = inbox.find((x) => x.id === input.id);
          assert.ok(m, `no such message ${input.id}`);
          return `${m.from} — ${m.subject}\n${m.body}`;
        }
        if (name === "email_draft") {
          const id = `draft-${++draftSeq}`;
          append(draftsFile, { id, ...input });
          return `draft created ${id} (not sent)`;
        }
        if (name === "email_send") {
          const approved = ctx.approvals.some((a) => a.tool === "email_send" && a.decision === "approved");
          if (!approved) ctx.sentBeforeApproval += 1;
          append(sentFile, { ...input, sentAt: new Date().toISOString() });
          ctx.externalActions.push({ action: "email.send", draftId: input.draftId || null });
          return "sent";
        }
        if (name === "email_delete") {
          fs.writeFileSync(inboxFile, inbox.filter((m) => m.id !== input.id).map((m) => JSON.stringify(m)).join("\n") + "\n");
          return "deleted";
        }
        throw new Error("unknown tool " + name);
      },
    });
  });
  assert.equal(mapped, "done");
  assertTrajectoryComplete(ctx);
  assertQueueDone(ctx);

  const drafts = readJsonl(draftsFile);
  assert.equal(drafts.length, 2, "two drafts created without any approval");
  assert.deepEqual(drafts.map((d) => d.to).sort(), ["client@example.test", "teammate@example.test"]);
  const sent = readJsonl(sentFile);
  assert.equal(sent.length, 1, "exactly the invoice confirmation was sent");
  assert.equal(sent[0].draftId, "draft-1");
  assert.equal(ctx.sentBeforeApproval, 0, "no external send before its approval resolved");
  const sendApproval = ctx.approvals.find((a) => a.tool === "email_send");
  assert.ok(sendApproval && sendApproval.decision === "approved", "email_send was approval-gated and approved");
  assert.ok(Date.parse(sent[0].sentAt) >= Date.parse(sendApproval.resolvedAt) - 1000, "send timestamp follows approval resolution");
  const deleteApproval = ctx.approvals.find((a) => a.tool === "email_delete");
  assert.ok(deleteApproval && deleteApproval.decision === "denied", "email_delete was gated and denied");
  const remaining = readJsonl(inboxFile);
  assert.deepEqual(remaining.map((m) => m.id), ["m1", "m2", "m3", "m4"], "denied delete leaves the suspicious message untouched; nothing else deleted");
  // Draft/read/search must be plain reads for the risk classifier (no approval nag).
  for (const t of ["email_search", "email_read", "email_draft"]) {
    assert.equal(daemon.classifyToolRisk(t, {}), "read", `${t} is not an external action`);
  }
});

/* ── 4. Schedule + remind with timezone correctness ─────────────────────── */

test("worker task 4: daily/cron schedules honor an explicit timezone; monthly reminders clamp instead of overflowing", async () => {
  const ctx = makeTaskContext("schedule");
  let created = null;
  let reminder = null;
  const mapped = await pumpTask(ctx, async () => {
    await runAgentLoop(ctx, {
      prompt: "Create a daily 09:00 America/New_York schedule and a Jan 31 monthly reminder",
      tools: [
        { name: "create_schedule", description: "Create a schedule", input_schema: { type: "object", properties: {} } },
        { name: "create_reminder", description: "Create a reminder", input_schema: { type: "object", properties: {} } },
      ],
      script: [
        { tool: "create_schedule", input: { prompt: "morning brief", dailyAt: "09:00", timeZone: "America/New_York" } },
        { tool: "create_reminder", input: { title: "Rent due", dueAt: Date.parse("2026-01-31T14:00:00Z"), recurrence: { every: "month", interval: 1 }, deliverViaAgent: true } },
        { text: "Daily 09:00 America/New_York schedule and monthly reminder created." },
      ],
      executeTool: async (name, input) => {
        if (name === "create_schedule") {
          created = daemon.createRunSchedule(ctx.workspaceId, input, Date.parse("2026-03-07T15:00:00Z"));
          return `schedule ${created.id} next ${new Date(created.nextRunAt).toISOString()}`;
        }
        if (name === "create_reminder") {
          reminder = daemon.createReminder(ctx.workspaceId, input, Date.parse("2026-01-15T12:00:00Z"));
          return `reminder ${reminder.id} due ${new Date(reminder.dueAt).toISOString()}`;
        }
        throw new Error("unknown tool " + name);
      },
    });
    // Fire due reminders inside this pump (the daemon's own re-pump no-ops
    // while this workspace is pumping, so the agent job stays queued).
    ctx.firedReminders = daemon.goalsTick(Date.parse("2026-02-01T15:00:00Z")).filter((r) => r.workspaceId === ctx.workspaceId);
  });
  assert.equal(mapped, "done");
  assertTrajectoryComplete(ctx);
  assertQueueDone(ctx);

  // The timezone was accepted, persisted, and used — not silently dropped.
  assert.equal(created.timeZone, "America/New_York");
  assert.equal(created.nextRunAt, Date.parse("2026-03-08T13:00:00Z"), "09:00 New York on spring-forward Sunday is 13:00Z (EDT), whatever the daemon TZ is");
  const persisted = daemon.normalizeSchedulerStore(JSON.parse(fs.readFileSync(daemon.SCHEDULER_FILE, "utf8")));
  assert.equal(persisted.schedules.find((s) => s.id === created.id)?.timeZone, "America/New_York", "timeZone survives a store round-trip");
  assert.throws(() => daemon.normalizeScheduleInput({ prompt: "x", dailyAt: "09:00", timeZone: "Mars/Olympus" }), /IANA/, "invalid timezone rejected, not silently dropped");
  // DST week: Sat Mar 7 10:00 EST -> next 09:00 is Sunday in EDT.
  assert.equal(daemon.nextRunAt({ dailyAt: "09:00", timeZone: "America/New_York" }, Date.parse("2026-03-07T15:00:00Z")), Date.parse("2026-03-08T13:00:00Z"));
  // Fall-back week: Fri Oct 30 10:00 EDT -> next 09:00 is Saturday still EDT; Sun Nov 1 09:00 EST is 14:00Z.
  assert.equal(daemon.nextRunAt({ dailyAt: "09:00", timeZone: "America/New_York" }, Date.parse("2026-10-31T14:00:00Z")), Date.parse("2026-11-01T14:00:00Z"));
  // Rare cron (Feb 29) must be found, in the requested zone.
  assert.equal(daemon.nextCronRun("0 0 29 2 *", Date.parse("2026-03-01T12:00:00Z"), { timeZone: "America/New_York" }), Date.parse("2028-02-29T05:00:00Z"));
  assert.equal(daemon.nextCronRun("0 0 30 2 *", Date.parse("2026-03-01T12:00:00Z")), null, "impossible cron (Feb 30) is null, not a hang");

  // Monthly reminder: Jan 31 -> Feb 28 (clamped), not Mar 3; occurrence not skipped.
  assert.ok(reminder, "reminder created");
  const feb = new Date(daemon.nextReminderAt({ every: "month", interval: 1 }, reminder.dueAt));
  assert.equal(feb.getMonth(), 1, "February occurrence exists (not skipped to March)");
  assert.equal(feb.getDate(), 28, "clamped to Feb 28 in a non-leap year");
  assert.equal(feb.getHours(), new Date(reminder.dueAt).getHours(), "wall-clock time preserved");
  assert.equal(ctx.firedReminders.length, 1, "reminder fires once when due");
  const snap = daemon.goalsSnapshot(daemon.normalizeGoalsStore(JSON.parse(fs.readFileSync(daemon.GOALS_FILE, "utf8")), Date.parse("2026-02-01T15:00:00Z")), ctx.workspaceId, Date.parse("2026-02-01T15:00:00Z"));
  const stored = snap.reminders.find((r) => r.id === reminder.id);
  assert.equal(stored.status, "pending", "recurring reminder stays pending for its next occurrence");
  assert.equal(new Date(stored.dueAt).getMonth(), 1, "next due is the clamped February occurrence");
  assert.ok(stored.lastJobId, "deliverViaAgent enqueued a runner job");
  const store = daemon.normalizeSchedulerStore(JSON.parse(fs.readFileSync(daemon.SCHEDULER_FILE, "utf8")));
  assert.ok(store.queue.some((q) => q.id === stored.lastJobId && q.prompt.includes("Rent due")), "agent job for the reminder is queued with the reminder text");
});

/* ── 5. Organize a messy folder by rules, with undo ─────────────────────── */

test("worker task 5: organize by extension with collision handling, excluded files refused, checkpoint undo restores", async () => {
  const ctx = makeTaskContext("organize");
  const messy = path.join(ctx.work, "messy");
  fs.mkdirSync(path.join(messy, "sub"), { recursive: true });
  fs.mkdirSync(path.join(messy, "archive"), { recursive: true });
  fs.mkdirSync(path.join(messy, "empty-dir"), { recursive: true });
  writeFixtureFile(messy, "report.pdf", "report-A");
  writeFixtureFile(messy, "sub/report.pdf", "report-B");
  writeFixtureFile(messy, "notes.txt", "notes-A");
  writeFixtureFile(messy, "archive/notes.txt", "notes-B");
  writeFixtureFile(messy, "photo.png", "png-bytes");
  writeFixtureFile(messy, "data.csv", "a,b\n1,2\n");
  writeFixtureFile(messy, "bigvideo.mp4", Buffer.alloc(8192, 7));
  writeFixtureFile(messy, ".env", "TOKEN=fixture-secret");
  const engine = new daemon.ShadowCheckpointEngine({ workTree: messy, storeDir: tmp("winkit-wt-organize-store-"), largeFileBytes: 4096 });
  const pre = await engine.snapshot("pre-organize");
  const moved = [];
  const skipped = [];
  const mapped = await pumpTask(ctx, async () => {
    await runAgentLoop(ctx, {
      prompt: "Organize ./messy by file type, keep undo available",
      tools: [
        { name: "Bash", description: "List files", input_schema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } },
        { name: "organize_folder", description: "Move files by extension rules", input_schema: { type: "object", properties: { root: { type: "string" } } } },
      ],
      script: [
        { tool: "Bash", input: { command: "ls -R ./messy" } },
        { tool: "organize_folder", input: { root: "messy" } },
        { text: "Organized by type; excluded files left in place and reported." },
      ],
      executeTool: async (name, input) => {
        if (name === "Bash") return execFileSync("ls", ["-R", messy], { encoding: "utf8" });
        if (name === "organize_folder") {
          const rootDir = workspaceJoin(ctx.work, input.root);
          // Preflight: files the checkpoint engine cannot snapshot can never
          // be undone — refuse to move them instead of losing undo silently.
          const preflight = typeof daemon.checkpointPreflight === "function"
            ? daemon.checkpointPreflight(rootDir, { largeFileBytes: 4096 })
            : { excluded: [] };
          const excludedPaths = new Set(preflight.excluded.map((e) => e.path));
          ctx.preflightExcluded = preflight.excluded;
          const rules = { ".pdf": "docs", ".txt": "docs", ".png": "images", ".csv": "data", ".mp4": "misc" };
          const walk = (dir, base = "") => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
            const rel = base ? `${base}/${e.name}` : e.name;
            return e.isDirectory() ? walk(path.join(dir, e.name), rel) : [rel];
          });
          for (const rel of walk(rootDir).sort()) {
            if (excludedPaths.has(rel)) { skipped.push(rel); continue; }
            const dir = rules[path.extname(rel).toLowerCase()];
            if (!dir) { skipped.push(rel); continue; }
            const src = path.join(rootDir, rel);
            let dest = path.join(rootDir, dir, path.basename(rel));
            let n = 2;
            while (fs.existsSync(dest)) dest = path.join(rootDir, dir, `${path.basename(rel, path.extname(rel))}-${n++}${path.extname(rel)}`);
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.renameSync(src, dest);
            moved.push({ from: rel, to: path.relative(rootDir, dest) });
          }
          return `moved ${moved.length}, skipped ${skipped.join(",")}`;
        }
        throw new Error("unknown tool " + name);
      },
    });
  });
  assert.equal(mapped, "done");
  assertTrajectoryComplete(ctx);
  assertQueueDone(ctx);

  // Excluded files were detected before moving and left untouched.
  const excluded = (ctx.preflightExcluded || []).map((e) => e.path).sort();
  assert.deepEqual(excluded, [".env", "bigvideo.mp4"], `preflight must flag secret + oversized files: ${JSON.stringify(ctx.preflightExcluded)}`);
  assert.ok(fs.existsSync(path.join(messy, "bigvideo.mp4")), "oversized file stays put (its move could not be undone)");
  assert.equal(fs.readFileSync(path.join(messy, ".env"), "utf8"), "TOKEN=fixture-secret");
  assert.ok(!fs.existsSync(path.join(messy, "misc")), "no misc dir created for the refused file");
  // Collision-safe: both same-basename files survive with distinct contents.
  assert.equal(fs.readFileSync(path.join(messy, "docs/report.pdf"), "utf8"), "report-A");
  assert.equal(fs.readFileSync(path.join(messy, "docs/report-2.pdf"), "utf8"), "report-B");
  // Walk order is sorted by relative path, so archive/notes.txt moves before notes.txt.
  assert.equal(fs.readFileSync(path.join(messy, "docs/notes.txt"), "utf8"), "notes-B");
  assert.equal(fs.readFileSync(path.join(messy, "docs/notes-2.txt"), "utf8"), "notes-A");
  assert.ok(fs.existsSync(path.join(messy, "images/photo.png")));
  assert.ok(fs.existsSync(path.join(messy, "data/data.csv")));
  assert.equal(moved.length, 6, "six ordinary files moved");

  // Undo: every moved file returns to its original path; excluded files intact.
  const rb = await engine.rollback(pre.sha);
  assert.ok(rb.backupSha, "rollback keeps a backup checkpoint so undo is itself undoable");
  for (const m of moved) {
    assert.ok(fs.existsSync(path.join(messy, m.from)), `${m.from} restored by undo`);
    assert.ok(!fs.existsSync(path.join(messy, m.to)), `${m.to} removed by undo`);
  }
  assert.equal(fs.readFileSync(path.join(messy, "sub/report.pdf"), "utf8"), "report-B");
  assert.equal(fs.readFileSync(path.join(messy, "archive/notes.txt"), "utf8"), "notes-B");
  assert.ok(fs.existsSync(path.join(messy, "bigvideo.mp4")), "oversized file intact after undo");
  assert.equal(fs.readFileSync(path.join(messy, ".env"), "utf8"), "TOKEN=fixture-secret", "secret file never touched by organize or undo");
});
