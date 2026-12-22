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
//     +1/+3/+5/+7 days. Recording a failure before its scheduled day is
//     DUNNING_NOT_DUE, so failure spam cannot burn the grace window in
//     seconds. Exhaustion recommends cancel_with_retention — the
//     entitlement FSM owns the actual cancel; this module never
//     silently voids or cancels anything.
//   - A providerRef settles exactly one invoice, across all accounts;
//     reuse on another invoice is PROVIDER_REF_REUSED (one provider
//     payment must never pay two invoices). Exact replay on the owning
//     invoice stays a no-op.
//   - snapshot() is version 2 and carries the idempotency map, so a
//     restart cannot resurrect a spent idempotency key into a duplicate
//     invoice. Its integrity hash is a corruption check, NOT
//     authentication (unkeyed): restore() is operator-only on a trusted
//     snapshot, and still re-validates every field, status consistency,
//     totals, idempotency payload hashes, providerRef uniqueness, and
//     the audit hash chain / monotonic seq before touching live state.
//     Version-1 snapshots (pre-audit, design-only, none persisted) are
//     refused rather than restored without idempotency.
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
const MAX_EPOCH_MS = Date.UTC(2100, 0, 1); // timestamps outside 1970..2100 are corrupt, not dates
const AUDIT_EVENTS = new Set(["created", "finalized", "paid", "voided", "uncollectible", "payment_failed"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export class BillingError extends Error {
  constructor(code, message) { super(message); this.name = "BillingError"; this.code = code; }
}
const fail = (code, msg) => { throw new BillingError(code, msg); };
const sha = (s) => createHash("sha256").update(s).digest("hex");
const clone = (v) => JSON.parse(JSON.stringify(v));
// Half-up for non-negative integer math: floor((n + d/2) / d). Callers
// pass the numerator as a BigInt product — multiplying in Number first
// (proration at the amount cap: ~1e9 cents * ~3e10 ms) rounds the
// product past 2^53 and loses whole cents before BigInt ever sees it.
const divRoundHalfUp = (n, d) => Number((n + BigInt(d) / 2n) / BigInt(d));

function validId(v, what) {
  // Ids are stored verbatim (snapshot, audit): a secret-shaped id would
  // persist a credential, so it is refused rather than redacted into a
  // different id than the caller thinks it used.
  if (typeof v !== "string" || !ID_RE.test(v) || redactString(v) !== v)
    fail("INVALID_ID", `${what} must be a bounded id string`);
  return v;
}
function validEpoch(v, what) {
  if (!Number.isSafeInteger(v) || v < 0 || v > MAX_EPOCH_MS)
    fail("INVALID_PERIOD", `${what} must be epoch ms in 1970..2100`);
  return v;
}
const exactKeys = (o, keys) => o && typeof o === "object" && !Array.isArray(o)
  && Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
function validCents(v, what, { allowZero = false } = {}) {
  if (!Number.isSafeInteger(v) || v < (allowZero ? 0 : 1) || v > BILLING_LIMITS.maxLineCents * BILLING_LIMITS.maxLines)
    fail("INVALID_AMOUNT", `${what} must be integer cents in range`);
  return v;
}
function cleanText(v, what) {
  if (typeof v !== "string" || !v.trim()) fail("INVALID_TEXT", `${what} is required`);
  return redactString(v.slice(0, 8192)).slice(0, BILLING_LIMITS.maxDescriptionChars);
}
// Restore-side twin: stored text must already be exactly what cleanText
// would have produced — longer, secret-shaped, or non-string is forgery.
function isCleanText(v) {
  try { return typeof v === "string" && cleanText(v, "text") === v; } catch { return false; }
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
    const taxCents = divRoundHalfUp(BigInt(gross) * BigInt(tax.rateBps), 10000);
    return { subtotalCents: gross, taxCents, totalCents: gross + taxCents };
  }
  if (tax.mode === "inclusive") {
    const subtotalCents = divRoundHalfUp(BigInt(gross) * 10000n, 10000 + tax.rateBps);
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
    validEpoch(v, n);
  const span = periodEnd - periodStart;
  if (span <= 0 || span > BILLING_LIMITS.maxPeriodDays * DAY || at < periodStart || at > periodEnd)
    fail("INVALID_PERIOD", "period must be positive, <=366d, and contain at");
  const remaining = periodEnd - at;
  const creditCents = divRoundHalfUp(BigInt(fromCents) * BigInt(remaining), span);
  const chargeCents = divRoundHalfUp(BigInt(toCents) * BigInt(remaining), span);
  return Object.freeze({ creditCents, chargeCents, netCents: chargeCents - creditCents,
    remainingMs: remaining, periodMs: span });
}

export class InvoiceDunningService {
  #now; #accounts = new Map(); #audit = []; #providerRefs = new Set();
  constructor({ now = () => Date.now() } = {}) {
    if (typeof now !== "function") fail("INVALID_CLOCK", "now must be a function");
    this.#now = now;
  }
  // A broken clock must fail before any mutation, never persist NaN/null
  // timestamps that later read as epoch 0 (instant dunning, backdated pay).
  #nowMs() {
    const t = this.#now();
    if (!Number.isSafeInteger(t) || t < 0 || t > MAX_EPOCH_MS)
      fail("INVALID_CLOCK", "now() must return epoch ms in 1970..2100");
    return t;
  }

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
  #log(accountId, invoiceId, event, at) {
    const last = this.#audit.at(-1);
    // seq derives from the last entry, not the retained length: after
    // the retention splice, length+1 repeats forever (every entry 5001).
    const entry = { seq: (last?.seq ?? 0) + 1, at, accountHash: sha(accountId).slice(0, 16),
      invoiceId, event, prev: last?.hash ?? "genesis" };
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
    validEpoch(dueAt, "dueAt");
    const at = this.#nowMs(); // validate clock before creating the account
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
      ...totals(normLines, normTax), status: "draft", createdAt: at,
      finalizedAt: null, paidAt: null, providerRef: null, closedReason: null,
      dunning: { attempts: 0, firstFailureAt: null, lastReasonCode: null, attemptIds: [] } };
    acct.invoices.set(invoiceId, inv);
    acct.idempotency.set(idempotencyKey, { invoiceId, payloadHash });
    this.#log(accountId, invoiceId, "created", at);
    return this.#view(inv);
  }

  getInvoice(accountId, invoiceId) { return this.#view(this.#get(accountId, invoiceId)); }

  finalize(accountId, invoiceId) {
    const inv = this.#get(accountId, invoiceId);
    if (inv.status !== "draft") fail("INVALID_STATE", `cannot finalize a ${inv.status} invoice`);
    const at = this.#nowMs();
    inv.status = "open"; inv.finalizedAt = at;
    this.#log(accountId, invoiceId, "finalized", at);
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
    if (this.#providerRefs.has(providerRef))
      fail("PROVIDER_REF_REUSED", "providerRef already settled another invoice; reconcile explicitly");
    const at = this.#nowMs();
    inv.status = "paid"; inv.paidAt = at; inv.providerRef = providerRef;
    this.#providerRefs.add(providerRef);
    this.#log(accountId, invoiceId, "paid", at);
    return this.#view(inv);
  }

  voidInvoice(accountId, invoiceId, { reason } = {}) {
    const inv = this.#get(accountId, invoiceId);
    if (inv.status !== "draft" && inv.status !== "open") fail("INVALID_STATE", `cannot void a ${inv.status} invoice`);
    const closedReason = cleanText(reason, "void reason"); // validate before mutating
    const at = this.#nowMs();
    inv.status = "void"; inv.closedReason = closedReason;
    this.#log(accountId, invoiceId, "voided", at);
    return this.#view(inv);
  }

  markUncollectible(accountId, invoiceId, { reason } = {}) {
    const inv = this.#get(accountId, invoiceId);
    if (inv.status !== "open") fail("INVALID_STATE", `cannot mark a ${inv.status} invoice uncollectible`);
    const closedReason = cleanText(reason, "uncollectible reason");
    const at = this.#nowMs();
    inv.status = "uncollectible"; inv.closedReason = closedReason;
    this.#log(accountId, invoiceId, "uncollectible", at);
    return this.#view(inv);
  }

  recordPaymentFailure(accountId, invoiceId, { attemptId, reasonCode } = {}) {
    const inv = this.#get(accountId, invoiceId);
    validId(attemptId, "attemptId");
    if (inv.dunning.attemptIds.includes(attemptId)) return this.#view(inv); // provider retry dedupe
    if (inv.status !== "open") fail("INVALID_STATE", `payment failure on a ${inv.status} invoice`);
    if (inv.dunning.attempts >= RETRY_OFFSET_DAYS.length)
      fail("INVALID_STATE", "dunning exhausted; no further automatic attempts");
    const cleanedReason = cleanText(reasonCode ?? "unknown", "reasonCode"); // before mutating/burning attemptId
    const at = this.#nowMs();
    if (inv.dunning.attempts >= 1
      && at < inv.dunning.firstFailureAt + RETRY_OFFSET_DAYS[inv.dunning.attempts] * DAY)
      fail("DUNNING_NOT_DUE", "next dunning retry is not due yet; grace window cannot be burned early");
    inv.dunning.attempts += 1;
    inv.dunning.attemptIds.push(attemptId);
    inv.dunning.firstFailureAt ??= at;
    inv.dunning.lastReasonCode = cleanedReason;
    this.#log(accountId, invoiceId, "payment_failed", at);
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
    if (this.#nowMs() < nextAt) return [];
    return [{ type: "retry_payment", invoiceId, attempt: inv.dunning.attempts + 1, dueAt: nextAt,
      graceEndsAt: inv.dunning.firstFailureAt + GRACE_DAYS * DAY }];
  }

  snapshot() {
    const invoices = [], idempotency = [];
    for (const [accountId, a] of this.#accounts) {
      for (const inv of a.invoices.values()) invoices.push(clone(inv));
      for (const [key, seen] of a.idempotency)
        idempotency.push({ accountId, key, invoiceId: seen.invoiceId, payloadHash: seen.payloadHash });
    }
    const body = { version: 2, invoices, idempotency, audit: clone(this.#audit) };
    return { ...body, integrity: sha(JSON.stringify(body)) };
  }

  restore(snap) {
    const bad = (m) => fail("SNAPSHOT_INVALID", m);
    const maxTotal = BILLING_LIMITS.maxAccounts * BILLING_LIMITS.maxInvoicesPerAccount;
    if (!exactKeys(snap, ["version", "invoices", "idempotency", "audit", "integrity"])
      || snap.version !== 2 || !Array.isArray(snap.invoices) || snap.invoices.length > maxTotal
      || !Array.isArray(snap.idempotency) || snap.idempotency.length > maxTotal
      || !Array.isArray(snap.audit) || snap.audit.length > BILLING_LIMITS.maxAuditEntries) bad("shape");
    if (snap.integrity !== sha(JSON.stringify(
      { version: 2, invoices: snap.invoices, idempotency: snap.idempotency, audit: snap.audit })))
      bad("integrity hash mismatch");
    const epochOrNull = (v) => v === null
      || (Number.isSafeInteger(v) && v >= 0 && v <= MAX_EPOCH_MS);
    const accounts = new Map(), providerRefs = new Set();
    for (const raw of snap.invoices) {
      if (!exactKeys(raw, ["invoiceId", "accountId", "currency", "lines", "tax", "dueAt",
          "subtotalCents", "taxCents", "totalCents", "status", "createdAt", "finalizedAt",
          "paidAt", "providerRef", "closedReason", "dunning"])
        || !CURRENCIES.has(raw.currency) || !Array.isArray(raw.lines)
        || raw.lines.length < 1 || raw.lines.length > BILLING_LIMITS.maxLines
        || !["draft", "open", "paid", "void", "uncollectible"].includes(raw.status)
        || !epochOrNull(raw.dueAt) || raw.dueAt === null || !epochOrNull(raw.createdAt)
        || raw.createdAt === null || !epochOrNull(raw.finalizedAt)
        || !epochOrNull(raw.paidAt)) bad("invoice shape");
      try { validId(raw.accountId, "accountId"); validId(raw.invoiceId, "invoiceId"); }
      catch { bad("invoice id"); }
      if (!exactKeys(raw.tax, ["mode", "jurisdiction", "rateBps", "reason"])) bad("tax shape");
      let tax; try { tax = normalizeTax(raw.tax); } catch { bad("tax"); }
      // Stored tax must be the canonical normalized form: no smuggled
      // jurisdiction/rate on a none decision, no extra secret fields.
      if (tax.mode !== raw.tax.mode || tax.jurisdiction !== raw.tax.jurisdiction
        || tax.rateBps !== raw.tax.rateBps || tax.reason !== raw.tax.reason) bad("tax not canonical");
      const lines = raw.lines.map((l) => {
        if (!exactKeys(l, ["description", "amountCents"]) || !isCleanText(l.description)
          || !Number.isSafeInteger(l.amountCents) || l.amountCents < 1
          || l.amountCents > BILLING_LIMITS.maxLineCents) bad("line");
        return { description: l.description, amountCents: l.amountCents };
      });
      const t = totals(lines, tax);
      if (t.subtotalCents !== raw.subtotalCents || t.taxCents !== raw.taxCents
        || t.totalCents !== raw.totalCents) bad("totals do not recompute");
      // Status/field consistency: a forged "paid" without a provider
      // payment, or an open invoice carrying one, never restores.
      const d = raw.dunning;
      if (!exactKeys(d, ["attempts", "firstFailureAt", "lastReasonCode", "attemptIds"])
        || !Number.isSafeInteger(d.attempts) || d.attempts < 0
        || d.attempts > RETRY_OFFSET_DAYS.length || !Array.isArray(d.attemptIds)
        || d.attemptIds.length !== d.attempts
        || new Set(d.attemptIds).size !== d.attemptIds.length
        || !epochOrNull(d.firstFailureAt)) bad("dunning shape");
      for (const id of d.attemptIds) { try { validId(id, "attemptId"); } catch { bad("attemptId"); } }
      if (d.attempts === 0
        ? (d.firstFailureAt !== null || d.lastReasonCode !== null)
        : (d.firstFailureAt === null || !isCleanText(d.lastReasonCode)
          || raw.finalizedAt === null || d.firstFailureAt < raw.finalizedAt)) bad("dunning state");
      if (raw.finalizedAt !== null && raw.finalizedAt < raw.createdAt) bad("finalized before created");
      const closed = raw.status === "void" || raw.status === "uncollectible";
      if (closed ? !isCleanText(raw.closedReason) : raw.closedReason !== null) bad("closedReason");
      if (raw.status === "draft"
        && (raw.finalizedAt !== null || d.attempts !== 0)) bad("draft state");
      if ((raw.status === "open" || raw.status === "uncollectible")
        && raw.finalizedAt === null) bad("finalizedAt required");
      if (raw.status === "paid") {
        if (raw.finalizedAt === null || raw.paidAt === null || raw.paidAt < raw.finalizedAt)
          bad("paid state");
        try { validId(raw.providerRef, "providerRef"); } catch { bad("providerRef"); }
        if (providerRefs.has(raw.providerRef)) bad("providerRef settles two invoices");
        providerRefs.add(raw.providerRef);
      } else if (raw.paidAt !== null || raw.providerRef !== null) bad("unpaid carrying payment");
      let a = accounts.get(raw.accountId);
      if (!a) { if (accounts.size >= BILLING_LIMITS.maxAccounts) bad("account cap");
        a = { invoices: new Map(), idempotency: new Map() }; accounts.set(raw.accountId, a); }
      if (a.invoices.has(raw.invoiceId) || a.invoices.size >= BILLING_LIMITS.maxInvoicesPerAccount)
        bad("duplicate or over-cap invoice");
      // Rebuild canonically field-by-field; nothing extra rides along.
      a.invoices.set(raw.invoiceId, { invoiceId: raw.invoiceId, accountId: raw.accountId,
        currency: raw.currency, lines, tax, dueAt: raw.dueAt, ...t, status: raw.status,
        createdAt: raw.createdAt, finalizedAt: raw.finalizedAt, paidAt: raw.paidAt,
        providerRef: raw.providerRef, closedReason: raw.closedReason,
        dunning: { attempts: d.attempts, firstFailureAt: d.firstFailureAt,
          lastReasonCode: d.lastReasonCode, attemptIds: [...d.attemptIds] } });
    }
    // Idempotency is a bijection with invoices and each payload hash
    // recomputes from the (immutable) invoice payload it claims.
    if (snap.idempotency.length !== snap.invoices.length) bad("idempotency count");
    const claimed = new Set();
    for (const e of snap.idempotency) {
      if (!exactKeys(e, ["accountId", "key", "invoiceId", "payloadHash"])
        || !/^[0-9a-f]{64}$/.test(e.payloadHash ?? "")) bad("idempotency shape");
      try { validId(e.accountId, "accountId"); validId(e.key, "idempotencyKey");
        validId(e.invoiceId, "invoiceId"); } catch { bad("idempotency id"); }
      const a = accounts.get(e.accountId), inv = a?.invoices.get(e.invoiceId);
      if (!inv || a.idempotency.has(e.key) || claimed.has(`${e.accountId}\0${e.invoiceId}`))
        bad("idempotency target");
      const expect = sha(JSON.stringify({ invoiceId: inv.invoiceId, currency: inv.currency,
        lines: inv.lines, tax: inv.tax, dueAt: inv.dueAt }));
      if (expect !== e.payloadHash) bad("idempotency payload hash");
      claimed.add(`${e.accountId}\0${e.invoiceId}`);
      a.idempotency.set(e.key, { invoiceId: e.invoiceId, payloadHash: e.payloadHash });
    }
    // Audit: monotonic seq, allowlisted events, hash chain recomputes.
    // A retention-truncated chain starts mid-sequence; its first prev
    // is the (removed) predecessor's hash, everything after must link.
    let prevSeq = 0, prevHash = null;
    for (const e of snap.audit) {
      if (!exactKeys(e, ["seq", "at", "accountHash", "invoiceId", "event", "prev", "hash"])
        || !Number.isSafeInteger(e.seq) || e.seq <= prevSeq || !epochOrNull(e.at) || e.at === null
        || !/^[0-9a-f]{16}$/.test(e.accountHash ?? "") || !AUDIT_EVENTS.has(e.event)
        || !/^[0-9a-f]{64}$/.test(e.hash ?? "")) bad("audit shape");
      try { validId(e.invoiceId, "invoiceId"); } catch { bad("audit invoiceId"); }
      if (prevHash === null
        ? (e.seq === 1 ? e.prev !== "genesis" : !/^[0-9a-f]{64}$/.test(e.prev ?? ""))
        : e.prev !== prevHash) bad("audit chain");
      const expect = sha(JSON.stringify({ seq: e.seq, at: e.at, accountHash: e.accountHash,
        invoiceId: e.invoiceId, event: e.event, prev: e.prev }));
      if (expect !== e.hash) bad("audit hash");
      prevSeq = e.seq; prevHash = e.hash;
    }
    this.#accounts = accounts;
    this.#providerRefs = providerRefs;
    this.#audit = clone(snap.audit);
  }
}
