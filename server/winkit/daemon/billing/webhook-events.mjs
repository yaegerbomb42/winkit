// Provider webhook payload -> entitlement event (docs/entitlements.md
// step 2). The missing middle of the money path:
//
//   verifyWebhookSignature -> normalizeWebhookEvent -> EntitlementStore
//
// Signature verification (entitlements.mjs) proves the payload came from
// the provider; this module translates it into the FSM's event shape.
// Still not wired to any route: no provider account exists, checkout is
// a disabled stub (checkout.mjs). Built and tested now so the endpoint
// is never improvised against live money later.
//
// Translation rules, all "never guess":
//   - Tier comes from the price id on the subscription items, resolved
//     through the same per-tier price env vars checkout.mjs requires.
//     Unknown price, or two different tiers in one subscription, is
//     ignored with a reason — never defaulted to a tier.
//     (Checkout sessions carry no line items in the webhook, so
//     checkout_completed takes the tier from session metadata — set
//     server-side when the session is created, covered by the same
//     signature — and only when payment_status says paid. The
//     subscription.created event that follows re-provisions from the
//     price id and is the authority.)
//   - Account id comes from server-set metadata (Stripe
//     metadata.accountId / client_reference_id, Paddle
//     custom_data.accountId). Provisioning events without one are
//     ignored; later events may omit it and match by subscription id,
//     then by customer id (disputes carry neither account nor
//     subscription — EntitlementStore falls back to a unique customer
//     match; a real Stripe dispute object has no customer field, so
//     the endpoint must retrieve/expand the charge to supply it).
//   - A paused subscription (Paddle subscription.paused / status
//     paused, Stripe status paused) is subscription_paused, never
//     ignored into continued access; Paddle subscription.resumed
//     re-provisions like subscription.updated.
//   - Only subscription-linked payment events drive the FSM: a one-off
//     Stripe invoice/checkout (mode=payment, no subscription id) or a
//     Paddle transaction without subscription_id is ignored, so paying
//     or failing an unrelated one-off charge can neither clear a
//     past_due grace, start one, nor provision a tier.
//   - A subscription event without a subscription id is ignored: the
//     record it would provision could never be matched or stale-guarded.
//   - Period ends are validated, not trusted: Stripe unix seconds
//     outside 2000..2100 (e.g. a millisecond value) are rejected
//     instead of stored as a far-future date.
//   - Price ids are own-property lookups: an id named like an
//     Object.prototype member ("toString", "__proto__", ...) is an
//     unknown price unless configured, and a configured one still maps.
//   - The provider event timestamp (Stripe `created`, Paddle
//     `occurred_at`) is carried as providerEventAt so the FSM can
//     ignore out-of-order deliveries older than the last applied
//     event; an invalid timestamp is dropped, never stored as a
//     far-future watermark.
//   - Unknown event types and malformed payloads return
//     { ignored: reason } and never throw: the endpoint can 200 them
//     (retrying will not fix them) and log the reason.
import { TIERS } from "./checkout.mjs";

const PRICE_ENV_PREFIX = { stripe: "STRIPE_PRICE_", paddle: "PADDLE_PRICE_" };
const MIN_PERIOD_SEC = Date.UTC(2000, 0, 1) / 1000;
const MAX_PERIOD_SEC = Date.UTC(2100, 0, 1) / 1000;

/**
 * priceId -> tier, from the env vars checkout.mjs already requires
 * (STRIPE_PRICE_ALWAYS_ON etc.). A price id configured for two tiers
 * is ambiguous and dropped rather than resolved by iteration order.
 */
