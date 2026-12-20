import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ResourceLedger, providerQuotaKey } from "../daemon/core/resource-ledger.mjs";
import { withLedgerDispatch, providerResources, providerActuals,
  LedgerAdmissionError } from "../daemon/core/resource-ledger-dispatch.mjs";

async function setup(t, { rpm = 2 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-ledger-dispatch-"));
  const ledger = new ResourceLedger({ dir, now: () => 1_000_000 });
  t.after(async () => { await ledger.close().catch(() => {}); });
  await ledger.configureProvider("groq", { rpm, rpd: 100, tpm: 10_000,
    safetyFraction: 0, now: 1_000_000 });
  return ledger;
}
const resources = () => providerResources("groq",
  { estimatedInputTokens: 100, maximumOutputTokens: 50 });

test("dispatch runs only after reserve+marker and settles actuals", async (t) => {
  const ledger = await setup(t);
  let sawStatus = null;
  const { result, reservationId } = await withLedgerDispatch(ledger, {
    runId: "run1", idempotencyKey: "run1:step1:1", resources: resources(),
    actualsFn: () => providerActuals("groq",
      { actualInputTokens: 90, actualOutputTokens: 30 }),
  }, async ({ reservationId: id }) => {
    sawStatus = ledger.getReservation(id).status;
    return { ok: true };
  });
  assert.equal(result.ok, true);
  assert.equal(sawStatus, "DISPATCHED");
  assert.equal(ledger.getReservation(reservationId).status, "SETTLED");
  assert.equal(ledger.availability(providerQuotaKey("groq", "tpm")).used, 120);
});

test("quota exhaustion refuses dispatch without calling provider", async (t) => {
  const ledger = await setup(t, { rpm: 1 });
  const call = (n) => withLedgerDispatch(ledger, {
    runId: "run1", idempotencyKey: `run1:step${n}:1`, resources: resources(),
  }, async () => ({ ok: true }));
  await call(1);
  let called = false;
  await assert.rejects(
    withLedgerDispatch(ledger, {
      runId: "run1", idempotencyKey: "run1:step2:1", resources: resources(),
    }, async () => { called = true; }),
    (e) => e instanceof LedgerAdmissionError && e.reason === "QUOTA_EXCEEDED");
  assert.equal(called, false);
});

test("ambiguous dispatch failure marks UNCERTAIN and retains quota", async (t) => {
  const ledger = await setup(t);
  await assert.rejects(withLedgerDispatch(ledger, {
    runId: "run1", idempotencyKey: "run1:step1:1", resources: resources(),
  }, async () => { throw new Error("socket reset"); }), /socket reset/);
  const outstanding = ledger.getOutstanding({ runId: "run1" });
  assert.equal(outstanding.length, 1);
  assert.equal(outstanding[0].status, "UNCERTAIN");
  assert.equal(ledger.availability(providerQuotaKey("groq", "rpm")).held, 1);
});

test("idempotent replay never re-dispatches", async (t) => {
  const ledger = await setup(t);
  const opts = { runId: "run1", idempotencyKey: "run1:step1:1",
    resources: resources() };
  await withLedgerDispatch(ledger, opts, async () => ({ ok: true }));
  let called = false;
  await assert.rejects(withLedgerDispatch(ledger, opts,
    async () => { called = true; }), LedgerAdmissionError);
  assert.equal(called, false);
});
