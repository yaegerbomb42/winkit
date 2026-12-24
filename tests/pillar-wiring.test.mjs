// Pillar wiring: live call sites for pillars 1-3 (flag-gated hooks).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp, daemon } from "./helpers.mjs";
import { HonestyLedger, QuotaPacer, ActiveClock } from "../daemon/runs/pillar1.mjs";
import { sliceRequestToolResults, compileSessionContext,
  providerPacingRates, classifyConnectorError } from "../daemon/runs/wiring.mjs";
import { PersistentRunEngine } from "../daemon/runs/persistent.mjs";
import { normalizePersistentSpec } from "../shared/persistent-mode.mjs";

const ghSecrets = { github: "test-token" };
const ghOk = (counter) => async () => {
  counter.n++;
  return { ok: true, status: 201,
    json: async () => ({ number: 7, html_url: "https://example.invalid/issues/7", state: "open" }),
    text: async () => "" };
};

test("wiring1: connector mutation commits via ledger, dedupes repeat stepId", async () => {
  const dir = tmp("winkit-wiring-");
  const ledger = daemon.connectorLedgerFor(dir);
  assert.ok(ledger, "ledger created under workspace .winkit/honesty");
  const counter = { n: 0 };
  const call = () => daemon.executeConnectorAction({
    secrets: ghSecrets, connector: "github", action: "issue.create",
    args: { owner: "o", repo: "r", title: "t" },
    fetchImpl: ghOk(counter), ledger, stepId: "step-1", runId: "run-1" });
  const first = await call();
  assert.equal(first.number, 7);
  const second = await call();
  assert.equal(counter.n, 1, "duplicate stepId never re-invokes the external effect");
  assert.equal(second.deduped, true);
  assert.ok(fs.existsSync(path.join(dir, ".winkit", "honesty", "honesty-ledger.jsonl")));
});

test("wiring1: ambiguous connector failure is UNCERTAIN, rejected is ABORTED", async () => {
  const ledger = new HonestyLedger({ dir: tmp("winkit-wiring-"), sleep: async () => {} });
  const boom = async () => { throw new Error("socket exploded mid-write"); };
  await assert.rejects(daemon.executeConnectorAction({
    secrets: ghSecrets, connector: "github", action: "issue.create",
    args: { owner: "o", repo: "r", title: "t" }, fetchImpl: boom,
    ledger, stepId: "step-amb", runId: "run-1" }),
    (e) => e.code === "LEDGER_UNCERTAIN" && e.ledgerState === "UNCERTAIN");
  const unprocessable = async () => ({ ok: false, status: 422,
    json: async () => ({}), text: async () => "bad" });
  await assert.rejects(daemon.executeConnectorAction({
    secrets: ghSecrets, connector: "github", action: "issue.create",
    args: { owner: "o", repo: "r", title: "t" }, fetchImpl: unprocessable,
    ledger, stepId: "step-rej", runId: "run-1" }), /validation_failed/);
  assert.equal(classifyConnectorError(new Error("x (HTTP 429)")), "rejected");
  assert.equal(classifyConnectorError(new Error("ECONNRESET")), "unknown");
  // Reads bypass the ledger entirely.
  const counter = { n: 0 };
  const read = await daemon.executeConnectorAction({
    secrets: ghSecrets, connector: "github", action: "issue.list",
    args: { owner: "o", repo: "r" },
    fetchImpl: async () => { counter.n++; return { ok: true, status: 200,
      json: async () => [], text: async () => "" }; },
    ledger, stepId: "step-read", runId: "run-1" });
  assert.deepEqual(read, { issues: [] });
  assert.equal(counter.n, 1);
});

