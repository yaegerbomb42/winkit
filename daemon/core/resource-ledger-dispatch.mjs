// Dispatch adapter for the durable ResourceLedger (union with PR #189):
// math-core QuotaLedger stays the in-memory planning estimator inside
// CentralController; this durable ledger is the admission authority.
// Protocol: reserveAtomic -> markDispatched (fsync) -> network ->
// settle(actuals) | markUncertain on ambiguous failure. Never dispatch
// on a duplicate/rejected reservation.
import { providerQuotaKey } from "./resource-ledger.mjs";

export class LedgerAdmissionError extends Error {
  constructor(reason, blockers = []) {
    super(`RESOURCE_LEDGER_ADMISSION:${reason}`);
    this.code = "RESOURCE_LEDGER_ADMISSION";
    this.reason = reason;
    this.blockers = blockers;
  }
}

/** Conventional provider resource vector; only include known dimensions. */
export function providerResources(providerId, {
  requests = 1, estimatedInputTokens = null, maximumOutputTokens = null,
  includeRpm = true, includeRpd = true,
} = {}) {
  const resources = [];
  if (includeRpm) resources.push({ key: providerQuotaKey(providerId, "rpm"), amount: requests });
  if (includeRpd) resources.push({ key: providerQuotaKey(providerId, "rpd"), amount: requests });
  if (estimatedInputTokens != null || maximumOutputTokens != null) {
    const tpm = Math.ceil(Number(estimatedInputTokens ?? 0) + Number(maximumOutputTokens ?? 0));
    if (!(tpm > 0)) throw new RangeError("tpm reservation must be > 0");
    resources.push({ key: providerQuotaKey(providerId, "tpm"), amount: tpm });
  }
  if (!resources.length) throw new RangeError("no resource dimensions to reserve");
  return resources;
}

export function providerActuals(providerId, {
  requests = 1, actualInputTokens = null, actualOutputTokens = null,
  includeRpm = true, includeRpd = true,
} = {}) {
  const actuals = [];
  if (includeRpm) actuals.push({ key: providerQuotaKey(providerId, "rpm"), amount: requests });
  if (includeRpd) actuals.push({ key: providerQuotaKey(providerId, "rpd"), amount: requests });
  if (actualInputTokens != null || actualOutputTokens != null) {
    actuals.push({ key: providerQuotaKey(providerId, "tpm"),
      amount: Math.ceil(Number(actualInputTokens ?? 0) + Number(actualOutputTokens ?? 0)) });
  }
  return actuals;
}

/**
 * Run dispatchFn only after a durable reservation + dispatch marker.
 * dispatchFn receives { reservationId } and returns the provider result.
 * actualsFn(result) -> actuals array (omit => reserved amounts charged).
 * Ambiguous dispatch failure marks UNCERTAIN (quota retained), rethrows.
 */
export async function withLedgerDispatch(ledger, {
  runId, idempotencyKey, resources, purpose = "MODEL_CALL", metadata = {},
  actualsFn = null, evidenceIdFn = null,
} = {}, dispatchFn) {
  if (!ledger || typeof dispatchFn !== "function") {
    throw new TypeError("withLedgerDispatch requires ledger and dispatchFn");
  }
  const reservation = await ledger.reserveAtomic({
    runId, idempotencyKey, resources, purpose, metadata,
  });
  if (!reservation.accepted || !reservation.dispatchEligible) {
    throw new LedgerAdmissionError(reservation.reason ?? "QUOTA_EXCEEDED",
      reservation.blockers ?? []);
  }
  const reservationId = reservation.reservationId;
  const dispatch = await ledger.markDispatched(reservationId);
  if (!dispatch.ok || dispatch.duplicate) {
    throw new LedgerAdmissionError(dispatch.reason ?? dispatch.status ?? "DISPATCH_REFUSED");
  }
  let result;
  try {
    result = await dispatchFn({ reservationId });
  } catch (error) {
    // Post-marker failure is ambiguous: provider may have executed.
    try { await ledger.markUncertain(reservationId,
      `dispatch-failed:${error?.name ?? "Error"}`); } catch { /* already terminal */ }
    throw error;
  }
  const actuals = actualsFn ? actualsFn(result) : [];
  const evidenceId = evidenceIdFn ? evidenceIdFn(result) : null;
  await ledger.settle({ reservationId, actuals, evidenceId });
  return { result, reservationId };
}
