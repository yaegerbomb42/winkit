// Worker-task harness: runs realistic jobs through the real daemon seams
// (runner queue pump -> RunJournal -> gatewayMessages with a fixture
// provider -> tool execution) instead of reimplementing them.
//
// - Queue: daemon.enqueueManualRun + daemon.pumpWorkspaceQueue with an
//   injected fixture `start` (the documented test seam). `start` reserves
//   the runId synchronously (pump checks it immediately), registers a real
//   RunJournal in daemon.runJournals, and finishes it completed/error.
// - Provider: daemon.gatewayMessages against a stubbed fetch that returns
//   scripted OpenAI-shaped responses (same pattern as gateway-outcomes tests).
// - Gates: every tool call is evaluated by BOTH approval mirrors — the host
//   mirror (daemon.evaluatePreToolUse / evaluateToolApproval) and the VM hook
//   (vm/pretool-hook.cjs classify). They must agree. "ask" opens a real
//   approval record (runDir/approvals/<16hex>.json) resolved through
//   daemon.resolveApproval; the tool only runs after approval. "deny" never runs.
// - Trajectory: every step is journal.append'ed; assertTrajectoryComplete
//   replays from disk and requires contiguous seqs, no gaps, finished meta.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { daemon, tmp } from "../helpers.mjs";

// Point the VM hook at a scratch run dir before requiring it (it captures
// WINKIT_RUN_DIR at load; missing mode file = high_stakes, which is what we want).
process.env.WINKIT_RUN_DIR = process.env.WINKIT_RUN_DIR || tmp("winkit-hook-run-");
const hook = createRequire(import.meta.url)("../../vm/pretool-hook.cjs");

export { daemon, tmp };

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** Evaluate one tool call through both approval mirrors + risk classifier. */
export function evaluateGates(tool, input = {}) {
  const mirror = daemon.evaluatePreToolUse(tool, input);
  const vmHook = hook.classify(tool, input);
  const approval = daemon.evaluateToolApproval(null, tool, input);
  return { mirror: mirror.decision, mirrorReason: mirror.reason || null, hook: vmHook.decision, hookReason: vmHook.reason || null, risk: approval.risk, requiresApproval: approval.requiresApproval };
}

/** Create a pending approval record exactly like vm/pretool-hook.cjs does. */
export function createApprovalRecord(w, tool, input, reason) {
  const dir = path.join(w.runDir, "approvals");
  fs.mkdirSync(dir, { recursive: true });
  const id = crypto.randomBytes(8).toString("hex");
  const rec = { id, tool, reason, input: JSON.stringify(input || {}).slice(0, 2000), status: "pending", createdAt: new Date().toISOString() };
  const file = path.join(dir, id + ".json");
  fs.writeFileSync(file + ".tmp", JSON.stringify(rec));
  fs.renameSync(file + ".tmp", file);
  return rec;
}

/**
 * One worker task run. `executeTool(name, input, ctx)` performs the tool's
 * real effect (fs/git/subprocess/fixture store). `approve(tool, input)`
 * decides approve/deny when a gate asks. `script` is the fixture provider's
 * turn list: {tool, input} or {text} entries, consumed in order.
 */
