// Webhook payload -> entitlement event translation (docs/entitlements.md
// step 2 seam). Signature verification happens before this; translation
// must never guess a tier or account: unknown price / missing account /
// ambiguous items are ignored with a reason, never provisioned.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeWebhookEvent, priceTierMap } from "../daemon/billing/webhook-events.mjs";
import { EntitlementStore } from "../daemon/billing/entitlements.mjs";

const ENV = {
  STRIPE_PRICE_ALWAYS_ON: "price_ao", STRIPE_PRICE_PRO: "price_pro",
  STRIPE_PRICE_TEAM: "price_team",
  PADDLE_PRICE_ALWAYS_ON: "pri_ao", PADDLE_PRICE_PRO: "pri_pro",
  PADDLE_PRICE_TEAM: "pri_team",
};
const PERIOD_END_SEC = 1798761600; // 2027-01-01T00:00:00Z

const stripeSub = (type, over = {}) => ({
  id: "evt_s1", type, livemode: false,
  data: { object: {
    id: "sub_1", customer: "cus_1", status: "active",
    metadata: { accountId: "acct_1" },
    current_period_end: PERIOD_END_SEC,
    items: { data: [{ price: { id: "price_pro" } }] },
    ...over,
  } },
});

test("priceTierMap reads the same env names checkout.mjs requires", () => {
  assert.deepEqual(priceTierMap("stripe", ENV),
    { price_ao: "always-on", price_pro: "pro", price_team: "team" });
  assert.deepEqual(priceTierMap("paddle", ENV),
    { pri_ao: "always-on", pri_pro: "pro", pri_team: "team" });
  assert.deepEqual(priceTierMap("stripe", {}), {});
  assert.deepEqual(priceTierMap("bogus", ENV), {});
  // Same price id configured for two tiers is ambiguous: dropped, not guessed.
  assert.deepEqual(
    priceTierMap("stripe", { STRIPE_PRICE_PRO: "price_x", STRIPE_PRICE_TEAM: "price_x" }),
    {});
});

test("stripe subscription.created -> subscription_created, tier from price id", () => {
  const r = normalizeWebhookEvent({
    provider: "stripe", payload: stripeSub("customer.subscription.created"), env: ENV });
  assert.equal(r.ignored, undefined);
  assert.deepEqual(r.event, {
    id: "evt_s1", type: "subscription_created", provider: "stripe",
    accountId: "acct_1", tier: "pro",
    providerCustomerId: "cus_1", providerSubscriptionId: "sub_1",
    currentPeriodEnd: "2027-01-01T00:00:00.000Z",
  });
});

test("unknown price id is ignored, never defaulted to a tier", () => {
  const p = stripeSub("customer.subscription.created",
    { items: { data: [{ price: { id: "price_unknown" } }] } });
  const r = normalizeWebhookEvent({ provider: "stripe", payload: p, env: ENV });
  assert.equal(r.event, undefined);
  assert.match(r.ignored, /unknown price/);
});

test("two different tier prices in one subscription is ambiguous -> ignored", () => {
  const p = stripeSub("customer.subscription.updated", {
    items: { data: [{ price: { id: "price_pro" } }, { price: { id: "price_team" } }] } });
  const r = normalizeWebhookEvent({ provider: "stripe", payload: p, env: ENV });
  assert.equal(r.event, undefined);
  assert.match(r.ignored, /ambiguous/);
});

test("stripe subscription.updated: past_due -> payment_failed, canceled -> deleted", () => {
  const pastDue = normalizeWebhookEvent({ provider: "stripe", env: ENV,
    payload: stripeSub("customer.subscription.updated", { status: "past_due" }) });
  assert.equal(pastDue.event.type, "payment_failed");
  const canceled = normalizeWebhookEvent({ provider: "stripe", env: ENV,
    payload: stripeSub("customer.subscription.updated", { status: "canceled" }) });
  assert.equal(canceled.event.type, "subscription_deleted");
  const deleted = normalizeWebhookEvent({ provider: "stripe", env: ENV,
    payload: stripeSub("customer.subscription.deleted") });
  assert.equal(deleted.event.type, "subscription_deleted");
});

