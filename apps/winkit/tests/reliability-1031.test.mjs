import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { daemon, tmp } from "./helpers.mjs";

const { RunJournal, compactCanonicalRequest, tokenPreflightCompact, finishQueueItem } = daemon;

test("compaction: many medium blocks still reach the cap (second pass)", () => {
  const messages = [{ role: "user", content: [{ type: "text", text: "long task" }] }];
  for (let i = 0; i < 200; i++) {
    messages.push({ role: "assistant", content: [{ type: "tool_use", id: "t" + i, name: "Read", input: { path: "src/f" + i + ".ts" } }] });
    // 1199 chars: under the 1200 first-pass tool_result threshold.
    messages.push({ role: "user", content: [{ type: "tool_result", toolUseId: "t" + i, text: "x".repeat(1199), images: [], isError: false }] });
  }
  messages.push({ role: "user", content: [{ type: "text", text: "latest ask" }] });
  const req = { model: "gpt-4o", system: "You are Winkit.", messages, tools: [] };
  const out = compactCanonicalRequest(req, { budget: 32000, threshold: 1 });
  assert.equal(out.compacted, true);
  assert.ok(out.after <= out.target, `after ${out.after} > target ${out.target}`);
  // Pairing preserved: no block dropped, recent ask intact.
  assert.equal(out.req.messages.length, messages.length);
  assert.equal(out.req.messages.at(-1).content[0].text, "latest ask");
  const pre = tokenPreflightCompact(req, { env: {} });
  assert.equal(pre.preflight.overCap, false, `preflight after=${pre.after} cap=${pre.preflight.cap}`);
});

test("journal: append after finish is refused, run:finished stays last", () => {
  const dir = tmp("winkit-journal-");
  const j = new RunJournal("run-rel1031a", { dir });
  j.append({ type: "assistant", text: "hi" });
  j.finish("completed", { exitCode: 0 });
  assert.equal(j.append({ type: "assistant", text: "late" }), null);
  const lines = fs.readFileSync(path.join(dir, "run-rel1031a.ndjson"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.at(-1).event, "run:finished");
  assert.equal(lines.length, 2);
});

test("journal: replay cursor ahead emits gap and live frames still flow", () => {
  const dir = tmp("winkit-journal-");
  const j = new RunJournal("run-rel1031b", { dir });
  j.append({ type: "assistant", text: "one" });
  const got = [];
  const off = j.replay(999, (f) => got.push(f), () => {});
  assert.equal(got[0].event, "journal-gap");
  assert.equal(got[0].cursorAhead, true);
  assert.equal(got[0].headSeq, 1);
  j.append({ type: "assistant", text: "two" });
  assert.equal(got.at(-1).text, "two");
  off();
});

test("queue: terminal status is absorbing (cancel cannot flip to done)", () => {
  const store = {
    schedules: [{ id: "s1", lastStatus: "stopped" }],
    queue: [{ id: "q1", workspaceId: "default", status: "stopped", scheduleId: "s1", finishedAt: 100, runId: "r1" }],
  };
  const item = finishQueueItem(store, "q1", { status: "done", runId: "r1" }, 200);
  assert.equal(item.status, "stopped");
  assert.equal(item.finishedAt, 100);
  assert.equal(store.schedules[0].lastStatus, "stopped");
});

test("probe: vaulted profile secret is pinned to its saved endpoint", async () => {
  process.env.WINKIT_HOME = tmp("winkit-probe-pin-");
  delete process.env.DATABASE_URL;
  delete process.env.WINKIT_REQUIRE_LOGIN;
  const profiles = await import("../src/lib/server/profiles.ts");
  const { ownerFor } = await import("../src/lib/server/auth.ts");
  const owner = ownerFor(null);
  const saved = profiles.upsertProfile(owner, {
    label: "pin-test", providerId: "custom", protocol: "openai-chat", authScheme: "bearer",
    baseUrl: "https://api.example.com/v1", model: "m1", apiKey: "fake-vaulted-key-1031",
  });
  const route = await import("../src/app/api/providers/probe/route.ts");
  const post = (body) => route.POST(new Request("http://127.0.0.1:3000/api/providers/probe", {
    method: "POST",
    headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
  // Foreign baseUrl + profileId: refused before any fetch can carry the key.
  const evil = await post({ profileId: saved.id, baseUrl: "https://attacker.example/v1" });
  assert.equal(evil.status, 400);
  // authScheme downgrade to query (key in URL/logs) also refused.
  const query = await post({ profileId: saved.id, authScheme: "query" });
  assert.equal(query.status, 400);
  // Matching target passes the pin check (probe:false avoids network).
  const ok = await post({ profileId: saved.id, baseUrl: "https://api.example.com/v1/", probe: false });
  assert.equal(ok.status, 200);
  const okBody = await ok.json();
  assert.equal(JSON.stringify(okBody).includes("fake-vaulted-key-1031"), false);
});

test("compaction audit fix: small blocks shrink (never grow), cap reached, task intact", () => {
  for (const chars of [200, 150]) {
    const messages = [{ role: "user", content: [{ type: "text", text: "TASK: " + "a".repeat(500) + " END-OF-TASK" }] }];
    for (let i = 0; i < 1000; i++) {
      messages.push({ role: "user", content: [{ type: "tool_result", toolUseId: "t" + i, text: "x".repeat(chars), images: [] }] });
    }
    messages.push({ role: "user", content: [{ type: "text", text: "latest" }] });
    const out = compactCanonicalRequest({ system: "s", tools: [], messages }, { budget: 32000, threshold: 1 });
    assert.ok(out.after < out.before, `${chars}: after ${out.after} !< before ${out.before}`);
    assert.ok(out.after <= out.target, `${chars}: after ${out.after} > target ${out.target}`);
    assert.ok(out.req.messages[0].content[0].text.includes("END-OF-TASK"), "first task instruction intact");
  }
});

test("queue audit fix: absorbing terminal still syncs schedule bookkeeping", () => {
  const store = {
    queue: [{ id: "q9", workspaceId: "w", scheduleId: "s9", status: "stopped", runId: "r9", finishedAt: 500 }],
    schedules: [{ id: "s9", lastStatus: "done", lastRunId: "old", lastRunAt: 100 }],
  };
  const item = finishQueueItem(store, "q9", { status: "done", runId: "r9" }, 600);
  assert.equal(item.status, "stopped"); // absorbing: cancel never flips to done
  assert.equal(store.schedules[0].lastStatus, "stopped");
  assert.equal(store.schedules[0].lastRunId, "r9");
});
