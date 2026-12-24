import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { tmp, freePort } from "./helpers.mjs";
import { PrLoopStore, PrLoopError } from "../daemon/runs/pr-loop.mjs";

function fakeDeps({ queue = "done", approved = true, failAt = null } = {}) {
  const calls = [];
  return {
    calls,
    exec: async (cmd, args, opts) => {
      calls.push([cmd, ...args].join(" "));
      const line = [cmd, ...args].join(" ");
      if (failAt && line.includes(failAt)) throw new Error("boom at " + failAt);
      if (line.includes("pr create")) return { stdout: "https://github.com/acme/widgets/pull/7\n" };
      if (line.includes("pr checks")) return { stdout: JSON.stringify([{ name: "verify", state: "SUCCESS" }]) };
      if (line.includes("status --porcelain")) return { stdout: " M file.js\n" };
      return { stdout: "" };
    },
    enqueue: async (prompt) => { calls.push("enqueue:" + prompt.slice(0, 40)); return { id: "q-1" }; },
    queueStatus: async () => queue,
    approvalApproved: async () => approved,
  };
}

test("pr-loop: clone->branch->change->approval->PR->CI done, no push before approval", async () => {
  const dir = tmp("winkit-prloop-");
  const store = new PrLoopStore(path.join(dir, "pr-loop.json"), path.join(dir, "work"));
  const job = store.create({ workspaceId: "default", repo: "acme/widgets", base: "main", task: "Fix the widget" });
  assert.equal(job.status, "created");
  assert.match(job.branch, /^winkit\//);

  const deps = fakeDeps({ approved: false });
  let out = await store.advance(job.id, deps);
  assert.equal(out.status, "changing");
  assert.ok(deps.calls.some((c) => c.includes("clone")));
  assert.ok(deps.calls.some((c) => c.includes("checkout -b")));
  assert.ok(deps.calls.some((c) => c.startsWith("enqueue:")));

  out = await store.advance(job.id, deps); // queue done, not approved
  assert.equal(out.status, "awaiting_approval");
  assert.equal(deps.calls.some((c) => c.includes("push")), false, "no push before approval");

  const deps2 = fakeDeps({ approved: true });
  out = await store.advance(job.id, deps2);
  assert.equal(out.status, "ci_pending");
  assert.equal(out.prUrl, "https://github.com/acme/widgets/pull/7");
  assert.ok(deps2.calls.some((c) => c.includes("push")));
  assert.ok(deps2.calls.some((c) => c.includes("pr create")));

  out = await store.advance(job.id, deps2);
  assert.equal(out.status, "done");
  assert.equal(out.ci.state, "pass");
  // Terminal: advancing again does nothing (exactly-once).
  const before = deps2.calls.length;
  out = await store.advance(job.id, deps2);
  assert.equal(out.status, "done");
  assert.equal(deps2.calls.length, before);
});

test("pr-loop: validation + ambiguous push failure is UNCERTAIN, never retried blindly", async () => {
  const dir = tmp("winkit-prloop-");
  const store = new PrLoopStore(path.join(dir, "pr-loop.json"), path.join(dir, "work"));
  assert.throws(() => store.create({ workspaceId: "default", repo: "not a repo", task: "x" }), PrLoopError);
  assert.throws(() => store.create({ workspaceId: "default", repo: "a/b", task: "" }), PrLoopError);
  assert.throws(() => store.create({ workspaceId: "default", repo: "a/b", task: "x", branch: "../evil" }), PrLoopError);
  const job = store.create({ workspaceId: "default", repo: "acme/widgets", task: "Fix" });
  await store.advance(job.id, fakeDeps());
  await store.advance(job.id, fakeDeps({ approved: false }));
  const out = await store.advance(job.id, fakeDeps({ failAt: "pr create" }));
  assert.equal(out.status, "uncertain");
  assert.match(out.error, /pr create|boom/);
  const again = await store.advance(job.id, fakeDeps());
  assert.equal(again.status, "uncertain", "uncertain never auto re-acts");
});

// ── HTTP wiring: create validates, unknown job 404, clone failure honest ──
const PORT = await freePort();
const BASE = "http://127.0.0.1:" + PORT;
const HOME = tmp("winkit-prloop-home-");
let child;
test.before(async () => {
  child = spawn(process.execPath, ["public/winkit.mjs", "http://localhost:3000", "--no-open"], {
    env: { ...process.env, WINKIT_HOME: HOME, WINKIT_PORT: String(PORT), WINKIT_NO_AUTO_DOCKER: "1", OPENROUTER_API_KEY: "", GROQ_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(BASE + "/ping")).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("daemon did not start");
});
test.after(() => child?.kill("SIGTERM"));

test("HTTP pr-loop: auth, validation, unknown 404", async () => {
  const token = fs.readFileSync(path.join(HOME, "token"), "utf8").trim();
  const auth = { authorization: "Bearer " + token, "content-type": "application/json" };
  assert.equal((await fetch(BASE + "/pr-loop")).status, 401);
  const bad = await fetch(BASE + "/pr-loop", { method: "POST", headers: auth, body: JSON.stringify({ repo: "nope", task: "x" }) });
  assert.equal(bad.status, 400);
  const missing = await fetch(BASE + "/pr-loop/pr-0000000000000000", { headers: auth });
  assert.equal(missing.status, 404);
  const list = await (await fetch(BASE + "/pr-loop", { headers: auth })).json();
  assert.deepEqual(list.jobs, []);
});
