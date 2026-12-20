import {
  CREDITS_PER_DOLLAR,
  PLAN_ECONOMICS,
  costTailStats,
  maxFreeSubsidyUsd,
  uncertaintyReserveUsd,
} from "./strategy-core.mjs";

export { CREDITS_PER_DOLLAR, PLAN_ECONOMICS as CREDIT_PLANS };

const finiteNonNegative = (value, label) => {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} must be finite and >= 0`);
  }
  return value;
};

const nonNegativeInteger = (value, label) => {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer`);
  }
  return value;
};

function normalizeItems(items, label) {
  if (!Array.isArray(items)) throw new TypeError(`${label} must be an array`);
  return items.map((item, index) => {
    const key = String(item?.key ?? "").trim();
    if (!key) throw new TypeError(`${label}[${index}].key is required`);
    const quantity = finiteNonNegative(Number(item.quantity), `${label}[${index}].quantity`);
    const unitCostUsd = finiteNonNegative(Number(item.unitCostUsd), `${label}[${index}].unitCostUsd`);
    const costUsd = quantity * unitCostUsd;
    finiteNonNegative(costUsd, `${label}[${index}].costUsd`);
    const resourceKey = item.resourceKey == null ? null : String(item.resourceKey).trim();
    if (item.resourceKey != null && !resourceKey) {
      throw new TypeError(`${label}[${index}].resourceKey must not be empty`);
    }
    return {
      key,
      resourceKey,
      quantity,
      unitCostUsd,
      costUsd,
    };
  });
}

function sumCost(items) {
  return roundUsd(items.reduce((total, item) => total + item.costUsd, 0));
}

function roundUsd(value) {
  return Math.round(value * 1e8) / 1e8;
}

function creditsForUsd(usd) {
  return Math.max(0, Math.ceil(usd * CREDITS_PER_DOLLAR
    - Number.EPSILON * Math.max(1, usd * CREDITS_PER_DOLLAR)));
}

function normalizeResourceUsage(resources) {
  if (!Array.isArray(resources)) throw new TypeError("resourceActuals must be an array");
  const amounts = new Map();
  for (const [index, resource] of resources.entries()) {
    const key = String(resource?.key ?? "").trim();
    if (!key) throw new TypeError(`resourceActuals[${index}].key is required`);
    const amount = finiteNonNegative(Number(resource.amount), `resourceActuals[${index}].amount`);
    amounts.set(key, (amounts.get(key) ?? 0) + amount);
  }
  return [...amounts.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([key, amount]) => ({ key, amount }));
}

function reconcileResourceUsage(actualItems, resourceActuals) {
  const itemAmounts = new Map();
  for (const item of actualItems) {
    if (item.resourceKey) {
      itemAmounts.set(item.resourceKey, (itemAmounts.get(item.resourceKey) ?? 0) + item.quantity);
    }
  }
  const ledgerAmounts = new Map(resourceActuals.map(({ key, amount }) => [key, amount]));
  const keys = [...new Set([...itemAmounts.keys(), ...ledgerAmounts.keys()])].sort();
  const mismatches = keys.flatMap((key) => {
    const itemAmount = itemAmounts.get(key) ?? 0;
    const ledgerAmount = ledgerAmounts.get(key) ?? 0;
    return Math.abs(itemAmount - ledgerAmount) <= 1e-9
      ? [] : [{ key, itemAmount, resourceLedgerAmount: ledgerAmount }];
  });
  return { reconciled: mismatches.length === 0, mismatches };
}

/**
 * Estimate an itemized run cost, adding a reserve based on observed tail cost.
 * The resource ledger remains responsible for reserving provider quota.
 */
