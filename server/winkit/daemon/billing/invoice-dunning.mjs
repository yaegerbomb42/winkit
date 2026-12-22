// Step 76 billing readiness: invoice lifecycle, tax honesty, dunning
// retries, and plan-change proration — design/sandbox core only.
//
// What existed before this slice: checkout.mjs (disabled stub),
// entitlements.mjs (subscription FSM incl. 7-day past_due grace),
// webhook-events.mjs (provider payload translation). What was missing:
// the invoice itself — line items, integer-cent totals, an explicit tax
// decision, a payment-retry (dunning) schedule inside that grace window,
// and proration math for plan changes. Without those, a future provider
// adapter would improvise money math against live charges.
//
// Hard boundaries (unchanged): no provider account exists, this module
// makes NO network call and charges nobody. It is a pure in-memory core
// a sandbox/live adapter will drive after James approves billing and a
// provider (Stripe vs Paddle-as-merchant-of-record, see checkout.mjs).
// Caller contract: derive accountId from an authenticated session /
// verified webhook, never from client input; persist snapshot() output
// encrypted at rest; snapshot/restore is operator-only.
//
// Money rules:
//   - Integer minor units (cents) only. Floats are refused, never rounded
//     into existence. Currencies are an allowlist of 2-decimal currencies;
//     zero-decimal currencies (JPY etc.) are refused rather than mis-scaled.
//   - Tax is never guessed. Every invoice carries an explicit decision:
//     exclusive/inclusive with jurisdiction + rate, or none with a reason
//     (e.g. merchant-of-record remits). Missing decision -> TAX_UNCERTAIN.
//   - An invoice is paid only for its exact total; partial/over payment
//     is AMOUNT_MISMATCH for the operator/provider to reconcile, never
//     silently absorbed. Paid/void/uncollectible are terminal.
//   - Dunning retries land inside the entitlement grace window
//     (GRACE_DAYS from entitlements.mjs): attempts on failure day and
//     +1/+3/+5/+7 days. Exhaustion recommends cancel_with_retention —
//     the entitlement FSM owns the actual cancel; this module never
//     silently voids or cancels anything.
import { createHash } from "node:crypto";
import { GRACE_DAYS } from "./entitlements.mjs";
import { redactString } from "../../shared/redact.mjs";

export const BILLING_LIMITS = Object.freeze({
  maxAccounts: 10000,
  maxInvoicesPerAccount: 1000,
  maxLines: 100,
  maxLineCents: 10000000, // $100k per line — above this is an operator error, not a plan
  maxDescriptionChars: 200,
  maxIdChars: 128,
  maxAuditEntries: 5000,
  maxPeriodDays: 366,
});
const CURRENCIES = new Set(["USD", "EUR", "GBP"]);
const RETRY_OFFSET_DAYS = Object.freeze([0, 1, 3, 5, GRACE_DAYS]); // attempt 1 = first failure
const DAY = 86400000;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export class BillingError extends Error {
  constructor(code, message) { super(message); this.name = "BillingError"; this.code = code; }
}
const fail = (code, msg) => { throw new BillingError(code, msg); };
const sha = (s) => createHash("sha256").update(s).digest("hex");
const clone = (v) => JSON.parse(JSON.stringify(v));
// Half-up for non-negative integer math: floor((n + d/2) / d) with BigInt
// so large-but-legal amounts never lose cents to float precision.
const divRoundHalfUp = (n, d) => Number((BigInt(n) + BigInt(d) / 2n) / BigInt(d));

function validId(v, what) {
  if (typeof v !== "string" || !ID_RE.test(v)) fail("INVALID_ID", `${what} must be a bounded id string`);
  return v;
}
function validCents(v, what, { allowZero = false } = {}) {
  if (!Number.isSafeInteger(v) || v < (allowZero ? 0 : 1) || v > BILLING_LIMITS.maxLineCents * BILLING_LIMITS.maxLines)
    fail("INVALID_AMOUNT", `${what} must be integer cents in range`);
  return v;
}
function cleanText(v, what) {
  if (typeof v !== "string" || !v.trim()) fail("INVALID_TEXT", `${what} is required`);
  return redactString(v.slice(0, 8192)).slice(0, BILLING_LIMITS.maxDescriptionChars);
}

