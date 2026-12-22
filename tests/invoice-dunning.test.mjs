/* Step 76 billing readiness slice: invoice lifecycle + dunning + proration.
   Failing-first: server/winkit/daemon/billing/invoice-dunning.mjs did not
   exist (checkout stub + entitlement FSM + webhook translation only; no
   invoice, tax, dunning-retry, or proration core). Design-only: no provider
   account, no network, no charge — this is the seam a sandbox/live provider
   adapter will drive once James approves billing.
   Run: node --test tests/invoice-dunning.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { InvoiceDunningService, BillingError, BILLING_LIMITS, prorationQuote }
  from "../server/winkit/daemon/billing/invoice-dunning.mjs";
import { GRACE_DAYS } from "../server/winkit/daemon/billing/entitlements.mjs";

const DAY = 86400000;
const code = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof BillingError, String(e)); return e.code; } assert.fail("expected throw"); };
function svc(start = 1700000000000) { let t = start; const s = new InvoiceDunningService({ now: () => t }); s.advance = (ms) => { t += ms; }; return s; }
function inv(s, over = {}) {
  return s.createInvoice("alice", { invoiceId: "inv1", currency: "USD",
    lines: [{ description: "Pro monthly", amountCents: 1200 }],
    tax: { mode: "exclusive", jurisdiction: "US-IL", rateBps: 825 },
    dueAt: 1700000000000, idempotencyKey: "k1", ...over });
}

test("integer-cent totals: exclusive tax rounds half-up, inclusive extracts, none needs a reason", () => {
  const s = svc();
  const a = inv(s); // 1200 * 8.25% = 99 exactly
  assert.equal(a.subtotalCents, 1200); assert.equal(a.taxCents, 99); assert.equal(a.totalCents, 1299);
  assert.equal(a.status, "draft");
  const b = inv(s, { invoiceId: "inv2", idempotencyKey: "k2",
    lines: [{ description: "x", amountCents: 1000 }],
    tax: { mode: "inclusive", jurisdiction: "DE", rateBps: 1900 } });
  assert.equal(b.totalCents, 1000); assert.equal(b.taxCents, 160); // 1000-1000/1.19=159.66->160
  assert.equal(b.subtotalCents, 840);
  const c = inv(s, { invoiceId: "inv3", idempotencyKey: "k3",
    tax: { mode: "none", reason: "merchant-of-record remits" } });
  assert.equal(c.taxCents, 0); assert.equal(c.totalCents, 1200);
  // Tax is never guessed: missing tax decision / jurisdiction / reason refused.
  assert.equal(code(() => inv(s, { invoiceId: "i4", idempotencyKey: "k4", tax: null })), "TAX_UNCERTAIN");
  assert.equal(code(() => inv(s, { invoiceId: "i5", idempotencyKey: "k5",
    tax: { mode: "exclusive", rateBps: 825 } })), "TAX_UNCERTAIN");
  assert.equal(code(() => inv(s, { invoiceId: "i6", idempotencyKey: "k6",
    tax: { mode: "none" } })), "TAX_UNCERTAIN");
});

test("no floats, no unbounded amounts/lines, currency allowlist, secret-shaped text redacted", () => {
  const s = svc();
  assert.equal(code(() => inv(s, { lines: [{ description: "x", amountCents: 12.5 }] })), "INVALID_AMOUNT");
  assert.equal(code(() => inv(s, { lines: [{ description: "x", amountCents: -1 }] })), "INVALID_AMOUNT");
  assert.equal(code(() => inv(s, { lines: [{ description: "x", amountCents: BILLING_LIMITS.maxLineCents + 1 }] })), "INVALID_AMOUNT");
  assert.equal(code(() => inv(s, { lines: [] })), "INVALID_LINES");
  assert.equal(code(() => inv(s, { lines: Array.from({ length: BILLING_LIMITS.maxLines + 1 },
    () => ({ description: "x", amountCents: 1 })) })), "INVALID_LINES");
  assert.equal(code(() => inv(s, { currency: "JPY" })), "INVALID_CURRENCY");
  assert.equal(code(() => inv(s, { tax: { mode: "exclusive", jurisdiction: "US", rateBps: 10001 } })), "INVALID_TAX");
  const a = inv(s, { lines: [{ description: "key sk-live-abcdefghijklmnopqrstuvwx", amountCents: 100 }] });
  assert.ok(!a.lines[0].description.includes("sk-live-abcdefghijklmnopqrstuvwx"), a.lines[0].description);
});

test("lifecycle FSM: draft->open->paid exact-amount only; void/uncollectible terminal; idempotent create+pay", () => {
  const s = svc(); inv(s);
  assert.equal(code(() => s.markPaid("alice", "inv1", { amountCents: 1299, providerRef: "p1" })), "INVALID_STATE");
  s.finalize("alice", "inv1");
  assert.equal(code(() => s.finalize("alice", "inv1")), "INVALID_STATE");
  assert.equal(code(() => s.markPaid("alice", "inv1", { amountCents: 1298, providerRef: "p1" })), "AMOUNT_MISMATCH");
  const paid = s.markPaid("alice", "inv1", { amountCents: 1299, providerRef: "p1" });
  assert.equal(paid.status, "paid");
  assert.equal(s.markPaid("alice", "inv1", { amountCents: 1299, providerRef: "p1" }).status, "paid"); // replay no-op
  assert.equal(code(() => s.voidInvoice("alice", "inv1", { reason: "x" })), "INVALID_STATE");
  // Idempotent create: same key+payload returns same invoice; same key diff payload refused.
  assert.equal(inv(s).invoiceId, "inv1");
  assert.equal(code(() => inv(s, { lines: [{ description: "y", amountCents: 5 }] })), "IDEMPOTENCY_CONFLICT");
  const v = inv(s, { invoiceId: "inv2", idempotencyKey: "k2" });
  s.finalize("alice", "inv2");
  assert.equal(s.voidInvoice("alice", "inv2", { reason: "duplicate" }).status, "void");
  assert.equal(code(() => s.markPaid("alice", "inv2", { amountCents: v.totalCents, providerRef: "p2" })), "INVALID_STATE");
});

test("account isolation: stranger and nonexistent are the same NOT_FOUND", () => {
  const s = svc(); inv(s);
  assert.equal(code(() => s.getInvoice("mallory", "inv1")), "NOT_FOUND");
  assert.equal(code(() => s.getInvoice("alice", "nope")), "NOT_FOUND");
  assert.equal(code(() => s.finalize("mallory", "inv1")), "NOT_FOUND");
});

test("dunning: retries inside the entitlement grace window, then exhausted + cancel recommendation", () => {
  const s = svc(); inv(s); s.finalize("alice", "inv1");
  const f = s.recordPaymentFailure("alice", "inv1", { attemptId: "a1", reasonCode: "card_declined" });
  assert.equal(f.dunning.attempts, 1);
  assert.equal(s.recordPaymentFailure("alice", "inv1", { attemptId: "a1", reasonCode: "card_declined" }).dunning.attempts, 1); // dedupe
  assert.deepEqual(s.dueActions("alice", "inv1"), []); // next retry not yet due
  s.advance(DAY); // day 1 retry due
  let due = s.dueActions("alice", "inv1");
  assert.equal(due.length, 1); assert.equal(due[0].type, "retry_payment"); assert.equal(due[0].attempt, 2);
  s.recordPaymentFailure("alice", "inv1", { attemptId: "a2", reasonCode: "insufficient_funds" });
  s.advance(2 * DAY); assert.equal(s.dueActions("alice", "inv1")[0]?.attempt, 3); // day 3
  s.recordPaymentFailure("alice", "inv1", { attemptId: "a3", reasonCode: "card_declined" });
  s.advance(2 * DAY); assert.equal(s.dueActions("alice", "inv1")[0]?.attempt, 4); // day 5
  s.recordPaymentFailure("alice", "inv1", { attemptId: "a4", reasonCode: "card_declined" });
  s.advance(2 * DAY); // day 7 = grace end
  due = s.dueActions("alice", "inv1");
  assert.equal(due[0]?.type, "retry_payment"); assert.equal(due[0]?.attempt, 5);
  s.recordPaymentFailure("alice", "inv1", { attemptId: "a5", reasonCode: "card_declined" });
  due = s.dueActions("alice", "inv1");
  assert.equal(due.length, 1); assert.equal(due[0].type, "dunning_exhausted");
  assert.equal(due[0].recommendation, "cancel_with_retention"); // entitlement FSM owns the cancel
  assert.equal(due[0].graceDays, GRACE_DAYS);
  assert.equal(s.getInvoice("alice", "inv1").status, "open"); // never silently voided/canceled here
  assert.equal(s.markUncollectible("alice", "inv1", { reason: "dunning exhausted" }).status, "uncollectible");
});

test("payment during dunning stops retries; failure on draft/paid refused", () => {
  const s = svc(); inv(s);
  assert.equal(code(() => s.recordPaymentFailure("alice", "inv1", { attemptId: "a1", reasonCode: "x" })), "INVALID_STATE");
  s.finalize("alice", "inv1");
  s.recordPaymentFailure("alice", "inv1", { attemptId: "a1", reasonCode: "card_declined" });
  s.markPaid("alice", "inv1", { amountCents: 1299, providerRef: "p1" });
  s.advance(30 * DAY);
  assert.deepEqual(s.dueActions("alice", "inv1"), []);
  assert.equal(code(() => s.recordPaymentFailure("alice", "inv1", { attemptId: "a2", reasonCode: "x" })), "INVALID_STATE");
});

test("proration quote: integer cents, half-up, bounded period, upgrade/downgrade/at-end", () => {
  const start = 1700000000000, end = start + 30 * DAY;
  const up = prorationQuote({ fromCents: 1200, toCents: 4900, periodStart: start, periodEnd: end, at: start + 15 * DAY });
  assert.equal(up.creditCents, 600); assert.equal(up.chargeCents, 2450); assert.equal(up.netCents, 1850);
  const down = prorationQuote({ fromCents: 4900, toCents: 1200, periodStart: start, periodEnd: end, at: start + 15 * DAY });
  assert.equal(down.netCents, -1850);
  assert.equal(prorationQuote({ fromCents: 1200, toCents: 4900, periodStart: start, periodEnd: end, at: end }).netCents, 0);
  assert.equal(prorationQuote({ fromCents: 1200, toCents: 4900, periodStart: start, periodEnd: end, at: start }).netCents, 3700);
  assert.equal(code(() => prorationQuote({ fromCents: 1.5, toCents: 2, periodStart: start, periodEnd: end, at: start })), "INVALID_AMOUNT");
  assert.equal(code(() => prorationQuote({ fromCents: 1, toCents: 2, periodStart: end, periodEnd: start, at: start })), "INVALID_PERIOD");
  assert.equal(code(() => prorationQuote({ fromCents: 1, toCents: 2, periodStart: start, periodEnd: start + 400 * DAY, at: start })), "INVALID_PERIOD");
});

test("snapshot/restore: deep copy, integrity + bounds validated, tamper refused", () => {
  const s = svc(); inv(s); s.finalize("alice", "inv1");
  s.recordPaymentFailure("alice", "inv1", { attemptId: "a1", reasonCode: "card_declined" });
  const snap = s.snapshot();
  snap.invoices[0].totalCents = 1; // mutating snapshot must not alias live state
  assert.equal(s.getInvoice("alice", "inv1").totalCents, 1299);
  const s2 = svc(); s2.restore(s.snapshot());
  assert.equal(s2.getInvoice("alice", "inv1").dunning.attempts, 1);
  const bad = s.snapshot(); bad.invoices[0].totalCents = 1;
  assert.equal(code(() => svc().restore(bad)), "SNAPSHOT_INVALID");
  const huge = s.snapshot(); huge.invoices = Array.from({ length: BILLING_LIMITS.maxInvoicesPerAccount + 1 },
    (_, i) => ({ ...huge.invoices[0], invoiceId: `x${i}` }));
  assert.equal(code(() => svc().restore(huge)), "SNAPSHOT_INVALID");
});
