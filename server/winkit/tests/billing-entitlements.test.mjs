// Entitlement FSM per docs/entitlements.md: webhook-driven transitions,
// idempotent on provider event id, 7-day grace, 30-day retention,
// downgrade at period end, signature verification before trust.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  GRACE_DAYS, RETENTION_DAYS,
  applyBillingEvent, applyDueChanges, canStartRun,
  verifyWebhookSignature, EntitlementStore,
} from "../daemon/billing/entitlements.mjs";

const T0 = new Date("2027-01-01T00:00:00Z");
const days = (n) => new Date(T0.getTime() + n * 86400e3);
const created = (over = {}) => ({
  id: "evt_1", type: "subscription_created", accountId: "acct_1",
  tier: "always-on", provider: "paddle",
  providerCustomerId: "ctm_1", providerSubscriptionId: "sub_1",
  currentPeriodEnd: days(30).toISOString(), ...over,
});

test("subscription_created provisions active record with tier limits copied", () => {
  const { record, applied } = applyBillingEvent(null, created(), T0);
  assert.equal(applied, true);
  assert.equal(record.status, "active");
  assert.deepEqual(
    [record.seats, record.concurrentRuns, record.workspaceGb], [1, 2, 20]);
  assert.equal(record.graceUntil, null);
});

test("duplicate provider event id is a no-op (webhook retry safety)", () => {
  const first = applyBillingEvent(null, created(), T0);
  const again = applyBillingEvent(first.record, created(), days(1));
  assert.equal(again.applied, false);
  assert.equal(again.duplicate, true);
  assert.equal(again.record.updatedAt, first.record.updatedAt);
});

test("payment_failed -> past_due with 7-day grace; runs still allowed in grace", () => {
  let { record } = applyBillingEvent(null, created(), T0);
  ({ record } = applyBillingEvent(record, { id: "evt_2", type: "payment_failed" }, days(30)));
  assert.equal(record.status, "past_due");
  assert.equal(record.graceUntil, new Date(days(30).getTime() + GRACE_DAYS * 86400e3).toISOString());
  assert.equal(canStartRun(record, { activeRuns: 0, now: days(33) }).allowed, true);
  // Grace expiry is a due change, not a guess: after graceUntil, canceled.
  const after = applyDueChanges(record, days(38));
  assert.equal(after.status, "canceled");
  assert.equal(canStartRun(after, { activeRuns: 0, now: days(38) }).allowed, false);
});

test("payment_succeeded within grace restores active and clears grace", () => {
  let { record } = applyBillingEvent(null, created(), T0);
  ({ record } = applyBillingEvent(record, { id: "evt_2", type: "payment_failed" }, days(30)));
  ({ record } = applyBillingEvent(record, {
    id: "evt_3", type: "payment_succeeded", currentPeriodEnd: days(60).toISOString(),
  }, days(32)));
  assert.equal(record.status, "active");
  assert.equal(record.graceUntil, null);
  assert.equal(record.currentPeriodEnd, days(60).toISOString());
});

test("subscription_deleted -> canceled with 30-day retention; no new runs", () => {
  let { record } = applyBillingEvent(null, created(), T0);
  ({ record } = applyBillingEvent(record, { id: "evt_9", type: "subscription_deleted" }, days(10)));
  assert.equal(record.status, "canceled");
  assert.equal(record.retentionUntil,
    new Date(days(10).getTime() + RETENTION_DAYS * 86400e3).toISOString());
  assert.equal(canStartRun(record, { activeRuns: 0, now: days(11) }).allowed, false);
  // Reactivation inside retention restores the same record.
  const back = applyBillingEvent(record, created({ id: "evt_10" }), days(20));
  assert.equal(back.record.status, "active");
  assert.equal(back.record.retentionUntil, null);
});