function normalizeTax(tax) {
  if (!tax || typeof tax !== "object") fail("TAX_UNCERTAIN", "explicit tax decision required; tax is never guessed");
  if (tax.mode === "none") {
    if (typeof tax.reason !== "string" || !tax.reason.trim())
      fail("TAX_UNCERTAIN", "tax mode none requires a reason (e.g. merchant-of-record remits)");
    return { mode: "none", jurisdiction: null, rateBps: 0, reason: cleanText(tax.reason, "tax reason") };
  }
  if (tax.mode !== "exclusive" && tax.mode !== "inclusive")
    fail("TAX_UNCERTAIN", "tax mode must be exclusive, inclusive, or none");
  if (typeof tax.jurisdiction !== "string" || !tax.jurisdiction.trim())
    fail("TAX_UNCERTAIN", "tax jurisdiction required; rates are jurisdiction-specific");
  if (!Number.isSafeInteger(tax.rateBps) || tax.rateBps < 0 || tax.rateBps > 10000)
    fail("INVALID_TAX", "rateBps must be an integer 0..10000");
  return { mode: tax.mode, jurisdiction: cleanText(tax.jurisdiction, "jurisdiction"), rateBps: tax.rateBps, reason: null };
}

function totals(lines, tax) {
  const gross = lines.reduce((a, l) => a + l.amountCents, 0);
  if (tax.mode === "exclusive") {
    const taxCents = divRoundHalfUp(gross * tax.rateBps, 10000);
    return { subtotalCents: gross, taxCents, totalCents: gross + taxCents };
  }
  if (tax.mode === "inclusive") {
    const subtotalCents = divRoundHalfUp(gross * 10000, 10000 + tax.rateBps);
    return { subtotalCents, taxCents: gross - subtotalCents, totalCents: gross };
  }
  return { subtotalCents: gross, taxCents: 0, totalCents: gross };
}

/** Plan-change proration over [periodStart, periodEnd) evaluated at `at`.
 *  Pure integer-cent math; negative net = credit owed to the customer. */
export function prorationQuote({ fromCents, toCents, periodStart, periodEnd, at } = {}) {
  validCents(fromCents, "fromCents", { allowZero: true });
  validCents(toCents, "toCents", { allowZero: true });
  for (const [v, n] of [[periodStart, "periodStart"], [periodEnd, "periodEnd"], [at, "at"]])
    if (!Number.isSafeInteger(v)) fail("INVALID_PERIOD", `${n} must be epoch ms`);
  const span = periodEnd - periodStart;
  if (span <= 0 || span > BILLING_LIMITS.maxPeriodDays * DAY || at < periodStart || at > periodEnd)
    fail("INVALID_PERIOD", "period must be positive, <=366d, and contain at");
  const remaining = periodEnd - at;
  const creditCents = divRoundHalfUp(fromCents * remaining, span);
  const chargeCents = divRoundHalfUp(toCents * remaining, span);
  return Object.freeze({ creditCents, chargeCents, netCents: chargeCents - creditCents,
    remainingMs: remaining, periodMs: span });
}

export class InvoiceDunningService {
  #now; #accounts = new Map(); #audit = [];
  constructor({ now = () => Date.now() } = {}) { this.#now = now; }

  #acct(accountId, create = false) {
    validId(accountId, "accountId");
    let a = this.#accounts.get(accountId);
    if (!a) {
      if (!create) return null;
      if (this.#accounts.size >= BILLING_LIMITS.maxAccounts) fail("LIMIT_EXCEEDED", "account cap reached");
      a = { invoices: new Map(), idempotency: new Map() };
      this.#accounts.set(accountId, a);
    }
    return a;
  }
  #get(accountId, invoiceId) {
    validId(invoiceId, "invoiceId");
    const inv = this.#acct(accountId)?.invoices.get(invoiceId);
    if (!inv) fail("NOT_FOUND", "invoice not found"); // stranger == nonexistent
    return inv;
  }
  #log(accountId, invoiceId, event) {
    const prev = this.#audit.at(-1)?.hash ?? "genesis";
    const entry = { seq: this.#audit.length + 1, at: this.#now(), accountHash: sha(accountId).slice(0, 16),
      invoiceId, event, prev };
    entry.hash = sha(JSON.stringify(entry));
    this.#audit.push(entry);
    if (this.#audit.length > BILLING_LIMITS.maxAuditEntries) this.#audit.splice(0, this.#audit.length - BILLING_LIMITS.maxAuditEntries);
  }
  #view(inv) { return clone(inv); }

