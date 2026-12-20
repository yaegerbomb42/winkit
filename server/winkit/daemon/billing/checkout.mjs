// Hosted-tier checkout stub — DISABLED by default, no network, no secrets.
//
// The hosted Always-On tier is not yet available (waitlist only; see
// docs/entitlements.md and docs/research/2026-12-monetization-spec.md).
// This module is the seam where checkout will land once a payment
// provider account exists. Until then it refuses, loudly and honestly:
//
//   - WINKIT_BILLING unset / "off" / anything else  -> disabled
//   - WINKIT_BILLING=stripe without STRIPE_SECRET_KEY + a price id env
//     for the tier                                  -> disabled
//   - WINKIT_BILLING=paddle without PADDLE_API_KEY + a price id env
//     for the tier                                  -> disabled
//
// Spec recommendation: Paddle (merchant of record) over Stripe direct,
// because Paddle collects/files/remits VAT + sales tax in 100+
// jurisdictions; Stripe direct leaves registration and filing to us
// (Stripe Tax only calculates where already registered). The stub
// supports both so the choice stays open until accounts exist.
//
// Even fully configured, this stub performs NO network call: creating a
// real checkout session is deliberately not implemented yet, so a stray
// env var can never start charging anyone. It returns a "not
// implemented" result naming exactly what is missing.

export const TIERS = Object.freeze({
  "always-on": Object.freeze({ label: "Always-On", priceUsdMonthly: 19, seats: 1, concurrentRuns: 2, workspaceGb: 20 }),
  pro: Object.freeze({ label: "Always-On Pro", priceUsdMonthly: 49, seats: 3, concurrentRuns: 6, workspaceGb: 100 }),
  team: Object.freeze({ label: "Team", priceUsdMonthly: 149, seats: 10, concurrentRuns: 12, workspaceGb: 300 }),
});

const PROVIDERS = Object.freeze({
  stripe: Object.freeze({
    secretEnv: "STRIPE_SECRET_KEY",
    priceEnv: (tier) => `STRIPE_PRICE_${tier.replaceAll("-", "_").toUpperCase()}`,
  }),
  paddle: Object.freeze({
    secretEnv: "PADDLE_API_KEY",
    priceEnv: (tier) => `PADDLE_PRICE_${tier.replaceAll("-", "_").toUpperCase()}`,
  }),
});

export class BillingDisabledError extends Error {
  constructor(reason) {
    super(`Billing is disabled: ${reason}. The hosted tier is waitlist-only; no checkout was created and no network call was made.`);
    this.name = "BillingDisabledError";
    this.code = "BILLING_DISABLED";
    this.reason = reason;
  }
}

function validEmail(v) {
  const s = String(v ?? "").trim();
  const at = s.indexOf("@");
  const dot = s.lastIndexOf(".");
  return at > 0 && dot > at + 1 && dot < s.length - 2 && !/\s/.test(s) && s.indexOf("@", at + 1) === -1;
}

/** Inspect configuration without side effects. Never returns secret values. */
export function billingStatus(env = process.env) {
  const provider = String(env.WINKIT_BILLING ?? "").trim().toLowerCase();
  if (!Object.hasOwn(PROVIDERS, provider)) {
    return { enabled: false, provider: null, missing: ["WINKIT_BILLING=stripe|paddle"] };
  }
  const cfg = PROVIDERS[provider];
  const missing = [];
  if (!env[cfg.secretEnv]) missing.push(cfg.secretEnv);
  for (const tier of Object.keys(TIERS)) {
    if (!env[cfg.priceEnv(tier)]) missing.push(cfg.priceEnv(tier));
  }
  return { enabled: missing.length === 0, provider, missing };
}

/**
 * Create a checkout session for a hosted tier.
 * Throws BillingDisabledError unless WINKIT_BILLING names a provider AND
 * that provider's secret + the tier's price id are present in env.
 * When configured, still performs no network call (not implemented yet)
 * and returns { ok:false, code:"CHECKOUT_NOT_IMPLEMENTED", ... }.
 */
export async function createCheckoutSession({ tier, email } = {}, env = process.env) {
  if (!Object.hasOwn(TIERS, tier ?? "")) {
    throw new TypeError(`Unknown tier: ${String(tier)}. Expected one of ${Object.keys(TIERS).join(", ")}.`);
  }
  if (!validEmail(email)) {
    throw new TypeError("A valid email is required to create a checkout session.");
  }
  const provider = String(env.WINKIT_BILLING ?? "").trim().toLowerCase();
  if (!Object.hasOwn(PROVIDERS, provider)) {
    throw new BillingDisabledError("WINKIT_BILLING is not set to stripe or paddle");
  }
  const cfg = PROVIDERS[provider];
  const missing = [];
  if (!env[cfg.secretEnv]) missing.push(cfg.secretEnv);
  if (!env[cfg.priceEnv(tier)]) missing.push(cfg.priceEnv(tier));
  if (missing.length) {
    throw new BillingDisabledError(`missing env: ${missing.join(", ")}`);
  }
  // Configured, but intentionally no network call and no charge: the real
  // provider integration lands only after the account, products/prices,
  // webhook endpoint, and entitlement provisioning exist (docs/entitlements.md).
  return {
    ok: false,
    code: "CHECKOUT_NOT_IMPLEMENTED",
    provider,
    tier,
    message:
      "Billing is configured but checkout creation is not implemented yet. " +
      "No network call was made and nobody was charged. See docs/entitlements.md.",
  };
}