test("stripe invoice + dispute events carry subscription/customer for store lookup", () => {
  const failed = normalizeWebhookEvent({ provider: "stripe", env: ENV, payload: {
    id: "evt_i1", type: "invoice.payment_failed",
    data: { object: { id: "in_1", customer: "cus_1", subscription: "sub_1" } } } });
  assert.equal(failed.event.type, "payment_failed");
  assert.equal(failed.event.providerSubscriptionId, "sub_1");
  assert.equal(failed.event.accountId, undefined);

  const paid = normalizeWebhookEvent({ provider: "stripe", env: ENV, payload: {
    id: "evt_i2", type: "invoice.paid",
    data: { object: { id: "in_2", customer: "cus_1", subscription: "sub_1",
      lines: { data: [{ period: { end: PERIOD_END_SEC } }] } } } } });
  assert.equal(paid.event.type, "payment_succeeded");
  assert.equal(paid.event.currentPeriodEnd, "2027-01-01T00:00:00.000Z");

  const dispute = normalizeWebhookEvent({ provider: "stripe", env: ENV, payload: {
    id: "evt_d1", type: "charge.dispute.created",
    data: { object: { id: "dp_1", charge: "ch_1", customer: "cus_1" } } } });
  assert.equal(dispute.event.type, "dispute_opened");
  assert.equal(dispute.event.providerCustomerId, "cus_1");
});

test("stripe checkout.session.completed: only paid + server-set tier/account", () => {
  const base = { id: "evt_c1", type: "checkout.session.completed",
    data: { object: { id: "cs_1", customer: "cus_1", subscription: "sub_1",
      payment_status: "paid", client_reference_id: "acct_1",
      metadata: { tier: "always-on" } } } };
  const ok = normalizeWebhookEvent({ provider: "stripe", payload: base, env: ENV });
  assert.equal(ok.event.type, "checkout_completed");
  assert.equal(ok.event.tier, "always-on");
  assert.equal(ok.event.accountId, "acct_1");

  const unpaid = structuredClone(base);
  unpaid.data.object.payment_status = "unpaid";
  assert.match(normalizeWebhookEvent(
    { provider: "stripe", payload: unpaid, env: ENV }).ignored, /not paid/);

  const badTier = structuredClone(base);
  badTier.data.object.metadata.tier = "enterprise-unlimited";
  assert.match(normalizeWebhookEvent(
    { provider: "stripe", payload: badTier, env: ENV }).ignored, /tier/);
});

test("paddle subscription + transaction events", () => {
  const created = normalizeWebhookEvent({ provider: "paddle", env: ENV, payload: {
    event_id: "evt_p1", event_type: "subscription.created",
    data: { id: "sub_p1", customer_id: "ctm_1", status: "active",
      custom_data: { accountId: "acct_1" },
      current_billing_period: { ends_at: "2027-01-01T00:00:00Z" },
      items: [{ price: { id: "pri_team" } }] } } });
  assert.equal(created.event.type, "subscription_created");
  assert.equal(created.event.tier, "team");
  assert.equal(created.event.currentPeriodEnd, "2027-01-01T00:00:00.000Z");
  assert.equal(created.event.providerCustomerId, "ctm_1");

  const failed = normalizeWebhookEvent({ provider: "paddle", env: ENV, payload: {
    event_id: "evt_p2", event_type: "transaction.payment_failed",
    data: { id: "txn_1", customer_id: "ctm_1", subscription_id: "sub_p1" } } });
  assert.equal(failed.event.type, "payment_failed");
  assert.equal(failed.event.providerSubscriptionId, "sub_p1");

  const canceled = normalizeWebhookEvent({ provider: "paddle", env: ENV, payload: {
    event_id: "evt_p3", event_type: "subscription.canceled",
    data: { id: "sub_p1", customer_id: "ctm_1", status: "canceled",
      custom_data: { accountId: "acct_1" }, items: [{ price: { id: "pri_team" } }] } } });
  assert.equal(canceled.event.type, "subscription_deleted");
});