export function estimateRunCost({
  items = [],
  historicalCostsUsd = [],
  uncertaintyLambda = 0.5,
} = {}) {
  const itemized = normalizeItems(items, "items");
  const expectedCostUsd = sumCost(itemized);
  finiteNonNegative(uncertaintyLambda, "uncertaintyLambda");
  if (!Array.isArray(historicalCostsUsd)
      || historicalCostsUsd.some((cost) => !Number.isFinite(cost) || cost < 0)) {
    throw new RangeError("historicalCostsUsd must contain finite non-negative costs");
  }
  const costDistribution = costTailStats(historicalCostsUsd);
  const q90CostUsd = costDistribution.q90 ?? expectedCostUsd;
  const uncertaintyReserve = uncertaintyReserveUsd({
    meanCostUsd: expectedCostUsd,
    q90CostUsd,
    lambda: uncertaintyLambda,
  });
  const estimatedCostUsd = roundUsd(expectedCostUsd + uncertaintyReserve);
  return {
    items: itemized,
    expectedCostUsd,
    q90CostUsd,
    uncertaintyReserveUsd: uncertaintyReserve,
    estimatedCostUsd,
    estimateCredits: creditsForUsd(estimatedCostUsd),
    costDistribution,
  };
}

/** Enforce the caller's maximum authorization against estimate and balance. */
export function authorizeRun({
  estimate,
  maxAuthorizedCredits,
  availableCredits,
} = {}) {
  nonNegativeInteger(maxAuthorizedCredits, "maxAuthorizedCredits");
  nonNegativeInteger(availableCredits, "availableCredits");
  if (!estimate || !Number.isSafeInteger(estimate.estimateCredits)) {
    throw new TypeError("estimate must come from estimateRunCost");
  }
  if (maxAuthorizedCredits < estimate.estimateCredits) {
    return {
      accepted: false,
      reason: "MAX_AUTHORIZED_BELOW_ESTIMATE",
      estimateCredits: estimate.estimateCredits,
      maxAuthorizedCredits,
    };
  }
  if (maxAuthorizedCredits > availableCredits) {
    return {
      accepted: false,
      reason: "INSUFFICIENT_CREDITS",
      estimateCredits: estimate.estimateCredits,
      maxAuthorizedCredits,
      availableCredits,
    };
  }
  return {
    accepted: true,
    estimateCredits: estimate.estimateCredits,
    maxAuthorizedCredits,
    availableCredits,
  };
}

/** Settle actual provider cost, resource usage, and credits as separate ledgers. */
export function settleRun({
  authorization,
  actualItems = [],
  resourceActuals = [],
} = {}) {
  if (authorization?.accepted !== true) {
    throw new Error("cannot settle a run without accepted authorization");
  }
  nonNegativeInteger(authorization.maxAuthorizedCredits, "authorization.maxAuthorizedCredits");
  const itemizedActuals = normalizeItems(actualItems, "actualItems");
  const normalizedResources = normalizeResourceUsage(resourceActuals);
  const actualCostUsd = sumCost(itemizedActuals);
  const actualCredits = creditsForUsd(actualCostUsd);
  const settledCredits = Math.min(actualCredits, authorization.maxAuthorizedCredits);
  const chargedUsd = settledCredits / CREDITS_PER_DOLLAR;
  const resourceReconciliation = reconcileResourceUsage(itemizedActuals, normalizedResources);

  return {
    actualLedger: { items: itemizedActuals, actualCostUsd },
    resourceLedger: {
      actuals: normalizedResources,
      reconciliation: resourceReconciliation,
    },
    creditsLedger: {
      maxAuthorizedCredits: authorization.maxAuthorizedCredits,
      actualCredits,
      settledCredits,
      releasedCredits: authorization.maxAuthorizedCredits - settledCredits,
      unfundedCostUsd: Math.max(0, actualCostUsd - chargedUsd),
      roundingDeltaUsd: chargedUsd - actualCostUsd,
    },
    reconciled: resourceReconciliation.reconciled
      && actualCredits <= authorization.maxAuthorizedCredits,
  };
}