test("dispute suspends immediately; operator reinstate/terminate", () => {
  let { record } = applyBillingEvent(null, created(), T0);
  ({ record } = applyBillingEvent(record, { id: "evt_d", type: "dispute_opened" }, days(2)));
  assert.equal(record.status, "suspended");
  assert.equal(canStartRun(record, { activeRuns: 0, now: days(2) }).allowed, false);
  // A payment success must not silently un-suspend (operator review only).
  const sneak = applyBillingEvent(record, { id: "evt_p", type: "payment_succeeded" }, days(3));
  assert.equal(sneak.applied, false);
  assert.equal(sneak.record.status, "suspended");
  ({ record } = applyBillingEvent(record, { id: "op_1", type: "operator_reinstate" }, days(4)));
  assert.equal(record.status, "active");
});

test("upgrade applies immediately; downgrade waits for period end", () => {
  let { record } = applyBillingEvent(null, created(), T0);
  ({ record } = applyBillingEvent(record, {
    id: "evt_u", type: "subscription_updated", tier: "pro",
    currentPeriodEnd: days(30).toISOString(),
  }, days(5)));
  assert.equal(record.tier, "pro");
  assert.equal(record.concurrentRuns, 6);
  ({ record } = applyBillingEvent(record, {
    id: "evt_dn", type: "subscription_updated", tier: "always-on",
    currentPeriodEnd: days(30).toISOString(),
  }, days(6)));
  assert.equal(record.tier, "pro"); // not yet
  assert.equal(record.pendingTier, "always-on");
  const due = applyDueChanges(record, days(31));
  assert.equal(due.tier, "always-on");
  assert.equal(due.concurrentRuns, 2);
  assert.equal(due.pendingTier, null);
});

test("canStartRun enforces the concurrent ceiling; unknown record denied", () => {
  const { record } = applyBillingEvent(null, created(), T0);
  assert.equal(canStartRun(record, { activeRuns: 1, now: T0 }).allowed, true);
  const full = canStartRun(record, { activeRuns: 2, now: T0 });
  assert.equal(full.allowed, false);
  assert.match(full.reason, /ceiling|queue/i);
  assert.equal(canStartRun(null, { activeRuns: 0, now: T0 }).allowed, false);
});

test("illegal/unknown transitions are ignored with a reason, never guessed", () => {
  const noRecord = applyBillingEvent(null, { id: "e1", type: "payment_failed" }, T0);
  assert.equal(noRecord.applied, false);
  assert.equal(noRecord.record, null);
  const { record } = applyBillingEvent(null, created(), T0);
  const weird = applyBillingEvent(record, { id: "e2", type: "invoice.voided" }, T0);
  assert.equal(weird.applied, false);
  assert.ok(weird.reason);
  assert.throws(() => applyBillingEvent(record, { type: "payment_failed" }, T0), TypeError);
  assert.throws(() => applyBillingEvent(null, created({ tier: "enterprise" }), T0), TypeError);
});

test("webhook signatures: stripe + paddle formats, tamper and replay rejected", () => {
  const body = JSON.stringify({ id: "evt_1" });
  const secret = "whsec_fixture";
  const t = Math.floor(T0.getTime() / 1000);
  const stripeSig = crypto.createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  assert.equal(verifyWebhookSignature({
    provider: "stripe", rawBody: body, secret, now: T0,
    signatureHeader: `t=${t},v1=${stripeSig}`,
  }), true);
  assert.equal(verifyWebhookSignature({
    provider: "stripe", rawBody: body + " ", secret, now: T0,
    signatureHeader: `t=${t},v1=${stripeSig}`,
  }), false);
  // Replay: valid signature, timestamp outside tolerance.
  assert.equal(verifyWebhookSignature({
    provider: "stripe", rawBody: body, secret, now: days(1),
    signatureHeader: `t=${t},v1=${stripeSig}`,
  }), false);
  const paddleSig = crypto.createHmac("sha256", secret).update(`${t}:${body}`).digest("hex");
  assert.equal(verifyWebhookSignature({
    provider: "paddle", rawBody: body, secret, now: T0,
    signatureHeader: `ts=${t};h1=${paddleSig}`,
  }), true);
  for (const bad of ["", "garbage", `t=${t},v1=zz`, null]) {
    assert.equal(verifyWebhookSignature({
      provider: "stripe", rawBody: body, secret, now: T0, signatureHeader: bad,
    }), false);
  }
  assert.equal(verifyWebhookSignature({
    provider: "stripe", rawBody: body, secret: "", now: T0,
    signatureHeader: `t=${t},v1=${stripeSig}`,
  }), false);
});