test("malformed / unknown / wrong-provider payloads are ignored, never throw", () => {
  for (const args of [
    { provider: "stripe", payload: null, env: ENV },
    { provider: "stripe", payload: {}, env: ENV },
    { provider: "stripe", payload: { id: "e", type: "ping" }, env: ENV },
    { provider: "paddle", payload: { event_id: "e", event_type: "ping", data: {} }, env: ENV },
    { provider: "bogus", payload: stripeSub("customer.subscription.created"), env: ENV },
    // Provisioning without an account id must not invent one.
    { provider: "stripe", env: ENV,
      payload: stripeSub("customer.subscription.created", { metadata: {} }) },
    // Millisecond period end (wrong unit) is rejected, not stored as year 58795.
    { provider: "stripe", env: ENV,
      payload: stripeSub("customer.subscription.created",
        { current_period_end: PERIOD_END_SEC * 1000 }) },
  ]) {
    const r = normalizeWebhookEvent(args);
    assert.equal(r.event, undefined, JSON.stringify(args.payload)?.slice(0, 80));
    assert.equal(typeof r.ignored, "string");
  }
});

test("livemode mismatch is ignored when the endpoint declares its mode", () => {
  const r = normalizeWebhookEvent({ provider: "stripe", env: ENV, livemode: true,
    payload: stripeSub("customer.subscription.created") }); // payload livemode:false
  assert.match(r.ignored, /livemode/);
});

test("end to end: normalized events drive EntitlementStore, dispute finds by customer", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-wh-"));
  const store = new EntitlementStore(path.join(dir, "entitlements.json"));
  const now = new Date("2026-12-20T00:00:00Z");
  const created = normalizeWebhookEvent({ provider: "stripe", env: ENV,
    payload: stripeSub("customer.subscription.created") });
  assert.equal(store.applyEvent(created.event, now).applied, true);
  assert.equal(store.get("acct_1").tier, "pro");

  // Dispute carries no accountId/subscription — customer id is the only link.
  const dispute = normalizeWebhookEvent({ provider: "stripe", env: ENV, payload: {
    id: "evt_d9", type: "charge.dispute.created",
    data: { object: { id: "dp_9", charge: "ch_9", customer: "cus_1" } } } });
  const r = store.applyEvent(dispute.event, now);
  assert.equal(r.applied, true);
  assert.equal(store.get("acct_1").status, "suspended");
});

test("non-subscription payment events never drive the entitlement FSM", () => {
  // A one-off/manual Stripe invoice carries no subscription id: paying it
  // must not clear a past_due grace, and failing it must not start one.
  // (Paddle transaction.completed already had this guard; its
  // payment_failed sibling and the Stripe invoice/checkout paths did not.)
  for (const type of ["invoice.paid", "invoice.payment_succeeded", "invoice.payment_failed"]) {
    const r = normalizeWebhookEvent({ provider: "stripe", env: ENV, payload: {
      id: "evt_oneoff", type,
      data: { object: { id: "in_oneoff", customer: "cus_1", billing_reason: "manual",
        lines: { data: [{ period: { end: PERIOD_END_SEC } }] } } } } });
    assert.equal(r.event, undefined, type);
    assert.match(r.ignored, /not a subscription/, type);
  }
  // Paddle one-off transaction failure: no subscription_id, no FSM event.
  const paddleFail = normalizeWebhookEvent({ provider: "paddle", env: ENV, payload: {
    event_id: "evt_p_oneoff", event_type: "transaction.payment_failed",
    data: { id: "txn_oneoff", customer_id: "ctm_1", custom_data: { accountId: "acct_1" } } } });
  assert.equal(paddleFail.event, undefined);
  assert.match(paddleFail.ignored, /not a subscription/);
  // Stripe one-off checkout (mode=payment, no subscription) must not
  // provision a hosted tier, even with server-set tier metadata.
  const checkout = normalizeWebhookEvent({ provider: "stripe", env: ENV, payload: {
    id: "evt_cs_oneoff", type: "checkout.session.completed",
    data: { object: { id: "cs_oneoff", mode: "payment", customer: "cus_9",
      payment_status: "paid", client_reference_id: "acct_9",
      metadata: { tier: "team" } } } } });
  assert.equal(checkout.event, undefined);
  assert.match(checkout.ignored, /not a subscription/);
  // Subscription-linked variants still flow (new-API parent shape included).
  const linked = normalizeWebhookEvent({ provider: "stripe", env: ENV, payload: {
    id: "evt_linked", type: "invoice.paid",
    data: { object: { id: "in_3", customer: "cus_1",
      parent: { subscription_details: { subscription: "sub_1" } },
      lines: { data: [{ period: { end: PERIOD_END_SEC } }] } } } } });
  assert.equal(linked.event.type, "payment_succeeded");
  assert.equal(linked.event.providerSubscriptionId, "sub_1");
});