/** Persist the resource half of a settlement through the durable ResourceLedger. */
export async function settleResourceAndCredits({
  resourceLedger,
  reservationId,
  evidenceId = null,
  authorization,
  actualItems = [],
  resourceActuals = [],
} = {}) {
  if (!resourceLedger || typeof resourceLedger.settle !== "function") {
    throw new TypeError("resourceLedger.settle is required");
  }
  const id = String(reservationId ?? "").trim();
  if (!id) throw new TypeError("reservationId is required");

  const settlement = settleRun({ authorization, actualItems, resourceActuals });
  const durable = await resourceLedger.settle({
    reservationId: id,
    actuals: settlement.resourceLedger.actuals,
    evidenceId,
  });
  if (!durable.settled || !durable.reservation) {
    throw new Error(`resource ledger did not settle reservation ${id}`);
  }
  const reconciliation = reconcileResourceUsage(
    settlement.actualLedger.items,
    durable.reservation.actuals ?? [],
  );
  return {
    ...settlement,
    resourceLedger: {
      ...settlement.resourceLedger,
      reconciliation,
      durableSettlement: {
        reservationId: id,
        status: durable.reservation.status,
        duplicate: durable.duplicate,
      },
    },
    reconciled: reconciliation.reconciled
      && settlement.creditsLedger.actualCredits <= authorization.maxAuthorizedCredits,
  };
}

/** Bound free credits by acquisition economics and the plan's allocation. */
export function freeActivationCreditCap({
  conversionProb,
  lifetimeContributionUsd,
  safetyFactor = 3,
  planCredits = PLAN_ECONOMICS.free.includedCredits,
} = {}) {
  nonNegativeInteger(planCredits, "planCredits");
  const subsidyCapUsd = maxFreeSubsidyUsd({
    conversionProb,
    lifetimeContributionUsd,
    safetyFactor,
  });
  return {
    subsidyCapUsd,
    maxCredits: Math.min(planCredits,
      Math.floor(subsidyCapUsd * CREDITS_PER_DOLLAR + 1e-9)),
  };
}

/** Summarize actual unit economics; payment fees are zero unless actually paid. */
export function contributionDashboard({
  planId,
  actualCostsUsd = [],
  paymentFeeUsd = 0,
  supportCostUsd = 0,
} = {}) {
  const plan = PLAN_ECONOMICS[planId];
  if (!plan) throw new TypeError(`unknown plan: ${planId}`);
  if (!Array.isArray(actualCostsUsd)
      || actualCostsUsd.some((cost) => !Number.isFinite(cost) || cost < 0)) {
    throw new RangeError("actualCostsUsd must contain finite non-negative costs");
  }
  const paymentFee = finiteNonNegative(paymentFeeUsd, "paymentFeeUsd");
  const supportCost = finiteNonNegative(supportCostUsd, "supportCostUsd");
  const actualProviderCostUsd = actualCostsUsd.reduce((total, cost) => total + cost, 0);
  const contributionUsd = roundUsd(plan.priceUsdMonthly - paymentFee - supportCost - actualProviderCostUsd);
  return {
    planId,
    grossRevenueUsd: plan.priceUsdMonthly,
    includedCredits: plan.includedCredits,
    paymentFeeUsd: paymentFee,
    supportCostUsd: supportCost,
    actualProviderCostUsd,
    contributionUsd,
    contributionMargin: plan.priceUsdMonthly > 0
      ? contributionUsd / plan.priceUsdMonthly : null,
    costPercentiles: costTailStats(actualCostsUsd),
  };
}

/** Refund integration is intentionally a non-charging, manual-review stub. */
export function refundStub({ requestId, credits, reason } = {}) {
  const id = String(requestId ?? "").trim();
  if (!id) throw new TypeError("requestId is required");
  nonNegativeInteger(credits, "credits");
  const note = String(reason ?? "").trim();
  if (!note) throw new TypeError("reason is required");
  return {
    requestId: id,
    credits,
    reason: note,
    status: "manual-review-required",
    refundIssued: false,
    stripeChargeAttempted: false,
  };
}