  createInvoice(accountId, { invoiceId, currency, lines, tax, dueAt, idempotencyKey } = {}) {
    validId(invoiceId, "invoiceId"); validId(idempotencyKey, "idempotencyKey");
    if (!CURRENCIES.has(currency)) fail("INVALID_CURRENCY", "currency must be USD, EUR, or GBP (2-decimal allowlist)");
    if (!Array.isArray(lines) || lines.length < 1 || lines.length > BILLING_LIMITS.maxLines)
      fail("INVALID_LINES", `lines must be 1..${BILLING_LIMITS.maxLines}`);
    const normLines = lines.map((l) => {
      if (!l || typeof l !== "object") fail("INVALID_LINES", "each line must be an object");
      if (!Number.isSafeInteger(l.amountCents) || l.amountCents < 1 || l.amountCents > BILLING_LIMITS.maxLineCents)
        fail("INVALID_AMOUNT", "line amountCents must be positive integer cents within cap");
      return { description: cleanText(l.description, "line description"), amountCents: l.amountCents };
    });
    const normTax = normalizeTax(tax);
    if (!Number.isSafeInteger(dueAt)) fail("INVALID_PERIOD", "dueAt must be epoch ms");
    const payloadHash = sha(JSON.stringify({ invoiceId, currency, lines: normLines, tax: normTax, dueAt }));
    const acct = this.#acct(accountId, true);
    const seen = acct.idempotency.get(idempotencyKey);
    if (seen) {
      if (seen.payloadHash !== payloadHash) fail("IDEMPOTENCY_CONFLICT", "idempotency key reused with different payload");
      return this.#view(acct.invoices.get(seen.invoiceId));
    }
    if (acct.invoices.has(invoiceId)) fail("IDEMPOTENCY_CONFLICT", "invoiceId already exists");
    if (acct.invoices.size >= BILLING_LIMITS.maxInvoicesPerAccount) fail("LIMIT_EXCEEDED", "invoice cap reached");
    const inv = { invoiceId, accountId, currency, lines: normLines, tax: normTax, dueAt,
      ...totals(normLines, normTax), status: "draft", createdAt: this.#now(),
      finalizedAt: null, paidAt: null, providerRef: null, closedReason: null,
      dunning: { attempts: 0, firstFailureAt: null, lastReasonCode: null, attemptIds: [] } };
    acct.invoices.set(invoiceId, inv);
    acct.idempotency.set(idempotencyKey, { invoiceId, payloadHash });
    this.#log(accountId, invoiceId, "created");
    return this.#view(inv);
  }

