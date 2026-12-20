import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ResourceLedger, providerQuotaKey } from "../daemon/core/resource-ledger.mjs";
import { openDaemonLedger, closeDaemonLedger } from "../daemon/core/daemon-ledger.mjs";
import { dispatchThroughLedger, extractUsage, LedgerAdmissionError } from "../daemon/core/gateway-ledger.mjs";
import { resolveProviderQuota, limitsFromHeaders } from "../daemon/core/provider-quota-config.mjs";
import { createToolRegistry, dispatchRegisteredTool, plannedToolIds } from "../daemon/tools/index.mjs";
import { IntelligenceCore, compileExecutionContract } from "../daemon/runs/intelligence/brain.mjs";
import { validateExecutionContract } from "../daemon/runs/intelligence/strategy-core.mjs";
import { persistCalibrationRecord, readCalibrationRecords } from "../daemon/runs/intelligence/calibration-store.mjs";
import { prepareRun } from "../daemon/runs/executor.mjs";

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const models = [
  { id: "free", family: "b", unitCost: 0, contextTokens: 32000, quota: { rpd: 50 },
    capabilities: { reasoning: 0.7, code: 0.65, writing: 0.75, tool: 0.5 }, free: true },
];

async function ledgerWithOpenRouter(t, { rpm = 2 } = {}) {
  const dir = tmp("winkit-fw-ledger-");
  const ledger = new ResourceLedger({ dir, now: () => 1_000_000 });
  t.after(async () => { await ledger.close().catch(() => {}); });
  await ledger.configureProvider("openrouter-free", { rpm, rpd: 50, safetyFraction: 0, now: 1_000_000 });
  return ledger;
}

const orCand = { providerId: "openrouter", baseUrl: "https://openrouter.ai/api/v1", model: "openrouter/free" };

test("quota config uses catalog/headers only and invents no limits", () => {
  const catalog = resolveProviderQuota({ candidate: orCand, model: "openrouter/free" });
  assert.equal(catalog.rpm, 20);
  assert.equal(catalog.rpd, 50);
  assert.equal(catalog.tpm, null);
  const unknown = resolveProviderQuota({
    candidate: { providerId: "openai", baseUrl: "https://api.openai.com/v1" }, model: "gpt-4.1",
  });
  assert.deepEqual(unknown.known, []);
  const headers = { get: (n) => (n === "x-ratelimit-limit-requests" ? "12" : n === "x-ratelimit-limit-tokens" ? "9000" : null) };
  assert.deepEqual(limitsFromHeaders(headers), { source: "headers", rpm: 12, tpm: 9000 });
  const remaining = { get: (n) => (n === "anthropic-ratelimit-requests-remaining-day" || n === "x-ratelimit-remaining-requests" ? "3" : null) };
  assert.equal(limitsFromHeaders(remaining), null, "remaining counts are not capacity limits");
  const merged = resolveProviderQuota({ candidate: orCand, model: "openrouter/free", headers });
  assert.equal(merged.rpm, 12);
  assert.equal(merged.tpm, 9000);
});

test("dispatch reserves, marks, settles actual stream usage", async (t) => {
  const ledger = await ledgerWithOpenRouter(t);
  let saw = null;
  const hold = await dispatchThroughLedger(ledger, {
    candidate: orCand, model: "openrouter/free", runId: "run1",
    idempotencyKey: "run1:a:0", estimatedInputTokens: 10, maximumOutputTokens: 20,
  }, async () => {
    saw = "fetched";
    return { ok: true, headers: { get: () => null } };
  });
  assert.equal(saw, "fetched");
  assert.equal(ledger.getReservation(hold.reservationId).status, "DISPATCHED");
  await hold.finish({ usage: extractUsage({ usage: { prompt_tokens: 8, completion_tokens: 4 } }) });
  assert.equal(ledger.getReservation(hold.reservationId).status, "SETTLED");
  assert.equal(ledger.availability(providerQuotaKey("openrouter-free", "rpm")).used, 1);
});

test("planned tool refusal is honest and never invents a result", async () => {
  const root = tmp("winkit-fw-tools-");
  const journal = [];
  const reg = createToolRegistry({ root, journal: { append: (e) => journal.push(e) } });
  const planned = plannedToolIds()[0] || "test.planned_probe";
  if (!reg.get(planned)) reg.register({
    id: planned, category: "coding", description: "Synthetic planned probe: must refuse honestly.",
    permissions: ["fs:read"], status: "planned", version: "1.0.0",
    input: { type: "object", properties: {} }, output: { type: "object" },
    costCredits: 0, latencyP50Ms: 1, latencyP95Ms: 1, reliability: 0.5, verification: "refusal only",
  });
  const env = await dispatchRegisteredTool(reg, planned, {}, { granted: reg.get(planned).permissions });
  assert.equal(env.outcome, "error");
  assert.match(env.error, /planned/);
  assert.equal(env.result, undefined);
  assert.ok(journal.some((e) => e.type === "tool.invoked" && e.toolId === planned));
});

test("duplicate idempotency never dispatches the provider again", async (t) => {
  const ledger = await ledgerWithOpenRouter(t);
  const opts = { candidate: orCand, model: "openrouter/free", runId: "run1",
    idempotencyKey: "run1:dup:0", estimatedInputTokens: 4, maximumOutputTokens: 4 };
  const first = await dispatchThroughLedger(ledger, opts, async () => ({ ok: true, headers: { get: () => null } }));
  await first.finish({ usage: { inputTokens: 1, outputTokens: 1 } });
  let called = false;
  await assert.rejects(
    dispatchThroughLedger(ledger, opts, async () => { called = true; return { ok: true }; }),
    LedgerAdmissionError);
  assert.equal(called, false);
});