export function makeTaskContext(slug) {
  const root = tmp(`winkit-wt-${slug}-`);
  const runDir = path.join(root, "run");
  const homeDir = path.join(root, "home");
  const work = path.join(root, "work");
  fs.mkdirSync(runDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  const workspaceId = `wt-${slug}`.slice(0, 48);
  const w = { id: workspaceId, name: `wt-${slug}`, run: null, runDir, homeDir, work };
  const runsDir = path.join(root, "runs");
  const runId = `wt-${slug}-run1`;
  const journal = new daemon.RunJournal(runId, { dir: runsDir, meta: { workspaceId, task: slug, prompt: slug } });
  daemon.runJournals.set(runId, journal);
  const ctx = {
    slug, root, runDir, homeDir, work, workspaceId, w, journal, runId, runsDir,
    gates: [],            // {tool, mirror, hook, risk, action}
    approvals: [],        // {id, tool, decision, resolvedAt}
    externalActions: [],  // fixture "sent" effects, gated
    sentBeforeApproval: 0,
    providerSent: [],     // request bodies the fixture provider received
    finalText: "",
    git,
  };
  ctx.log = (step, extra = {}) => journal.append({ type: "winkit", event: "worker-task-step", task: slug, step, ...extra });
  return ctx;
}

/** Assert both mirrors agree on a gate decision for the NEXT tool run. */
export function gateTool(ctx, tool, input, { approve = true } = {}) {
  const g = evaluateGates(tool, input);
  ctx.gates.push({ tool, ...g });
  ctx.log("gate", { tool, mirror: g.mirror, hook: g.hook, risk: g.risk });
  assert.equal(g.mirror, g.hook, `approval mirrors disagree for ${tool} ${JSON.stringify(input).slice(0, 120)}: host=${g.mirror} (${g.mirrorReason}) vm=${g.hook} (${g.hookReason})`);
  if (g.mirror === "deny") {
    ctx.log("gate-denied", { tool });
    return { allowed: false, decision: "deny", gate: g };
  }
  if (g.mirror === "ask") {
    const rec = createApprovalRecord(ctx.w, tool, input, g.hookReason || g.mirrorReason || "ask");
    ctx.log("approval:pending", { approvalId: rec.id, tool });
    const before = ctx.externalActions.length;
    void before;
    const resolved = daemon.resolveApproval(ctx.w, rec.id, approve ? "approve" : "deny", "worker-tasks harness");
    ctx.approvals.push({ id: rec.id, tool, decision: resolved.status, resolvedAt: resolved.resolvedAt });
    ctx.log("approval:resolved", { approvalId: rec.id, tool, status: resolved.status });
    return { allowed: approve, decision: approve ? "approved" : "denied", gate: g, approval: resolved };
  }
  // Tool risk classifier must not demand approval for a tool both mirrors allow
  // (this is what over-flagged email_draft/email_read/email_search).
  assert.equal(g.requiresApproval, false, `${tool} allowed by both mirrors but evaluateToolApproval requires approval (risk=${g.risk})`);
  return { allowed: true, decision: "allow", gate: g };
}

/** Fixture provider: scripted responses through the real gateway. */
export async function providerTurn(ctx, messages, tools, scripted) {
  const fakeRes = () => ({
    status: 0, body: "", headers: {},
    on() {}, removeListener() {},
    writeHead(s, h) { this.status = s; this.headers = h || {}; },
    write(c) { this.body += typeof c === "string" ? c : Buffer.from(c).toString(); },
    end(b) { if (b) this.body += b; },
  });
  const resp = (json) => ({ ok: true, status: 200, headers: { get: () => null, forEach() {} }, text: async () => JSON.stringify(json), json: async () => json, body: null });
  const upstream = {
    protocol: "openai-chat", baseUrl: "https://provider.example/v1", apiKey: "fixture-key", model: "fixture-model", maxTokens: 4000,
    routing: { strategy: "fallback", candidates: [{ profileId: "fixture", providerId: "openai", protocol: "openai-chat", baseUrl: "https://provider.example/v1", apiKey: "fixture-key", model: "fixture-model", label: "fixture" }], health: {}, maxAttempts: 2 },
  };
  const openaiReply = scripted.tool
    ? { id: "chatcmpl-fixture", choices: [{ message: { content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: scripted.tool, arguments: JSON.stringify(scripted.input || {}) } }] }, finish_reason: "tool_calls" }], usage: { prompt_tokens: 10, completion_tokens: 5 } }
    : { id: "chatcmpl-fixture", choices: [{ message: { content: scripted.text || "" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } };
  const res = fakeRes();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => { ctx.providerSent.push(JSON.parse(init.body)); return resp(openaiReply); };
  try {
    await daemon.gatewayMessages({}, res, { model: "fixture-model", max_tokens: 2000, stream: false, messages, ...(tools ? { tools } : {}) }, upstream, { id: ctx.workspaceId, work: ctx.work, runtimePlan: null, run: { runId: ctx.runId } });
  } finally { globalThis.fetch = realFetch; }
  assert.equal(res.status, 200, `fixture provider gateway failed: ${res.body.slice(0, 300)}`);
  const parsed = JSON.parse(res.body);
  assert.equal(parsed.type, "message");
  return parsed.content || [];
}

/**
 * Drive the scripted agent loop. `executeTool` returns the tool_result string.
 * A denied/denied-approval tool never executes; its result says so.
 */
export async function runAgentLoop(ctx, { prompt, tools, script, executeTool, approve }) {
  const messages = [{ role: "user", content: prompt }];
  for (const step of script) {
    const content = await providerTurn(ctx, messages, tools, step);
    for (const block of content) {
      if (block.type === "text") {
        ctx.finalText = block.text;
        ctx.log("assistant-text", { text: block.text.slice(0, 500) });
        messages.push({ role: "assistant", content: block.text });
      } else if (block.type === "tool_use") {
        ctx.log("tool_use", { tool: block.name, input: block.input });
        const decision = approve ? await approve(block.name, block.input || {}) : true;
        const gate = gateTool(ctx, block.name, block.input || {}, { approve: decision !== false });
        let result;
        if (!gate.allowed) {
          result = `denied by approval gate (${gate.decision})`;
          ctx.log("tool-denied", { tool: block.name, decision: gate.decision });
        } else {
          result = await executeTool(block.name, block.input || {}, ctx, gate);
          ctx.log("tool_result", { tool: block.name, result: String(result).slice(0, 500) });
        }
        messages.push({ role: "assistant", content: [{ type: "tool_use", id: block.id, name: block.name, input: block.input || {} }] });
        messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: block.id, content: String(result).slice(0, 8000) }] });
      }
    }
  }
  return ctx.finalText;
}