test("priceTierMap trims padded price env values so they match webhook payload ids", () => {
  assert.deepEqual(
    priceTierMap("stripe", { STRIPE_PRICE_ALWAYS_ON: " price_ao\n", STRIPE_PRICE_PRO: "price_pro" }),
    { price_ao: "always-on", price_pro: "pro" },
  );
});

test("paused subscriptions normalize to subscription_paused, resumed to updated", () => {
  // Paddle: dedicated subscription.paused event, and status=paused on updated.
  for (const [event_type, id] of [["subscription.paused", "evt_pp"], ["subscription.updated", "evt_pu"]]) {
    const r = normalizeWebhookEvent({ provider: "paddle", env: ENV, payload: {
      event_id: id, event_type,
      data: { id: "sub_1", status: "paused", customer_id: "ctm_1",
        custom_data: { accountId: "acct_1" },
        items: [{ price: { id: "pri_pro" } }] } } });
    assert.equal(r.event?.type, "subscription_paused", event_type);
    assert.equal(r.event.providerSubscriptionId, "sub_1");
  }
  // Stripe: status=paused on subscription.updated.
  const s = normalizeWebhookEvent({ provider: "stripe", env: ENV,
    payload: stripeSub("customer.subscription.updated", { status: "paused" }) });
  assert.equal(s.event?.type, "subscription_paused");
  // Paddle resume: subscription.resumed with active status re-provisions
  // the tier from the price id like subscription.updated.
  const resumed = normalizeWebhookEvent({ provider: "paddle", env: ENV, payload: {
    event_id: "evt_pr", event_type: "subscription.resumed",
    data: { id: "sub_1", status: "active", customer_id: "ctm_1",
      custom_data: { accountId: "acct_1" },
      current_billing_period: { ends_at: "2027-02-01T00:00:00Z" },
      items: [{ price: { id: "pri_pro" } }] } } });
  assert.equal(resumed.event?.type, "subscription_updated");
  assert.equal(resumed.event.tier, "pro");
});

test("subscription events without a subscription id are ignored, never provisioned", () => {
  // Without the id the record can never be matched by later events or
  // stale-guarded; real provider payloads always carry it.
  const stripeCreated = stripeSub("customer.subscription.created", { id: undefined });
  assert.match(normalizeWebhookEvent(
    { provider: "stripe", payload: stripeCreated, env: ENV }).ignored,
    /no subscription id/);
  const stripeDeleted = stripeSub("customer.subscription.deleted", { id: undefined });
  assert.match(normalizeWebhookEvent(
    { provider: "stripe", payload: stripeDeleted, env: ENV }).ignored,
    /no subscription id/);
  const paddle = (event_type) => ({ event_id: "evt_p9", event_type, data: {
    status: "active", customer_id: "ctm_1",
    custom_data: { accountId: "acct_1" },
    items: [{ price: { id: "pri_pro" } }] } });
  for (const type of ["subscription.created", "subscription.canceled"]) {
    assert.match(normalizeWebhookEvent(
      { provider: "paddle", payload: paddle(type), env: ENV }).ignored,
      /no subscription id/, type);
  }
});