export function priceTierMap(provider, env = process.env) {
  const prefix = Object.hasOwn(PRICE_ENV_PREFIX, provider ?? "")
    ? PRICE_ENV_PREFIX[provider] : undefined;
  if (!prefix || !env) return {};
  const map = {};
  const ambiguous = new Set();
  for (const tier of Object.keys(TIERS)) {
    const raw = env[prefix + tier.replaceAll("-", "_").toUpperCase()];
    // Trim like checkout.mjs: a padded env value must still match the
    // bare price id in the webhook payload, or provisioning is ignored.
    const priceId = typeof raw === "string" ? raw.trim() : "";
    if (!priceId || /[\s\u0000-\u001f\u007f]/.test(priceId)) continue;
    if (Object.hasOwn(map, priceId)) ambiguous.add(priceId);
    // defineProperty, not assignment: map["__proto__"] = tier would set
    // the prototype and silently drop the configured price, while
    // checkout.mjs reported the same config enabled.
    else Object.defineProperty(map, priceId,
      { value: tier, enumerable: true, writable: true, configurable: true });
  }
  for (const priceId of ambiguous) delete map[priceId];
  return map;
}

const ignored = (reason) => ({ ignored: reason });
const str = (v) => (typeof v === "string" && v ? v : undefined);
// Provider ids arrive as a string, or as an expanded object with .id.
const refId = (v) => str(v) ?? str(v?.id);

function accountId(v) {
  const s = str(v)?.trim();
  return s && s.length <= 128 && !/[\s\u0000-\u001f]/.test(s) ? s : undefined;
}

/** Stripe unix-seconds period end -> ISO, or null if present-but-invalid. */
function periodEndFromUnixSec(v) {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v)
      || v < MIN_PERIOD_SEC || v > MAX_PERIOD_SEC) return null;
  return new Date(v * 1000).toISOString();
}

/** Paddle ISO period end -> normalized ISO, or null if present-but-invalid. */
function periodEndFromIso(v) {
  if (v === undefined || v === null) return undefined;
  const ms = typeof v === "string" ? Date.parse(v) : NaN;
  if (!Number.isFinite(ms) || ms / 1000 < MIN_PERIOD_SEC || ms / 1000 > MAX_PERIOD_SEC) {
    return null;
  }
  return new Date(ms).toISOString();
}

/** Resolve the single tier across subscription items, or an ignore reason. */
function tierFromPrices(priceIds, priceToTier) {
  const tiers = new Set();
  for (const priceId of priceIds) {
    // Own-property lookup only: an unconfigured price id named
    // "toString"/"constructor"/"__proto__" must not resolve through
    // Object.prototype into a function/object "tier" that bypasses the
    // unknown-price guard and throws downstream in applyBillingEvent.
    const tier = priceId && Object.hasOwn(priceToTier, priceId)
      ? priceToTier[priceId] : undefined;
    if (!tier || !Object.hasOwn(TIERS, tier)) {
      return { reason: `unknown price id: ${String(priceId)}` };
    }
    tiers.add(tier);
  }
  if (tiers.size === 0) return { reason: "subscription carries no price id" };
  if (tiers.size > 1) return { reason: `ambiguous tiers in one subscription: ${[...tiers].join(", ")}` };
  return { tier: [...tiers][0] };
}

function event(fields) {
  return { event: Object.fromEntries(
    Object.entries(fields).filter(([, v]) => v !== undefined)) };
}