  getInvoice(accountId, invoiceId) { return this.#view(this.#get(accountId, invoiceId)); }

  finalize(accountId, invoiceId) {
    const inv = this.#get(accountId, invoiceId);
    if (inv.status !== "draft") fail("INVALID_STATE", `cannot finalize a ${inv.status} invoice`);
    inv.status = "open"; inv.finalizedAt = this.#now();
    this.#log(accountId, invoiceId, "finalized");
    return this.#view(inv);
  }

  markPaid(accountId, invoiceId, { amountCents, providerRef } = {}) {
    const inv = this.#get(accountId, invoiceId);
    validId(providerRef, "providerRef");
    if (inv.status === "paid" && inv.providerRef === providerRef && amountCents === inv.totalCents)
      return this.#view(inv); // webhook replay is a no-op, not an error
    if (inv.status !== "open") fail("INVALID_STATE", `cannot pay a ${inv.status} invoice`);
    if (amountCents !== inv.totalCents)
      fail("AMOUNT_MISMATCH", "payment must equal invoice total exactly; reconcile partial/over payments explicitly");
    inv.status = "paid"; inv.paidAt = this.#now(); inv.providerRef = providerRef;
    this.#log(accountId, invoiceId, "paid");
    return this.#view(inv);
  }

  voidInvoice(accountId, invoiceId, { reason } = {}) {
    const inv = this.#get(accountId, invoiceId);
    if (inv.status !== "draft" && inv.status !== "open") fail("INVALID_STATE", `cannot void a ${inv.status} invoice`);
    inv.status = "void"; inv.closedReason = cleanText(reason, "void reason");
    this.#log(accountId, invoiceId, "voided");
    return this.#view(inv);
  }

  markUncollectible(accountId, invoiceId, { reason } = {}) {
    const inv = this.#get(accountId, invoiceId);
    if (inv.status !== "open") fail("INVALID_STATE", `cannot mark a ${inv.status} invoice uncollectible`);
    inv.status = "uncollectible"; inv.closedReason = cleanText(reason, "uncollectible reason");
    this.#log(accountId, invoiceId, "uncollectible");
    return this.#view(inv);
  }

  recordPaymentFailure(accountId, invoiceId, { attemptId, reasonCode } = {}) {
    const inv = this.#get(accountId, invoiceId);
    validId(attemptId, "attemptId");
    if (inv.dunning.attemptIds.includes(attemptId)) return this.#view(inv); // provider retry dedupe
    if (inv.status !== "open") fail("INVALID_STATE", `payment failure on a ${inv.status} invoice`);
    if (inv.dunning.attempts >= RETRY_OFFSET_DAYS.length)
      fail("INVALID_STATE", "dunning exhausted; no further automatic attempts");
    inv.dunning.attempts += 1;
    inv.dunning.attemptIds.push(attemptId);
    inv.dunning.firstFailureAt ??= this.#now();
    inv.dunning.lastReasonCode = cleanText(reasonCode ?? "unknown", "reasonCode");
    this.#log(accountId, invoiceId, "payment_failed");
    return this.#view(inv);
  }

  /** Actions due right now for an open invoice in dunning. Empty when
   *  paid/void/uncollectible/draft or the next retry is not yet due. */
  dueActions(accountId, invoiceId) {
    const inv = this.#get(accountId, invoiceId);
    if (inv.status !== "open" || inv.dunning.attempts === 0) return [];
    if (inv.dunning.attempts >= RETRY_OFFSET_DAYS.length)
      return [{ type: "dunning_exhausted", invoiceId, attempts: inv.dunning.attempts,
        graceDays: GRACE_DAYS, recommendation: "cancel_with_retention" }];
    const nextAt = inv.dunning.firstFailureAt + RETRY_OFFSET_DAYS[inv.dunning.attempts] * DAY;
    if (this.#now() < nextAt) return [];
    return [{ type: "retry_payment", invoiceId, attempt: inv.dunning.attempts + 1, dueAt: nextAt,
      graceEndsAt: inv.dunning.firstFailureAt + GRACE_DAYS * DAY }];
  }

  snapshot() {
    const invoices = [];
    for (const a of this.#accounts.values())
      for (const inv of a.invoices.values()) invoices.push(clone(inv));
    const body = { version: 1, invoices, audit: clone(this.#audit) };
    return { ...body, integrity: sha(JSON.stringify(body)) };
  }

  restore(snap) {
    const bad = (m) => fail("SNAPSHOT_INVALID", m);
    if (!snap || typeof snap !== "object" || snap.version !== 1 || !Array.isArray(snap.invoices)
      || !Array.isArray(snap.audit) || snap.audit.length > BILLING_LIMITS.maxAuditEntries) bad("shape");
    if (snap.integrity !== sha(JSON.stringify({ version: 1, invoices: snap.invoices, audit: snap.audit })))
      bad("integrity hash mismatch");
    const accounts = new Map();
    for (const raw of snap.invoices) {
      if (!raw || typeof raw !== "object" || !ID_RE.test(raw.accountId ?? "") || !ID_RE.test(raw.invoiceId ?? "")
        || !CURRENCIES.has(raw.currency) || !Array.isArray(raw.lines)
        || raw.lines.length < 1 || raw.lines.length > BILLING_LIMITS.maxLines
        || !["draft", "open", "paid", "void", "uncollectible"].includes(raw.status)
        || !raw.dunning || !Number.isSafeInteger(raw.dunning.attempts)
        || raw.dunning.attempts < 0 || raw.dunning.attempts > RETRY_OFFSET_DAYS.length
        || !Array.isArray(raw.dunning.attemptIds) || raw.dunning.attemptIds.length !== raw.dunning.attempts)
        bad("invoice shape");
      let tax; try { tax = normalizeTax(raw.tax); } catch { bad("tax"); }
      for (const l of raw.lines)
        if (!Number.isSafeInteger(l?.amountCents) || l.amountCents < 1 || l.amountCents > BILLING_LIMITS.maxLineCents)
          bad("line amount");
      const t = totals(raw.lines, tax);
      if (t.subtotalCents !== raw.subtotalCents || t.taxCents !== raw.taxCents || t.totalCents !== raw.totalCents)
        bad("totals do not recompute");
      let a = accounts.get(raw.accountId);
      if (!a) { if (accounts.size >= BILLING_LIMITS.maxAccounts) bad("account cap");
        a = { invoices: new Map(), idempotency: new Map() }; accounts.set(raw.accountId, a); }
      if (a.invoices.has(raw.invoiceId) || a.invoices.size >= BILLING_LIMITS.maxInvoicesPerAccount)
        bad("duplicate or over-cap invoice");
      a.invoices.set(raw.invoiceId, clone(raw));
    }
    this.#accounts = accounts;
    this.#audit = clone(snap.audit);
  }
}
