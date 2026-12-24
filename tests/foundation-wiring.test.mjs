import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ResourceLedger, providerQuotaKey } from "../daemon/core/resource-ledger.mjs";
import { openDaemonLedger, closeDaemonLedger } from "../daemon/core/daemon-ledger.mjs";
import { dispatchThroughLedger, extractUsage, LedgerAdmissionError, resourcesForKnownQuota } from "../daemon/core/gateway-ledger.mjs";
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

const groqCand = { providerId: "groq", baseUrl: "https://api.groq.com/openai/v1" };
const groqModel = "openai/gpt-oss-120b";
const FIXED_NOW = () => 1_000_000;

async function freshLedger(t, prefix) {
  const dir = tmp(prefix);
  const ledger = new ResourceLedger({ dir, now: FIXED_NOW });
  t.after(async () => { await ledger.close().catch(() => {}); });
  return { ledger, dir };
}

const ndjsonTypes = (dir) => fs.readFileSync(path.join(dir, "resource-ledger.ndjson"), "utf8")
  .split("\n").filter(Boolean).map((l) => JSON.parse(l).type);

test("clamped TPM reservation admits groq-free when max output exceeds documented TPM", async (t) => {
  const { ledger, dir } = await freshLedger(t, "winkit-fw-groq-clamp-");
  let fetched = false;
  const hold = await dispatchThroughLedger(ledger, {
    candidate: groqCand, model: groqModel, runId: "groq-clamp",
    idempotencyKey: "groq-clamp:0", estimatedInputTokens: 500,
    maximumOutputTokens: 16384, now: FIXED_NOW,
  }, async () => {
    fetched = true;
    return { ok: true, headers: { get: () => null } };
  });
  assert.equal(fetched, true, "small prompt must not be false-rejected by the 16384 default");
  const tpm = hold.resources.find((r) => r.key.endsWith(":tpm"));
  assert.equal(tpm.amount, 8000, "reserved TPM is clamped to the documented groq-free limit");
  assert.equal(ledger.getReservation(hold.reservationId).status, "DISPATCHED");

  await hold.finish({ usage: { inputTokens: 321, outputTokens: 123 } });
  assert.equal(ledger.getReservation(hold.reservationId).status, "SETTLED");
  assert.equal(ledger.availability(providerQuotaKey("groq-free", "tpm")).used, 444,
    "settlement charges actual input+output, not the clamped reservation");
  assert.equal(ledger.availability(providerQuotaKey("groq-free", "rpm")).used, 1);

  const types = ndjsonTypes(dir);
  const reserve = types.indexOf("RESERVE");
  const dispatch = types.indexOf("DISPATCH");
  const settle = types.indexOf("SETTLE");
  assert.ok(reserve >= 0 && dispatch > reserve && settle > dispatch,
    `NDJSON must record RESERVE/DISPATCH/SETTLE in order, got ${types.join(",")}`);
});

test("oversized estimated input against groq-free TPM is rejected honestly", async (t) => {
  const { ledger } = await freshLedger(t, "winkit-fw-groq-oversized-");
  await ledger.configureProvider("groq-free", {
    rpm: 30, rpd: 1000, tpm: 8000, safetyFraction: 0, now: 1_000_000,
  });
  const resources = resourcesForKnownQuota(ledger, "groq-free", {
    estimatedInputTokens: 9000, maximumOutputTokens: 16384,
  });
  const tpm = resources.find((r) => r.key.endsWith(":tpm"));
  assert.ok(tpm.amount >= 9000,
    "an input that alone exceeds the limit must never be clamped below the estimate");

  let fetched = false;
  await assert.rejects(dispatchThroughLedger(ledger, {
    candidate: groqCand, model: groqModel, runId: "groq-oversized",
    idempotencyKey: "groq-oversized:0", estimatedInputTokens: 9000,
    maximumOutputTokens: 16384, now: FIXED_NOW,
  }, async () => {
    fetched = true;
    return { ok: true, headers: { get: () => null } };
  }), (err) => {
    assert.ok(err instanceof LedgerAdmissionError);
    assert.match(err.message, /QUOTA_EXCEEDED/);
    return true;
  });
  assert.equal(fetched, false, "rejected admission must never dispatch to the provider");
});

