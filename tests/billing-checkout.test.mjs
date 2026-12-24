// Checkout stub: disabled by default, no network, no secrets.
// The hosted tier is waitlist-only (docs/entitlements.md); this proves a
// stray env var can never start charging anyone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TIERS, BillingDisabledError, billingStatus, createCheckoutSession } from "../daemon/billing/checkout.mjs";

test("tiers match the monetization spec", () => {
  assert.deepEqual(
    Object.fromEntries(Object.entries(TIERS).map(([k, v]) => [k, [v.priceUsdMonthly, v.seats, v.concurrentRuns, v.workspaceGb]])),
    { "always-on": [19, 1, 2, 20], pro: [49, 3, 6, 100], team: [149, 10, 12, 300] },
  );
});

test("disabled unless WINKIT_BILLING names stripe or paddle", async () => {
  for (const env of [{}, { WINKIT_BILLING: "" }, { WINKIT_BILLING: "off" }, { WINKIT_BILLING: "lemonsqueezy" }]) {
    assert.equal(billingStatus(env).enabled, false);
    await assert.rejects(
      createCheckoutSession({ tier: "always-on", email: "a@example.com" }, env),
      (e) => e instanceof BillingDisabledError && e.code === "BILLING_DISABLED",
    );
  }
});

test("disabled when provider named but secret or price env missing", async () => {
  const cases = [
    { WINKIT_BILLING: "stripe" },
    { WINKIT_BILLING: "stripe", STRIPE_SECRET_KEY: "fixture-not-a-real-key" },
    { WINKIT_BILLING: "paddle", PADDLE_PRICE_ALWAYS_ON: "pri_fixture" },
    { WINKIT_BILLING: "paddle", PADDLE_API_KEY: "fixture-not-a-real-key" },
  ];
  for (const env of cases) {
    assert.equal(billingStatus(env).enabled, false);
    assert.ok(billingStatus(env).missing.length > 0);
    await assert.rejects(createCheckoutSession({ tier: "always-on", email: "a@example.com" }, env), BillingDisabledError);
  }
});

test("billingStatus never leaks secret values", () => {
  const status = billingStatus({ WINKIT_BILLING: "stripe", STRIPE_SECRET_KEY: "fixture-secret-value" });
  assert.ok(!JSON.stringify(status).includes("fixture-secret-value"));
});

test("fully configured still makes no network call and charges nobody", async () => {
  let fetchCalls = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { fetchCalls++; throw new Error("network must not be called"); };
  try {
    for (const env of [
      { WINKIT_BILLING: "stripe", STRIPE_SECRET_KEY: "fixture", STRIPE_PRICE_ALWAYS_ON: "price_fixture" },
      { WINKIT_BILLING: "paddle", PADDLE_API_KEY: "fixture", PADDLE_PRICE_TEAM: "pri_fixture" },
    ]) {
      const tier = env.WINKIT_BILLING === "stripe" ? "always-on" : "team";
      const r = await createCheckoutSession({ tier, email: "a@example.com" }, env);
      assert.equal(r.ok, false);
      assert.equal(r.code, "CHECKOUT_NOT_IMPLEMENTED");
      assert.equal(r.provider, env.WINKIT_BILLING);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(fetchCalls, 0);
});

test("unknown tier and invalid email are rejected before billing state", async () => {
  await assert.rejects(createCheckoutSession({ tier: "enterprise", email: "a@example.com" }, {}), TypeError);
  await assert.rejects(createCheckoutSession({ tier: "pro", email: "not-an-email" }, {}), TypeError);
  await assert.rejects(createCheckoutSession({}, {}), TypeError);
});

test("whitespace-only secret or price env is missing, not configured", async () => {
  const env = {
    WINKIT_BILLING: "stripe", STRIPE_SECRET_KEY: "   ",
    STRIPE_PRICE_ALWAYS_ON: " ", STRIPE_PRICE_PRO: "\t", STRIPE_PRICE_TEAM: "\n",
  };
  const status = billingStatus(env);
  assert.equal(status.enabled, false);
  assert.deepEqual(status.missing, [
    "STRIPE_SECRET_KEY", "STRIPE_PRICE_ALWAYS_ON", "STRIPE_PRICE_PRO", "STRIPE_PRICE_TEAM",
  ]);
  await assert.rejects(createCheckoutSession({ tier: "team", email: "a@example.com" }, env), BillingDisabledError);
});

test("same price id for multiple tiers disables billing (webhook could not resolve the tier)", async () => {
  const env = {
    WINKIT_BILLING: "stripe", STRIPE_SECRET_KEY: "fixture",
    STRIPE_PRICE_ALWAYS_ON: "price_same", STRIPE_PRICE_PRO: " price_same ", STRIPE_PRICE_TEAM: "price_team",
  };
  const status = billingStatus(env);
  assert.equal(status.enabled, false);
  assert.ok(status.problems.some((p) => p.includes("STRIPE_PRICE_ALWAYS_ON") && p.includes("STRIPE_PRICE_PRO")));
  assert.ok(!JSON.stringify(status).includes("price_same"), "status must not echo price ids");
  await assert.rejects(
    createCheckoutSession({ tier: "pro", email: "a@example.com" }, env),
    (e) => e instanceof BillingDisabledError && !e.message.includes("price_same"),
  );
});

test("secret or price env with internal whitespace/control chars is a config problem", async () => {
  const env = {
    WINKIT_BILLING: "paddle", PADDLE_API_KEY: "fix ture",
    PADDLE_PRICE_ALWAYS_ON: "pri ao", PADDLE_PRICE_PRO: "pri_pro", PADDLE_PRICE_TEAM: "pri_team",
  };
  const status = billingStatus(env);
  assert.equal(status.enabled, false);
  assert.ok(status.problems.some((p) => p.includes("PADDLE_API_KEY")));
  assert.ok(status.problems.some((p) => p.includes("PADDLE_PRICE_ALWAYS_ON")));
  await assert.rejects(createCheckoutSession({ tier: "pro", email: "a@example.com" }, env), BillingDisabledError);
});