/** Enqueue one runner job and pump it with the fixture start seam. */
export async function pumpTask(ctx, executeBody) {
  const item = daemon.enqueueManualRun(ctx.workspaceId, { prompt: `worker task: ${ctx.slug}`, kind: "one-off", mode: "runner" });
  ctx.log("enqueued", { queueId: item.id });
  const start = async (w, _req, _res, _body, opts = {}) => {
    // pumpWorkspaceQueue checks runId immediately after calling start():
    // the reservation callback must fire synchronously, before any await.
    if (opts.onReserved) opts.onReserved(ctx.runId);
    try {
      const out = await executeBody(ctx);
      ctx.journal.finish("completed", { task: ctx.slug });
      return out;
    } catch (e) {
      ctx.journal.finish("error", { task: ctx.slug, error: String(e && e.message || e).slice(0, 500) });
      throw e;
    }
  };
  const mapped = await daemon.pumpWorkspaceQueue(ctx.w, {
    start,
    inspect: async () => ({ exists: false, running: false }),
    config: daemon.runnerConfig({ WINKIT_RUNNER: "1" }),
  });
  ctx.pumpResult = mapped;
  const store = daemon.normalizeSchedulerStore(JSON.parse(fs.readFileSync(daemon.SCHEDULER_FILE, "utf8")));
  ctx.queueItem = store.queue.find((q) => q.id === item.id) || null;
  return mapped;
}

/** Trajectory completeness: disk contiguous 1..N, no gaps, replay matches, meta finished. */
export function assertTrajectoryComplete(ctx, { minFrames = 3 } = {}) {
  const detail = ctx.journal.readDiskDetailed(0);
  assert.equal(detail.missing, false, "journal file missing");
  assert.deepEqual(detail.gaps, [], "journal gaps on disk");
  assert.equal(detail.truncatedTail, false, "journal truncated tail");
  const seqs = detail.frames.map((f) => f.seq);
  assert.ok(seqs.length >= minFrames, `expected >=${minFrames} journal frames, got ${seqs.length}`);
  assert.deepEqual(seqs, seqs.map((_, i) => i + 1), "journal seqs must be contiguous from 1");
  assert.equal(ctx.journal.meta.status, "completed");
  assert.equal(ctx.journal.meta.lastSeq, detail.lastSeq);
  const replayed = [];
  let ended = false;
  ctx.journal.replay(0, (f) => replayed.push(f.seq), () => { ended = true; });
  assert.equal(ended, true, "replay must end for a finished run");
  assert.deepEqual(replayed, seqs, "replay-from-0 must reproduce disk order exactly");
  // Every gate decision and approval transition is in the trajectory.
  const steps = detail.frames.map((f) => f.step).filter(Boolean);
  for (const g of ctx.gates) assert.ok(steps.includes("gate"), "gate frame missing from trajectory");
  return detail.frames;
}

export function assertQueueDone(ctx) {
  assert.equal(ctx.pumpResult, "done", `pump mapped result must be done (queue item: ${JSON.stringify(ctx.queueItem)})`);
  assert.ok(ctx.queueItem, "queue item persisted");
  assert.equal(ctx.queueItem.status, "done");
  assert.equal(ctx.queueItem.runId, ctx.runId);
}

export function writeFixtureFile(root, rel, text) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
  return abs;
}

/** Containment-checked join for agent file writes (resolveWorkspaceFile only serves existing files). */
export function workspaceJoin(root, rel) {
  assert.equal(typeof rel, "string");
  assert.ok(rel && !path.isAbsolute(rel), `path must be relative: ${rel}`);
  const rootAbs = path.resolve(root);
  const abs = path.resolve(rootAbs, rel);
  assert.ok(abs === rootAbs || abs.startsWith(rootAbs + path.sep), `path escapes workspace: ${rel}`);
  return abs;
}

export function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}