test("parser.end() usage is captured into streamUsage and settled in gatewayMessages", async (t) => {
  const src = fs.readFileSync(new URL("../public/winkit.mjs", import.meta.url), "utf8");
  assert.ok(!src.includes("write(enc.push(parser.end()))"),
    "parser.end() events must not be discarded before settlement");
  const endIdx = src.indexOf("const endEvents = parser.end();");
  assert.ok(endIdx >= 0, "gatewayMessages must capture parser.end() events");
  const finishIdx = src.indexOf(
    "ledgerHold?.finish?.({ usage: streamUsage, ambiguous: streamAmbiguous })", endIdx);
  assert.ok(finishIdx > endIdx, "end() usage capture happens before ledgerHold.finish()");
  const between = src.slice(endIdx, finishIdx);
  assert.match(between, /ev\.type === "usage" \|\| ev\.type === "start"/);
  assert.match(between, /streamUsage\s*=/);
  assert.match(between, /recordContextPressure/);
  assert.match(between, /write\(enc\.push\(endEvents\)\)/);

  // Behavioural: the real gemini-native parser emits its only usage event from end().
  const daemon = await import("../public/winkit.mjs");
  const parser = daemon.gatewayAdapters["gemini-native"].parser();
  const pushed = parser.push(JSON.stringify({
    candidates: [{ content: { parts: [{ text: "hi" }] }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 123, candidatesTokenCount: 45, thoughtsTokenCount: 5 },
  }));
  assert.ok(!pushed.some((ev) => ev.type === "usage"),
    "gemini-native defers its usage event to end(), not push()");
  const usageEvent = parser.end().find((ev) => ev.type === "usage" || ev.type === "start");
  assert.deepEqual(
    { inputTokens: usageEvent.inputTokens, outputTokens: usageEvent.outputTokens },
    { inputTokens: 123, outputTokens: 50 });

  const { ledger } = await freshLedger(t, "winkit-fw-parser-end-");
  const hold = await dispatchThroughLedger(ledger, {
    candidate: groqCand, model: groqModel, runId: "parser-end",
    idempotencyKey: "parser-end:0", estimatedInputTokens: 123,
    maximumOutputTokens: 16384, now: FIXED_NOW,
  }, async () => ({ ok: true, headers: { get: () => null } }));
  await hold.finish({ usage: { inputTokens: usageEvent.inputTokens, outputTokens: usageEvent.outputTokens } });
  assert.equal(ledger.getReservation(hold.reservationId).status, "SETTLED");
  assert.equal(ledger.availability(providerQuotaKey("groq-free", "tpm")).used, 173,
    "actuals from parser.end() settle the TPM reservation");
});

test("header reconciliation ledgers a provider that had no catalog quota", async (t) => {
  const { ledger, dir } = await freshLedger(t, "winkit-fw-header-reconcile-");
  const candidate = { providerId: "header-only", baseUrl: "https://header-only.example/v1" };
  const headerMap = {
    "x-ratelimit-limit-requests": "10",
    "x-ratelimit-limit-tokens": "5000",
  };
  const first = await dispatchThroughLedger(ledger, {
    candidate, model: "some-model", runId: "header-1",
    idempotencyKey: "header-1:0", estimatedInputTokens: 100,
    maximumOutputTokens: 200, now: FIXED_NOW,
  }, async () => ({ ok: true, headers: { get: (n) => headerMap[n] ?? null } }));
  assert.equal(first.ledgered, false, "no quota is known before the first response");
  assert.equal(first.reservationId, null);
  assert.ok(ledger.quotas.has(providerQuotaKey("header-only", "rpm")));
  assert.ok(ledger.quotas.has(providerQuotaKey("header-only", "tpm")));
  assert.ok(ndjsonTypes(dir).includes("QUOTA_SET"),
    "observed headers reconcile into the ledger as QUOTA_SET");

  let fetched = false;
  const second = await dispatchThroughLedger(ledger, {
    candidate, model: "some-model", runId: "header-2",
    idempotencyKey: "header-2:0", estimatedInputTokens: 100,
    maximumOutputTokens: 200, now: FIXED_NOW,
  }, async () => {
    fetched = true;
    return { ok: true, headers: { get: () => null } };
  });
  assert.equal(fetched, true);
  assert.equal(second.ledgered, true, "next call reserves through the reconciled quota");
  assert.equal(ledger.getReservation(second.reservationId).status, "DISPATCHED");
  await second.finish({ usage: { inputTokens: 80, outputTokens: 20 } });
  assert.equal(ledger.getReservation(second.reservationId).status, "SETTLED");
  assert.equal(ledger.availability(providerQuotaKey("header-only", "tpm")).used, 100);
  assert.equal(ledger.availability(providerQuotaKey("header-only", "rpm")).used, 1);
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

test("extractUsage: absurd upstream counts read as unreported so settle cannot throw or poison TPM", async (t) => {
  // 1e20 previously passed extractUsage and settle() threw on its
  // safe-integer check (swallowed by the gateway caller), leaving the
  // reservation unsettled; 9e15 settled and poisoned the TPM window.
  assert.equal(extractUsage({ usage: { prompt_tokens: 1e20, completion_tokens: 9e15 } }), null);
  assert.equal(extractUsage({ usage: { prompt_tokens: -1, completion_tokens: -2 } }), null);
  assert.deepEqual(extractUsage({ usage: { prompt_tokens: 8, completion_tokens: 4 } }),
    { inputTokens: 8, outputTokens: 4 });
  const ledger = await ledgerWithOpenRouter(t);
  const hold = await dispatchThroughLedger(ledger, {
    candidate: orCand, model: "openrouter/free", runId: "run-absurd-usage",
    idempotencyKey: "run-absurd-usage:a:0", estimatedInputTokens: 10, maximumOutputTokens: 20,
  }, async () => ({ ok: true, headers: { get: () => null } }));
  await hold.finish({ usage: extractUsage({ usage: { prompt_tokens: 1e20, completion_tokens: 1e20 } }) });
  assert.equal(ledger.getReservation(hold.reservationId).status, "SETTLED");
});