function normalizeStripe(payload, env, livemode) {
  const id = str(payload?.id);
  const type = str(payload?.type);
  const obj = payload?.data?.object;
  if (!id || !type || !obj || typeof obj !== "object") {
    return ignored("malformed stripe payload: needs id, type, data.object");
  }
  if (typeof livemode === "boolean" && typeof payload.livemode === "boolean"
      && payload.livemode !== livemode) {
    return ignored(`livemode mismatch: endpoint expects ${livemode}, event is ${payload.livemode}`);
  }
  const base = { id, provider: "stripe",
    providerEventAt: periodEndFromUnixSec(payload.created) ?? undefined };

  if (type.startsWith("customer.subscription.")) {
    const common = {
      ...base,
      accountId: accountId(obj.metadata?.accountId),
      providerCustomerId: refId(obj.customer),
      providerSubscriptionId: refId(obj.id),
    };
    // No subscription id: the record could never be matched by later
    // events or stale-guarded. Real payloads always carry it.
    if (!common.providerSubscriptionId) {
      return ignored("subscription event carries no subscription id");
    }
    if (type === "customer.subscription.deleted" || obj.status === "canceled"
        || obj.status === "incomplete_expired") {
      return event({ ...common, type: "subscription_deleted" });
    }
    if (obj.status === "past_due" || obj.status === "unpaid") {
      return event({ ...common, type: "payment_failed" });
    }
    if (obj.status === "paused") {
      return event({ ...common, type: "subscription_paused" });
    }
    if (type !== "customer.subscription.created"
        && type !== "customer.subscription.updated") {
      return ignored(`unhandled stripe event type: ${type}`);
    }
    if (obj.status !== "active" && obj.status !== "trialing") {
      return ignored(`subscription status ${String(obj.status)} does not provision`);
    }
    if (!common.accountId) return ignored("subscription event carries no metadata.accountId");
    const priceIds = (Array.isArray(obj.items?.data) ? obj.items.data : [])
      .map((item) => refId(item?.price));
    const { tier, reason } = tierFromPrices(priceIds, priceTierMap("stripe", env));
    if (!tier) return ignored(reason);
    const currentPeriodEnd = periodEndFromUnixSec(
      obj.current_period_end ?? obj.items?.data?.[0]?.current_period_end);
    if (currentPeriodEnd === null) return ignored("invalid current_period_end");
    return event({
      ...common,
      type: type.endsWith(".created") ? "subscription_created" : "subscription_updated",
      tier, currentPeriodEnd,
    });
  }

  switch (type) {
    case "checkout.session.completed": {
      if (obj.payment_status !== "paid" && obj.payment_status !== "no_payment_required") {
        return ignored(`checkout session not paid (payment_status=${String(obj.payment_status)})`);
      }
      const fromRef = accountId(obj.client_reference_id);
      const fromMeta = accountId(obj.metadata?.accountId);
      if (fromRef && fromMeta && fromRef !== fromMeta) {
        return ignored("ambiguous account: client_reference_id != metadata.accountId");
      }
      if (!fromRef && !fromMeta) return ignored("checkout session carries no account id");
      if (!Object.hasOwn(TIERS, obj.metadata?.tier ?? "")) {
        return ignored(`checkout session metadata tier is not a known tier: ${String(obj.metadata?.tier)}`);
      }
      // A one-off checkout (mode=payment) is not a subscription: it must
      // not provision a hosted tier. Subscription checkouts carry the
      // subscription id (and subscription.created re-provisions anyway).
      if (!refId(obj.subscription)) {
        return ignored("checkout session is not a subscription checkout (no subscription id)");
      }
      return event({
        ...base, type: "checkout_completed",
        accountId: fromRef ?? fromMeta, tier: obj.metadata.tier,
        providerCustomerId: refId(obj.customer),
        providerSubscriptionId: refId(obj.subscription),
      });
    }
    case "invoice.payment_failed":
    case "invoice.paid":
    case "invoice.payment_succeeded": {
      // A one-off/manual invoice is not a subscription renewal: paying
      // it must not clear a past_due grace, failing it must not start
      // one. Only subscription-linked invoices drive the FSM (the
      // Paddle transaction.completed guard, applied symmetrically).
      const providerSubscriptionId = refId(obj.subscription)
        ?? refId(obj.parent?.subscription_details?.subscription);
      if (!providerSubscriptionId) {
        return ignored(`${type} is not a subscription invoice (no subscription id)`);
      }
      const currentPeriodEnd = periodEndFromUnixSec(obj.lines?.data?.[0]?.period?.end);
      if (currentPeriodEnd === null) return ignored("invalid invoice period end");
      return event({
        ...base,
        type: type === "invoice.payment_failed" ? "payment_failed" : "payment_succeeded",
        accountId: accountId(obj.metadata?.accountId),
        providerCustomerId: refId(obj.customer),
        providerSubscriptionId,
        currentPeriodEnd: type === "invoice.payment_failed" ? undefined : currentPeriodEnd,
      });
    }
    case "charge.dispute.created":
      return event({
        ...base, type: "dispute_opened",
        accountId: accountId(obj.metadata?.accountId),
        providerCustomerId: refId(obj.customer),
        providerChargeId: refId(obj.charge),
      });
    default:
      return ignored(`unhandled stripe event type: ${type}`);
  }
}