test("inherited-property price ids are unknown prices, never a guessed tier", () => {
  // priceToTier was a plain object: "toString"/"constructor"/"__proto__"
  // resolved through Object.prototype, bypassed the unknown-price guard,
  // and produced an event whose tier was a function/object — which then
  // threw in applyBillingEvent instead of being ignored with a reason.
  for (const priceId of ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf"]) {
    const p = stripeSub("customer.subscription.created",
      { items: { data: [{ price: { id: priceId } }] } });
    const r = normalizeWebhookEvent({ provider: "stripe", payload: p, env: ENV });
    assert.match(r.ignored, /unknown price id/, priceId);
    assert.equal(r.event, undefined, priceId);
  }
  const paddle = normalizeWebhookEvent({ provider: "paddle", env: ENV, payload: {
    event_id: "evt_proto", event_type: "subscription.created",
    data: { id: "sub_1", status: "active", customer_id: "ctm_1",
      custom_data: { accountId: "acct_1" },
      items: [{ price: { id: "toString" } }] } } });
  assert.match(paddle.ignored, /unknown price id/);
});

test("a configured __proto__ price id maps to its tier instead of vanishing", () => {
  // Assigning map["__proto__"] on a plain object sets the prototype, so
  // the configured price silently dropped while checkout reported the
  // config enabled — a paid checkout would never provision.
  const map = priceTierMap("stripe", { STRIPE_PRICE_PRO: "__proto__" });
  assert.equal(Object.hasOwn(map, "__proto__"), true);
  assert.equal(map["__proto__"], "pro");
  const p = stripeSub("customer.subscription.created",
    { items: { data: [{ price: { id: "__proto__" } }] } });
  const r = normalizeWebhookEvent({ provider: "stripe", payload: p,
    env: { STRIPE_PRICE_PRO: "__proto__" } });
  assert.equal(r.event?.tier, "pro");
  // Same id on two tiers is still ambiguous and dropped.
  const dup = priceTierMap("stripe",
    { STRIPE_PRICE_PRO: "__proto__", STRIPE_PRICE_TEAM: "__proto__" });
  assert.equal(Object.hasOwn(dup, "__proto__"), false);
});

test("provider event timestamps are carried for out-of-order guarding", () => {
  const stripe = stripeSub("customer.subscription.created");
  stripe.created = 1798761600; // 2027-01-01T00:00:00Z
  const r = normalizeWebhookEvent({ provider: "stripe", payload: stripe, env: ENV });
  assert.equal(r.event.providerEventAt, "2027-01-01T00:00:00.000Z");
  // Millisecond-shaped or garbage created: dropped, never stored as a
  // far-future watermark that would block every later event.
  for (const created of [1798761600000, "soon", -5]) {
    const p = stripeSub("customer.subscription.created");
    p.created = created;
    const bad = normalizeWebhookEvent({ provider: "stripe", payload: p, env: ENV });
    assert.equal(bad.event.providerEventAt, undefined, String(created));
  }
  const paddle = normalizeWebhookEvent({ provider: "paddle", env: ENV, payload: {
    event_id: "evt_p9", event_type: "subscription.created",
    occurred_at: "2027-01-01T00:00:00.000Z",
    data: { id: "sub_9", customer_id: "ctm_9", status: "active",
      custom_data: { accountId: "acct_9" },
      current_billing_period: { ends_at: "2027-02-01T00:00:00.000Z" },
      items: [{ price: { id: "pri_pro" } }] },
  } });
  assert.equal(paddle.event.providerEventAt, "2027-01-01T00:00:00.000Z");
});
