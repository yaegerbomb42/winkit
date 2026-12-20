import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ResourceLedger } from "../daemon/core/resource-ledger.mjs";
import {
  CREDIT_PLANS,
  authorizeRun,
  contributionDashboard,
  estimateRunCost,
  freeActivationCreditCap,
  refundStub,
  settleResourceAndCredits,
  settleRun,
} from "../daemon/runs/intelligence/credits.mjs";

test("estimates itemized spend and adds the Q90 uncertainty reserve", () => {
  const estimate = estimateRunCost({
    items: [
      { key: "input", resourceKey: "provider:test:tpm", quantity: 1000, unitCostUsd: 0.00001 },
      { key: "output", resourceKey: "provider:test:tpm", quantity: 100, unitCostUsd: 0.0001 },
    ],
    historicalCostsUsd: [0.02, 0.08, 0.1],
  });
  assert.equal(estimate.expectedCostUsd, 0.02);
  assert.equal(estimate.q90CostUsd, 0.1);
  assert.equal(estimate.uncertaintyReserveUsd, 0.04);
  assert.equal(estimate.estimateCredits, 6);
  assert.deepEqual(
    Object.values(CREDIT_PLANS).map((plan) => plan.includedCredits),
    [100, 1500, 4000, 12000],
  );
});

test("authorization enforces both the risk-adjusted estimate and available balance", () => {
  const estimate = estimateRunCost({
    items: [{ key: "model", quantity: 1, unitCostUsd: 0.08 }],
    historicalCostsUsd: [0.08, 0.28],
  });
  assert.equal(estimate.estimateCredits, 18);
  assert.equal(authorizeRun({
    estimate, maxAuthorizedCredits: 17, availableCredits: 100,
  }).reason, "MAX_AUTHORIZED_BELOW_ESTIMATE");
  assert.equal(authorizeRun({
    estimate, maxAuthorizedCredits: 20, availableCredits: 19,
  }).reason, "INSUFFICIENT_CREDITS");
  assert.equal(authorizeRun({
    estimate, maxAuthorizedCredits: 20, availableCredits: 100,
  }).accepted, true);
});

test("settlement reconciles itemized actual cost, resource usage, and charged credits", () => {
  const estimate = estimateRunCost({
    items: [{ key: "tokens", resourceKey: "provider:test:tpm", quantity: 1000, unitCostUsd: 0.00001 }],
  });
  const authorization = authorizeRun({
    estimate, maxAuthorizedCredits: 5, availableCredits: 100,
  });
  const settlement = settleRun({
    authorization,
    actualItems: [
      { key: "input", resourceKey: "provider:test:tpm", quantity: 800, unitCostUsd: 0.00001 },
      { key: "output", resourceKey: "provider:test:tpm", quantity: 100, unitCostUsd: 0.00002 },
    ],
    resourceActuals: [{ key: "provider:test:tpm", amount: 900 }],
  });
  assert.equal(settlement.actualLedger.actualCostUsd, 0.01);
  assert.equal(settlement.resourceLedger.reconciliation.reconciled, true);
  assert.equal(settlement.creditsLedger.settledCredits, 1);
  assert.equal(settlement.creditsLedger.releasedCredits, 4);
  assert.equal(settlement.creditsLedger.roundingDeltaUsd, 0);
  assert.equal(settlement.reconciled, true);
});

test("settlement reports resource mismatches and never bills beyond authorization", () => {
  const estimate = estimateRunCost({
    items: [{ key: "tokens", quantity: 1, unitCostUsd: 0.01 }],
  });
  const authorization = authorizeRun({
    estimate, maxAuthorizedCredits: 2, availableCredits: 2,
  });
  const settlement = settleRun({
    authorization,
    actualItems: [{ key: "actual", resourceKey: "provider:test:tpm", quantity: 1000, unitCostUsd: 0.0001 }],
    resourceActuals: [{ key: "provider:test:tpm", amount: 900 }],
  });
  assert.equal(settlement.actualLedger.actualCostUsd, 0.1);
  assert.equal(settlement.resourceLedger.reconciliation.reconciled, false);
  assert.equal(settlement.creditsLedger.actualCredits, 10);
  assert.equal(settlement.creditsLedger.settledCredits, 2);
  assert.equal(settlement.creditsLedger.unfundedCostUsd, 0.08);
  assert.equal(settlement.reconciled, false);
});