function normalizePaddle(payload, env) {
  const id = str(payload?.event_id);
  const type = str(payload?.event_type);
  const data = payload?.data;
  if (!id || !type || !data || typeof data !== "object") {
    return ignored("malformed paddle payload: needs event_id, event_type, data");
  }
  const base = { id, provider: "paddle",
    providerEventAt: periodEndFromIso(payload.occurred_at) ?? undefined };

  if (type.startsWith("subscription.")) {
    const common = {
      ...base,
      accountId: accountId(data.custom_data?.accountId),
      providerCustomerId: refId(data.customer_id),
      providerSubscriptionId: refId(data.id),
    };
    if (!common.providerSubscriptionId) {
      return ignored("subscription event carries no subscription id");
    }
    if (type === "subscription.canceled" || data.status === "canceled") {
      return event({ ...common, type: "subscription_deleted" });
    }
    if (data.status === "past_due") return event({ ...common, type: "payment_failed" });
    if (type === "subscription.paused" || data.status === "paused") {
      return event({ ...common, type: "subscription_paused" });
    }
    if (type !== "subscription.created" && type !== "subscription.activated"
        && type !== "subscription.updated" && type !== "subscription.resumed") {
      return ignored(`unhandled paddle event type: ${type}`);
    }
    if (data.status !== "active" && data.status !== "trialing") {
      return ignored(`subscription status ${String(data.status)} does not provision`);
    }
    if (!common.accountId) return ignored("subscription event carries no custom_data.accountId");
    const priceIds = (Array.isArray(data.items) ? data.items : [])
      .map((item) => refId(item?.price));
    const { tier, reason } = tierFromPrices(priceIds, priceTierMap("paddle", env));
    if (!tier) return ignored(reason);
    const currentPeriodEnd = periodEndFromIso(data.current_billing_period?.ends_at);
    if (currentPeriodEnd === null) return ignored("invalid current_billing_period.ends_at");
    return event({
      ...common,
      type: type === "subscription.updated" || type === "subscription.resumed"
        ? "subscription_updated" : "subscription_created",
      tier, currentPeriodEnd,
    });
  }

  switch (type) {
    case "transaction.payment_failed":
      // Same guard as transaction.completed below: a one-off purchase
      // failing is not a subscription payment failure.
      if (!refId(data.subscription_id)) {
        return ignored("transaction.payment_failed without subscription_id is not a subscription payment failure");
      }
      return event({
        ...base, type: "payment_failed",
        accountId: accountId(data.custom_data?.accountId),
        providerCustomerId: refId(data.customer_id),
        providerSubscriptionId: refId(data.subscription_id),
      });
    case "transaction.completed": {
      // A one-off purchase is not an entitlement; only subscription
      // transactions renew one.
      if (!refId(data.subscription_id)) {
        return ignored("transaction.completed without subscription_id is not an entitlement renewal");
      }
      const currentPeriodEnd = periodEndFromIso(data.billing_period?.ends_at);
      if (currentPeriodEnd === null) return ignored("invalid billing_period.ends_at");
      return event({
        ...base, type: "payment_succeeded",
        accountId: accountId(data.custom_data?.accountId),
        providerCustomerId: refId(data.customer_id),
        providerSubscriptionId: refId(data.subscription_id),
        currentPeriodEnd,
      });
    }
    default:
      return ignored(`unhandled paddle event type: ${type}`);
  }
}

/**
 * Translate one signature-verified provider webhook payload into an
 * entitlement event for applyBillingEvent / EntitlementStore.applyEvent.
 * Returns { event } or { ignored: reason }; never throws on bad input.
 * `livemode` (Stripe only): when the endpoint declares which mode it
 * serves, events from the other mode are ignored, so a test-mode event
 * can never provision a live entitlement or vice versa.
 */
export function normalizeWebhookEvent({ provider, payload, env = process.env, livemode } = {}) {
  if (provider === "stripe") return normalizeStripe(payload, env, livemode);
  if (provider === "paddle") return normalizePaddle(payload, env);
  return ignored(`unknown provider: ${String(provider)}`);
}