test("wiring2: oversized tool results sliced deterministically, protected kept", () => {
  const noise = Array.from({ length: 3200 }, (_, i) => `routine log ${i} nominal`).join("\n");
  const raw = noise + "\nerror_code: EEXIST index: 1024\nexit_code: 1 tests: 40 passed 2 failed\n" + noise;
  const req = { messages: [
    { role: "user", content: [{ type: "text", text: "fix it" }] },
    { role: "user", content: [{ type: "tool_result", text: raw },
      { type: "tool_result", text: "small result" }] },
  ] };
  const a = sliceRequestToolResults(req, { query: "error" });
  const b = sliceRequestToolResults(req, { query: "error" });
  assert.equal(a.sliced, 1);
  assert.ok(a.savedTokens > 1000);
  const text = a.req.messages[1].content[0].text;
  assert.match(text, /error_code: EEXIST index: 1024/);
  assert.match(text, /exit_code: 1/);
  assert.equal(text, b.req.messages[1].content[0].text, "byte-stable for cache prefix");
  assert.equal(req.messages[1].content[0].text, raw, "input not mutated");
  assert.equal(a.req.messages[1].content[1].text, "small result");
  const compiled = compileSessionContext({ goal: "g",
    facts: Array.from({ length: 50 }, (_, i) => `fact ${i} ` + "x".repeat(200)),
    budgetTokens: 300 });
  assert.ok(compiled.pointers.length > 0, "compiler elides to pointers over budget");
});

test("wiring4: ActiveClock drives engine budget, sleep gaps excluded", async () => {
  const MIN = 60_000;
  let now = 1_700_000_000_000;
  const spec = normalizePersistentSpec({ objective: "ship",
    budget: { durationMs: 60 * MIN } }).spec;
  const clock = new ActiveClock({ maxGapMs: 15_000, now: () => now });
  let chain = 0;
  const engine = new PersistentRunEngine({
    persistentId: "wiring-clock", workspaceId: "ws", spec,
    now: () => now, activeClock: clock,
    setIntervalFn: () => 0, clearIntervalFn: () => {},
    executeChain: async () => {
      chain++;
      // 10 active minutes in heartbeat-sized steps, then 30m machine sleep.
      for (let i = 0; i < 40; i++) { now += 15_000; engine.tick(); }
      now += 30 * MIN; engine.tick(); // gap > maxGap: discarded by clock
      return { runId: `r${chain}`, status: "completed", tokens: 1,
        text: chain >= 2 ? "done\nPERSISTENT_STATUS: DONE"
          : "more\nPERSISTENT_STATUS: CONTINUE" };
    },
  });
  const final = await engine.start();
  assert.equal(final.state, "done");
  assert.equal(final.usage.chains, 2);
  assert.ok(final.usage.elapsedMs >= 19 * MIN && final.usage.elapsedMs <= 21 * MIN,
    `elapsed ${final.usage.elapsedMs} excludes 2x30m sleep`);
});

test("wiring5: rates() telemetry allocates only queued demand", () => {
  const pacer = new QuotaPacer();
  const models = [{ provider: "a.example", limits: { RPM: 600 } },
    { provider: "b.example", limits: { RPM: 60 } }];
  assert.deepEqual(providerPacingRates(pacer, models, { queued: 0 }),
    { "a.example": 0, "b.example": 0 });
  const rates = providerPacingRates(pacer, models, { queued: 600 });
  assert.ok(rates["a.example"] > rates["b.example"]);
  assert.equal(providerPacingRates(pacer, [], { queued: 1 }), null);
});

test("wiring3: pillar3Observe learns only from fed verified outcomes", () => {
  const cand = { model: "qwen-coder-32b", baseUrl: "https://api.groq.com/openai/v1",
    providerId: "groq" };
  daemon.pillar3OrderCandidates([cand,
    { model: "llama-3.3-70b", baseUrl: "https://openrouter.ai/api/v1" }]);
  const before = daemon.pillar3Observe(cand, true, 1);
  assert.notEqual(before, "ignored");
  const unknown = daemon.pillar3Observe(
    { model: "never-seen", baseUrl: "https://x.example" }, true, 1);
  assert.equal(unknown, "ignored", "unattributed outcomes never teach");
});