test("settlement writes matching actuals to the durable resource ledger", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-credits-"));
  const resourceLedger = new ResourceLedger({ dir });
  t.after(async () => {
    await resourceLedger.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await resourceLedger.configureQuota({
    key: "provider:test:tpm",
    metric: "tpm",
    capacity: 1000,
    windowMs: 60_000,
  });
  const reservation = await resourceLedger.reserveAtomic({
    runId: "run-1",
    idempotencyKey: "call-1",
    resources: [{ key: "provider:test:tpm", amount: 1000 }],
  });
  await resourceLedger.markDispatched(reservation.reservationId);
  const estimate = estimateRunCost({
    items: [{ key: "tokens", resourceKey: "provider:test:tpm", quantity: 1000, unitCostUsd: 0.00001 }],
  });
  const authorization = authorizeRun({
    estimate, maxAuthorizedCredits: 5, availableCredits: 100,
  });

  const settlement = await settleResourceAndCredits({
    resourceLedger,
    reservationId: reservation.reservationId,
    evidenceId: "receipt-1",
    authorization,
    actualItems: [{ key: "tokens", resourceKey: "provider:test:tpm", quantity: 800, unitCostUsd: 0.00001 }],
    resourceActuals: [{ key: "provider:test:tpm", amount: 800 }],
  });
  assert.equal(settlement.resourceLedger.durableSettlement.status, "SETTLED");
  assert.equal(settlement.resourceLedger.reconciliation.reconciled, true);
  assert.equal(resourceLedger.availability("provider:test:tpm").used, 800);
  assert.equal(settlement.reconciled, true);
});

test("free activation subsidy is capped by conversion economics and plan credits", () => {
  const activationCap = freeActivationCreditCap({
    conversionProb: 0.04,
    lifetimeContributionUsd: 60,
  });
  assert.ok(Math.abs(activationCap.subsidyCapUsd - 0.8) < 1e-12);
  assert.equal(activationCap.maxCredits, 80);
  assert.deepEqual(freeActivationCreditCap({
    conversionProb: 1,
    lifetimeContributionUsd: 60,
    planCredits: 50,
  }), { subsidyCapUsd: 20, maxCredits: 50 });
  assert.equal(freeActivationCreditCap({
    conversionProb: 0.000499,
    lifetimeContributionUsd: 60,
  }).maxCredits, 0, "rounding must not exceed the subsidy cap");
});

test("contribution dashboard reports actual cost tails and refund remains a no-charge stub", () => {
  const dashboard = contributionDashboard({
    planId: "always-on",
    actualCostsUsd: [0.01, 0.02, 0.03, 0.04, 1],
    paymentFeeUsd: 1.45,
    supportCostUsd: 3,
  });
  assert.equal(dashboard.grossRevenueUsd, 19);
  assert.equal(dashboard.actualProviderCostUsd, 1.1);
  assert.equal(dashboard.contributionUsd, 13.45);
  assert.equal(dashboard.costPercentiles.q95, 1);
  assert.equal(dashboard.costPercentiles.cvar95, 1);
  assert.deepEqual(refundStub({
    requestId: "refund-1", credits: 40, reason: "duplicate settlement",
  }), {
    requestId: "refund-1",
    credits: 40,
    reason: "duplicate settlement",
    status: "manual-review-required",
    refundIssued: false,
    stripeChargeAttempted: false,
  });
});
