// Live gateway admission: reserve → durable dispatch marker → fetch →
// settle(actuals) or UNCERTAIN. Duplicate/rejected reservations never
// call the provider. Unknown quotas skip the ledger (no invented limits).
import { providerQuotaKey } from "./resource-ledger.mjs";
import { LedgerAdmissionError } from "./resource-ledger-dispatch.mjs";
import { applyObservedQuota } from "./daemon-ledger.mjs";
import { resolveProviderQuota } from "./provider-quota-config.mjs";

export { LedgerAdmissionError };

export function extractUsage(payload = {}) {
  const u = payload?.usage && typeof payload.usage === "object" ? payload.usage : payload;
  const input = num(u.input_tokens ?? u.prompt_tokens ?? u.inputTokens);
  const output = num(u.output_tokens ?? u.completion_tokens ?? u.outputTokens);
  if (input == null && output == null) return null;
  return { inputTokens: input ?? 0, outputTokens: output ?? 0 };
}

// Upstream usage is untrusted: an absurd count (buggy/hostile endpoint)
// must read as unreported, not settle. 1e20 previously passed here and
// settle() threw on the safe-integer check, leaving the reservation
// unsettled; 9e15 settled and poisoned the TPM window. Cap is an
// estimate matching adapters.ts MAX_USAGE_TOKENS (~10x largest context).
const MAX_USAGE_TOKENS = 100_000_000;
function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= MAX_USAGE_TOKENS ? Math.ceil(n) : null;
}

export function resourcesForKnownQuota(ledger, providerId, {
  estimatedInputTokens = 0, maximumOutputTokens = 0,
} = {}) {
  const resources = [];
  for (const metric of ["rpm", "rpd", "tpm"]) {
    const key = providerQuotaKey(providerId, metric);
    if (!ledger.quotas?.has(key)) continue;
    if (metric === "tpm") {
      const estimated = Number(estimatedInputTokens || 0);
      let tpm = Math.ceil(estimated + Number(maximumOutputTokens || 0));
      if (!(tpm > 0)) continue;
      // The default maximum output (e.g. 16384) must not false-reject a
      // small prompt against a smaller documented TPM (e.g. groq-free
      // 8,000/min). When the estimated input itself fits the limit, clamp
      // the reservation to the limit and settle with actual usage. When
      // the estimated input alone exceeds the limit, leave tpm unclamped
      // (it stays >= estimated) so reserveAtomic rejects honestly.
      // Real quota specs store the limit as `capacity`; accept `limit`
      // too for lightweight/fake ledger quota maps.
      const spec = ledger.quotas.get(key);
      const limitRaw = spec?.capacity ?? spec?.limit;
      const limit = Number(limitRaw);
      if (estimated > 0 && Number.isFinite(limit) && limit > 0 && estimated <= limit) {
        tpm = Math.ceil(Math.min(tpm, limit));
      }
      resources.push({ key, amount: tpm });
    } else {
      resources.push({ key, amount: 1 });
    }
  }
  return resources;
}

function actualsFor(providerId, resources, usage) {
  const actuals = [];
  for (const r of resources) {
    if (r.key.endsWith(":tpm")) {
      if (!usage) continue; // unreported TPM keeps the reserved amount
      actuals.push({ key: r.key, amount: usage.inputTokens + usage.outputTokens });
    } else {
      actuals.push({ key: r.key, amount: 1 });
    }
  }
  return actuals;
}

/**
 * Run fetchFn only after ledger admission when the provider has known
 * quota dimensions. Returns { response, reservationId, finish }.
 * finish({ usage, ambiguous, evidenceId }) settles or marks UNCERTAIN.
 */
export async function dispatchThroughLedger(ledger, {
  candidate, model, runId, idempotencyKey, estimatedInputTokens = 0,
  maximumOutputTokens = 0, overrides = null, now = Date.now,
} = {}, fetchFn) {
  if (typeof fetchFn !== "function") throw new TypeError("fetchFn required");
  if (!ledger) {
    const response = await fetchFn();
    return { response, reservationId: null, ledgered: false,
      finish: async () => ({ settled: false, reason: "NO_LEDGER" }) };
  }

  let resolved = resolveProviderQuota({ candidate, model, overrides, now: now() });
  if (resolved.known.length) await applyObservedQuota(ledger, resolved, { now: now() });

  const resources = resourcesForKnownQuota(ledger, resolved.providerId, {
    estimatedInputTokens, maximumOutputTokens,
  });
  if (!resources.length) {
    const response = await fetchFn();
    const headerQuota = resolveProviderQuota({
      candidate, model, overrides, headers: response?.headers, now: now(),
    });
    if (headerQuota.known.length) {
      try { await applyObservedQuota(ledger, headerQuota, { now: now() }); } catch { /* keep serving unledgered */ }
    }
    return { response, reservationId: null, ledgered: false,
      finish: async () => ({ settled: false, reason: "NO_KNOWN_QUOTA" }) };
  }

  const reservation = await ledger.reserveAtomic({
    runId: String(runId || "gateway"),
    idempotencyKey: String(idempotencyKey),
    resources, purpose: "MODEL_CALL",
    metadata: { model: String(model || ""), providerId: resolved.providerId },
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

  let response;
  try {
    response = await fetchFn();
  } catch (error) {
    try { await ledger.markUncertain(reservationId,
      `dispatch-failed:${error?.name ?? "Error"}`); } catch { /* already terminal */ }
    throw error;
  }

  const headerQuota = resolveProviderQuota({
    candidate, model, overrides, headers: response?.headers, now: now(),
  });
  if (headerQuota.known.length) {
    try { await applyObservedQuota(ledger, headerQuota, { now: now() }); } catch { /* keep prior config */ }
  }

  let finished = false;
  const finish = async ({ usage = null, ambiguous = false, evidenceId = null } = {}) => {
    if (finished) return { settled: false, duplicate: true };
    finished = true;
    if (ambiguous) {
      try { await ledger.markUncertain(reservationId, "stream-or-transport-ambiguous"); }
      catch { /* already terminal */ }
      return { settled: false, uncertain: true, reservationId };
    }
    await ledger.settle({
      reservationId,
      actuals: actualsFor(resolved.providerId, resources, usage),
      evidenceId,
    });
    return { settled: true, reservationId };
  };

  return { response, reservationId, ledgered: true, finish, resources };
}