test("ambiguous dispatch marks UNCERTAIN and retains quota", async (t) => {
  const ledger = await ledgerWithOpenRouter(t);
  await assert.rejects(dispatchThroughLedger(ledger, {
    candidate: orCand, model: "openrouter/free", runId: "run1",
    idempotencyKey: "run1:u:0", estimatedInputTokens: 4, maximumOutputTokens: 4,
  }, async () => { throw new Error("socket reset"); }), /socket reset/);
  const outstanding = ledger.getOutstanding({ runId: "run1" });
  assert.equal(outstanding.length, 1);
  assert.equal(outstanding[0].status, "UNCERTAIN");
});

test("restart recovers dispatched work as UNCERTAIN and keeps WAL", async () => {
  const dir = tmp("winkit-fw-restart-");
  let { ledger } = await openDaemonLedger({ dir });
  const hold = await dispatchThroughLedger(ledger, {
    candidate: orCand, model: "openrouter/free", runId: "runR",
    idempotencyKey: "runR:1:0", estimatedInputTokens: 4, maximumOutputTokens: 4,
  }, async () => ({ ok: true, headers: { get: () => null } }));
  assert.equal(ledger.getReservation(hold.reservationId).status, "DISPATCHED");
  await closeDaemonLedger(ledger);
  ({ ledger } = await openDaemonLedger({ dir }));
  const rec = ledger.getReservation(hold.reservationId);
  assert.equal(rec.status, "UNCERTAIN");
  await closeDaemonLedger(ledger);
});

test("Brain compiles a versioned contract, gates tools, persists calibration", async () => {
  const home = tmp("winkit-fw-brain-");
  const root = tmp("winkit-fw-root-");
  fs.writeFileSync(path.join(root, "a.mjs"), "export function f(){ return 1; }\n".repeat(8));
  const events = [];
  const registry = createToolRegistry({ root, journal: { append: (e) => events.push(e) } });
  const contract = compileExecutionContract("slice f", { tokenBudget: 10_000, deadlineMs: 60_000 });
  assert.equal(contract.version, 1);
  assert.equal(validateExecutionContract(contract).valid, true);

  const denied = new IntelligenceCore({ models, toolRegistry: registry, calibrationHome: home,
    grantedPermissions: [], executor: async () => ({ output: "nope", tokens: 1 }) });
  const refused = await denied.run("slice", { steps: [
    { id: "t", kind: "tool", tool: "code.ast_slice", input: { file: "a.mjs", symbol: "f" } }] });
  assert.equal(refused.status, "uncertain");
  assert.ok(refused.journal.some((e) => e.kind === "contract.compiled" && e.valid === true));

  const core = new IntelligenceCore({ models, toolRegistry: registry, calibrationHome: home,
    grantedPermissions: ["fs:read"],
    executor: async () => ({ output: "unused", tokens: 1 }),
    verifiers: { judge: async () => ({ verdict: "accept", confidence: 0.9 }) } });
  const ok = await core.run("slice", { runId: "brain-1", grantedPermissions: ["fs:read"], steps: [
    { id: "t", kind: "tool", tool: "code.ast_slice", input: { file: "a.mjs", symbol: "f" } }] });
  assert.equal(ok.contract.version, 1);
  assert.equal(ok.status, "verified-done");
  assert.ok(events.some((e) => e.type === "tool.invoked" && e.toolId === "code.ast_slice" && e.outcome === "ok"));
  const rows = readCalibrationRecords(home);
  assert.ok(rows.length >= 2);
  const verified = rows.find((r) => r.runId === "brain-1");
  assert.equal(verified.verifiedSuccess, true);
  assert.equal(rows[0].verifiedSuccess, false);

  const planned = plannedToolIds()[0] || "test.planned_probe";
  if (!registry.get(planned)) registry.register({
    id: planned, category: "coding", description: "Synthetic planned probe: must refuse honestly.",
    permissions: ["fs:read"], status: "planned", version: "1.0.0",
    input: { type: "object", properties: {} }, output: { type: "object" },
    costCredits: 0, latencyP50Ms: 1, latencyP95Ms: 1, reliability: 0.5, verification: "refusal only",
  });
  const planCore = new IntelligenceCore({ models, toolRegistry: registry, calibrationHome: home,
    grantedPermissions: registry.get(planned).permissions,
    executor: async () => ({ output: "x", tokens: 1 }) });
  const plannedRun = await planCore.run("plan", { grantedPermissions: registry.get(planned).permissions, steps: [
    { id: "p", kind: "tool", tool: planned, input: {} }] });
  assert.equal(plannedRun.status, "uncertain");
});

test("prepareRun compiles contract before dispatch and lists tools", async () => {
  const prep = await prepareRun({ task: "write a test", runId: "prep-1", tokenBudget: 20_000 });
  assert.equal(prep.mode, "brain");
  assert.equal(prep.state.contract.version, 1);
  assert.equal(validateExecutionContract(prep.state.contract).valid, true);
  assert.ok(prep.state.tools > 0);
});

test("calibration persist keeps unverified honest", () => {
  const home = tmp("winkit-fw-cal-");
  const rec = persistCalibrationRecord(home, {
    taskClass: "daemon-run", policy: "P2", verifiedSuccess: false, runId: "r",
    contractVersion: 1, estimatedSuccess: null,
  });
  assert.equal(rec.verifiedSuccess, false);
  assert.equal(readCalibrationRecords(home)[0].runId, "r");
});