test("store persists atomically and dedupes across reloads", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-entitle-"));
  const file = path.join(dir, "entitlements.json");
  const store = new EntitlementStore(file);
  const r1 = store.applyEvent(created(), T0);
  assert.equal(r1.applied, true);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const reloaded = new EntitlementStore(file);
  assert.equal(reloaded.get("acct_1").status, "active");
  const dup = reloaded.applyEvent(created(), days(1));
  assert.equal(dup.duplicate, true);
  assert.equal(reloaded.get("nope"), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("suspension survives cancel: re-checkout cannot bypass operator review", () => {
  let { record } = applyBillingEvent(null, created(), T0);
  ({ record } = applyBillingEvent(record, { id: "evt_d", type: "dispute_opened" }, days(2)));
  ({ record } = applyBillingEvent(record, { id: "evt_del", type: "subscription_deleted" }, days(3)));
  assert.equal(record.status, "canceled");
  const sneak = applyBillingEvent(record, created({ id: "evt_new" }), days(4));
  assert.equal(sneak.applied, false);
  assert.match(sneak.reason, /suspend|operator/i);
  assert.equal(canStartRun(sneak.record, { activeRuns: 0, now: days(4) }).allowed, false);
  // Operator review lifts the hold; the (deleted) subscription stays
  // canceled, but a fresh checkout may now provision.
  ({ record } = applyBillingEvent(record, { id: "op_2", type: "operator_reinstate" }, days(5)));
  assert.equal(record.status, "canceled");
  const back = applyBillingEvent(record, created({ id: "evt_new2" }), days(6));
  assert.equal(back.applied, true);
  assert.equal(back.record.status, "active");
});

test("webhook signatures: unknown provider never verifies as stripe", () => {
  const body = JSON.stringify({ id: "evt_1" });
  const secret = "whsec_fixture";
  const t = Math.floor(T0.getTime() / 1000);
  const sig = crypto.createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  for (const provider of ["evil", undefined, null, "", "STRIPE", "paddle "]) {
    assert.equal(verifyWebhookSignature({
      provider, rawBody: body, secret, now: T0,
      signatureHeader: `t=${t},v1=${sig}`,
    }), false, `provider=${String(provider)}`);
  }
  // A non-finite tolerance must not disable the replay window.
  assert.equal(verifyWebhookSignature({
    provider: "stripe", rawBody: body, secret, now: days(1), toleranceSec: NaN,
    signatureHeader: `t=${t},v1=${sig}`,
  }), false);
});

test("store: prototype-named account ids persist like any other", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-entitle-"));
  const file = path.join(dir, "entitlements.json");
  const store = new EntitlementStore(file);
  assert.equal(store.get("__proto__"), null);
  assert.equal(store.get("constructor"), null);
  const r = store.applyEvent(created({ accountId: "__proto__" }), T0);
  assert.equal(r.applied, true);
  const reloaded = new EntitlementStore(file);
  assert.equal(reloaded.get("__proto__").status, "active");
  assert.equal(reloaded.get("__proto__").accountId, "__proto__");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("store: failed persist rolls back in-memory state so a retry can heal", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-entitle-"));
  const blocker = path.join(dir, "blocker");
  fs.writeFileSync(blocker, "x");
  const store = new EntitlementStore(path.join(dir, "entitlements.json"));
  store.file = path.join(blocker, "entitlements.json"); // unwritable: parent is a file
  assert.throws(() => store.applyEvent(created(), T0));
  assert.equal(store.get("acct_1"), null); // not applied in memory either
  store.file = path.join(dir, "entitlements.json");
  const retry = store.applyEvent(created(), T0); // same event id: must not dedupe
  assert.equal(retry.applied, true);
  assert.equal(new EntitlementStore(store.file).get("acct_1").status, "active");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("unknown/corrupt entitlement state fails closed, never unlimited", () => {
  const { record } = applyBillingEvent(null, created(), T0);
  // Unknown status (legacy/corrupt record): not silently allowed.
  for (const status of ["trialing", "???", undefined]) {
    const r = canStartRun({ ...record, status }, { activeRuns: 0, now: T0 });
    assert.equal(r.allowed, false, String(status));
    assert.match(r.reason, /unknown entitlement status/);
  }
  // Missing/NaN ceiling is not an unlimited ceiling.
  for (const concurrentRuns of [undefined, NaN, -1, "2"]) {
    const r = canStartRun({ ...record, concurrentRuns }, { activeRuns: 9999, now: T0 });
    assert.equal(r.allowed, false, String(concurrentRuns));
    assert.equal(r.ceiling, 0);
  }
  // Unknown run count cannot prove headroom.
  for (const activeRuns of [NaN, -1, undefined, "0"]) {
    assert.equal(canStartRun(record, { activeRuns, now: T0 }).allowed, false, String(activeRuns));
  }
  // past_due with a missing/invalid grace deadline never expires on its
  // own; it must deny, not allow forever.
  for (const graceUntil of [null, "not-a-date"]) {
    const r = canStartRun(
      { ...record, status: "past_due", graceUntil },
      { activeRuns: 0, now: days(3650) });
    assert.equal(r.allowed, false, String(graceUntil));
    assert.match(r.reason, /grace/);
  }
  // A payment success does not activate an unknown-status record.
  const pay = applyBillingEvent(
    { ...record, status: "???" },
    { id: "evt_pay_unknown", type: "payment_succeeded" }, T0);
  assert.equal(pay.applied, false);
  assert.equal(pay.record.status, "???");
  // subscription_updated against a legacy/unknown record tier is
  // ignored with a reason, not a crash.
  const upd = applyBillingEvent(
    { ...record, tier: "legacy-x" },
    { id: "evt_upd_legacy", type: "subscription_updated", tier: "pro" }, T0);
  assert.equal(upd.applied, false);
  assert.match(upd.reason, /unknown.*tier/i);
  // Unknown pending tier / invalid pending date: read path never
  // crashes and never keeps the higher tier forever.
  const badPending = applyDueChanges(
    { ...record, tier: "pro", pendingTier: "nope", pendingTierEffectiveAt: days(-1).toISOString() },
    T0);
  assert.equal(badPending.pendingTier, null);
  const badDate = applyDueChanges(
    { ...record, tier: "pro", concurrentRuns: 6, pendingTier: "always-on", pendingTierEffectiveAt: "junk" },
    T0);
  assert.equal(badDate.tier, "always-on");
  assert.equal(badDate.concurrentRuns, 2);
});

test("stale events for a previous subscription cannot touch the current one", () => {
  // Cancel + re-checkout: record now points at sub_new (team). Late,
  // out-of-order webhooks for sub_old still carry the account id.
  let { record } = applyBillingEvent(null, created({
    id: "evt_old_created", providerSubscriptionId: "sub_old",
  }), T0);
  record = applyBillingEvent(record, {
    id: "evt_old_deleted", type: "subscription_deleted",
    accountId: "acct_1", provider: "paddle", providerSubscriptionId: "sub_old",
  }, days(1)).record;
  record = applyBillingEvent(record, created({
    id: "evt_new_created", tier: "team", providerSubscriptionId: "sub_new",
    currentPeriodEnd: days(31).toISOString(),
  }), days(2)).record;
  assert.equal(record.status, "active");
  assert.equal(record.tier, "team");

  const stale = [
    { id: "evt_stale_del", type: "subscription_deleted" },
    { id: "evt_stale_fail", type: "payment_failed" },
    { id: "evt_stale_upd", type: "subscription_updated", tier: "always-on",
      currentPeriodEnd: days(5).toISOString() },
    { id: "evt_stale_paid", type: "payment_succeeded",
      currentPeriodEnd: days(5).toISOString() },
    // Same id string, wrong provider: still not this subscription.
    { id: "evt_stale_prov", type: "subscription_deleted", provider: "stripe",
      providerSubscriptionId: "sub_new" },
  ];
  for (const ev of stale) {
    const out = applyBillingEvent(record, {
      accountId: "acct_1", provider: "paddle",
      providerSubscriptionId: "sub_old", ...ev,
    }, days(3));
    assert.equal(out.applied, false, ev.type);
    assert.match(out.reason, /stale event/);
    assert.equal(out.record, record);
  }
  assert.equal(record.status, "active");
  assert.equal(record.tier, "team");
  assert.equal(record.currentPeriodEnd, days(31).toISOString());
  assert.equal(record.graceUntil, null);

  // The current subscription's own events still apply, and events
  // without a subscription id (dispute/operator) are not stale-guarded.
  const failed = applyBillingEvent(record, {
    id: "evt_new_fail", type: "payment_failed", accountId: "acct_1",
    provider: "paddle", providerSubscriptionId: "sub_new",
  }, days(3));
  assert.equal(failed.applied, true);
  assert.equal(failed.record.status, "past_due");
  const dispute = applyBillingEvent(record, {
    id: "evt_dispute", type: "dispute_opened", accountId: "acct_1",
    provider: "paddle",
  }, days(3));
  assert.equal(dispute.applied, true);
  assert.equal(dispute.record.status, "suspended");
});

test("subscription_paused blocks new runs until resumed; stale pause ignored", () => {
  let { record } = applyBillingEvent(null, created(), T0);
  // A pause for a previous subscription must not pause the current one.
  const stale = applyBillingEvent(record,
    { id: "evt_p0", type: "subscription_paused", provider: "paddle", providerSubscriptionId: "sub_old" }, days(1));
  assert.equal(stale.applied, false);
  assert.equal(stale.record.status, "active");
  ({ record } = applyBillingEvent(record,
    { id: "evt_p1", type: "subscription_paused", provider: "paddle", providerSubscriptionId: "sub_1" }, days(2)));
  assert.equal(record.status, "paused");
  assert.equal(canStartRun(record, { activeRuns: 0, now: days(3) }).allowed, false);
  assert.match(canStartRun(record, { activeRuns: 0, now: days(3) }).reason, /paused/);
  // Billing is paused too: a payment failure while paused starts no grace
  // clock that would cancel the record out from under the pause.
  const failed = applyBillingEvent(record, { id: "evt_p2", type: "payment_failed" }, days(4));
  assert.equal(failed.applied, false);
  assert.equal(applyDueChanges(record, days(90)).status, "paused");
  // Resume arrives as subscription_updated (Stripe) / resumed (Paddle,
  // normalized to updated): back to active with the reported tier.
  ({ record } = applyBillingEvent(record,
    { id: "evt_p3", type: "subscription_updated", tier: "always-on",
      provider: "paddle", providerSubscriptionId: "sub_1",
      currentPeriodEnd: days(60).toISOString() }, days(40)));
  assert.equal(record.status, "active");
  assert.equal(record.graceUntil, null);
  assert.equal(canStartRun(record, { activeRuns: 0, now: days(41) }).allowed, true);
  // Pausing a canceled record is not a transition.
  let canceled = applyBillingEvent(record, { id: "evt_p4", type: "subscription_deleted" }, days(50)).record;
  const rep = applyBillingEvent(canceled, { id: "evt_p5", type: "subscription_paused" }, days(51));
  assert.equal(rep.applied, false);
  assert.equal(rep.record.status, "canceled");
});

test("store: one provider subscription cannot provision a second account", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-entitle-"));
  const store = new EntitlementStore(path.join(dir, "entitlements.json"));
  assert.equal(store.applyEvent(created({ tier: "team" }), T0).applied, true);
  // Same subscription, different account metadata: one paid subscription
  // is one entitlement, never two. Refused for operator review, and the
  // second account is not created.
  const dupe = store.applyEvent(
    created({ id: "evt_2", accountId: "acct_2", tier: "team" }), days(1));
  assert.equal(dupe.applied, false);
  assert.match(dupe.reason, /different account|operator/i);
  assert.equal(store.get("acct_2"), null);
  // A later account-less event for that subscription reaches the sole
  // owner (previously it hit whichever duplicate came first).
  const failed = store.applyEvent({ id: "evt_3", type: "payment_failed",
    provider: "paddle", providerSubscriptionId: "sub_1" }, days(2));
  assert.equal(failed.applied, true);
  assert.equal(store.get("acct_1").status, "past_due");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("store: provider id collisions across providers never match", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-entitle-"));
  const store = new EntitlementStore(path.join(dir, "entitlements.json"));
  assert.equal(store.applyEvent(created({ provider: "stripe" }), T0).applied, true);
  // Paddle ids live in a different namespace: a paddle dispute whose
  // customer/subscription id string equals the stripe record's must not
  // suspend the stripe account.
  for (const ev of [
    { id: "evt_p1", type: "dispute_opened", provider: "paddle",
      providerCustomerId: "ctm_1" },
    { id: "evt_p2", type: "dispute_opened", provider: "paddle",
      providerSubscriptionId: "sub_1" },
  ]) {
    const r = store.applyEvent(ev, days(1));
    assert.equal(r.applied, false, ev.id);
    assert.equal(store.get("acct_1").status, "active");
  }
  // Control: the same dispute from the record's own provider matches.
  const own = store.applyEvent({ id: "evt_s1", type: "dispute_opened",
    provider: "stripe", providerCustomerId: "ctm_1" }, days(2));
  assert.equal(own.applied, true);
  assert.equal(store.get("acct_1").status, "suspended");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("store: pre-existing duplicate subscription owners are ambiguous, never guessed", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-entitle-"));
  const file = path.join(dir, "entitlements.json");
  const rec = (accountId) => ({ accountId, tier: "pro", status: "active",
    provider: "stripe", providerCustomerId: "cus_1",
    providerSubscriptionId: "sub_1", concurrentRuns: 6, seenEventIds: [] });
  fs.writeFileSync(file, JSON.stringify({ acct_1: rec("acct_1"), acct_2: rec("acct_2") }));
  const store = new EntitlementStore(file);
  const r = store.applyEvent({ id: "evt_9", type: "payment_failed",
    provider: "stripe", providerSubscriptionId: "sub_1" }, T0);
  assert.equal(r.applied, false);
  assert.match(r.reason, /multiple|operator/i);
  assert.equal(store.get("acct_1").status, "active");
  assert.equal(store.get("acct_2").status, "active");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("out-of-order provider events older than the last applied are ignored", () => {
  const at = (s) => `2027-01-01T00:${s}:00.000Z`;
  let { record } = applyBillingEvent(null,
    created({ providerEventAt: at("00") }), T0);
  assert.equal(record.lastProviderEventAt, at("00"));
  // Newer payment success applies and advances the watermark.
  ({ record } = applyBillingEvent(record, { id: "evt_3", type: "payment_succeeded",
    provider: "paddle", providerSubscriptionId: "sub_1", providerEventAt: at("20") }, days(1)));
  assert.equal(record.lastProviderEventAt, at("20"));
  // The older payment_failed, delivered late, must not re-grace a paid record.
  const late = applyBillingEvent(record, { id: "evt_2", type: "payment_failed",
    provider: "paddle", providerSubscriptionId: "sub_1", providerEventAt: at("10") }, days(1));
  assert.equal(late.applied, false);
  assert.match(late.reason, /out-of-order|older/i);
  assert.equal(late.record.status, "active");
  assert.equal(late.record.graceUntil, null);
  // Same-second events still apply (Stripe created is second-granular:
  // checkout + subscription.created + invoice.paid share a second).
  const same = applyBillingEvent(record, { id: "evt_4", type: "payment_failed",
    provider: "paddle", providerSubscriptionId: "sub_1", providerEventAt: at("20") }, days(1));
  assert.equal(same.applied, true);
  // An old checkout delivered after a newer deletion must not reactivate.
  let gone = applyBillingEvent(same.record, { id: "evt_5", type: "subscription_deleted",
    provider: "paddle", providerSubscriptionId: "sub_1", providerEventAt: at("30") }, days(2)).record;
  const zombie = applyBillingEvent(gone, { id: "evt_0", type: "checkout_completed",
    accountId: "acct_1", tier: "always-on", provider: "paddle",
    providerSubscriptionId: "sub_1", providerEventAt: at("05") }, days(2));
  assert.equal(zombie.applied, false);
  assert.equal(zombie.record.status, "canceled");
  // Disputes are exempt: a late-delivered dispute is still an open dispute.
  const dispute = applyBillingEvent(gone, { id: "evt_6", type: "dispute_opened",
    provider: "paddle", providerEventAt: at("01") }, days(2));
  assert.equal(dispute.applied, true);
  assert.equal(dispute.record.suspensionHold, true);
  // Events without a timestamp (operator/legacy) still apply and do not
  // move the watermark.
  const legacy = applyBillingEvent(record, { id: "evt_7", type: "payment_failed",
    provider: "paddle", providerSubscriptionId: "sub_1" }, days(1));
  assert.equal(legacy.applied, true);
  assert.equal(legacy.record.lastProviderEventAt, at("20"));
});

test("renewal updated must not re-pend an already-due downgrade to the new period", () => {
  // Downgrade pro -> always-on requested mid-period: pending at day 30.
  let { record } = applyBillingEvent(null, created({ tier: "pro" }), T0);
  ({ record } = applyBillingEvent(record, {
    id: "evt_dn", type: "subscription_updated", tier: "always-on",
    provider: "paddle", providerSubscriptionId: "sub_1",
    currentPeriodEnd: days(30).toISOString(),
  }, days(6)));
  assert.equal(record.tier, "pro");
  assert.equal(record.pendingTierEffectiveAt, days(30).toISOString());
  // The renewal subscription.updated (new price + new period end) lands
  // before any canStartRun read applies the due downgrade. It must
  // apply the downgrade, not push it another period — otherwise every
  // renewal extends pro limits (ceiling 6) on an always-on payment.
  ({ record } = applyBillingEvent(record, {
    id: "evt_renew", type: "subscription_updated", tier: "always-on",
    provider: "paddle", providerSubscriptionId: "sub_1",
    currentPeriodEnd: days(60).toISOString(),
  }, days(31)));
  assert.equal(record.tier, "always-on");
  assert.equal(record.concurrentRuns, 2);
  assert.equal(record.pendingTier, null);
  assert.equal(canStartRun(record, { activeRuns: 5, now: days(31) }).allowed, false);
  // A repeat updated before the effective date keeps the earliest date.
  let early = applyBillingEvent(null, created({ tier: "pro" }), T0).record;
  early = applyBillingEvent(early, {
    id: "evt_dn2", type: "subscription_updated", tier: "always-on",
    provider: "paddle", providerSubscriptionId: "sub_1",
    currentPeriodEnd: days(30).toISOString(),
  }, days(6)).record;
  early = applyBillingEvent(early, {
    id: "evt_dn3", type: "subscription_updated", tier: "always-on",
    provider: "paddle", providerSubscriptionId: "sub_1",
    currentPeriodEnd: days(60).toISOString(),
  }, days(10)).record;
  assert.equal(early.tier, "pro"); // paid-for period still honored
  assert.equal(early.pendingTierEffectiveAt, days(30).toISOString());
  // Paused across the effective date, then resumed on the lower tier:
  // the downgrade is already due, resume must not re-pend it either.
  let paused = applyBillingEvent(null, created({ tier: "pro" }), T0).record;
  paused = applyBillingEvent(paused, {
    id: "evt_dn4", type: "subscription_updated", tier: "always-on",
    provider: "paddle", providerSubscriptionId: "sub_1",
    currentPeriodEnd: days(30).toISOString(),
  }, days(6)).record;
  paused = applyBillingEvent(paused, {
    id: "evt_pause", type: "subscription_paused",
    provider: "paddle", providerSubscriptionId: "sub_1",
  }, days(10)).record;
  paused = applyBillingEvent(paused, {
    id: "evt_resume", type: "subscription_updated", tier: "always-on",
    provider: "paddle", providerSubscriptionId: "sub_1",
    currentPeriodEnd: days(70).toISOString(),
  }, days(40)).record;
  assert.equal(paused.status, "active");
  assert.equal(paused.tier, "always-on");
  assert.equal(paused.concurrentRuns, 2);
  assert.equal(paused.pendingTier, null);
});
