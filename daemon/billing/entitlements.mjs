// Hosted-tier entitlements — the FSM from docs/entitlements.md, as code.
//
// Design-only tier: no payment provider account exists, checkout is a
// disabled stub (checkout.mjs), and nothing here is wired to a live
// webhook endpoint yet. This module is the seam that endpoint will call,
// built and tested now so the money path is never improvised later:
//
//   verify signature -> applyBillingEvent (idempotent) -> persist
//
// Rules carried from the doc, verbatim in behavior:
//   - Every transition is driven by a verified provider webhook or an
//     explicit operator action — never a client request or a redirect.
//   - Dedupe on provider event id (webhooks retry; provisioning is
//     idempotent). A duplicate is a no-op, not an error.
//   - past_due gets a 7-day grace; existing runs finish, new runs may
//     start during grace. No silent cutoff.
//   - paused (provider pause: Paddle subscription.paused, Stripe
//     status=paused) blocks new runs until the subscription resumes;
//     billing is paused too, so no grace clock runs underneath it.
//   - canceled retains the workspace 30 days for export/reactivation.
//   - suspended (AUP/abuse/dispute) blocks new runs immediately and is
//     lifted only by operator review — a payment success must not
//     silently un-suspend, and neither may cancel + re-checkout: the
//     suspensionHold flag survives subscription_deleted until an
//     operator_reinstate clears it.
//   - Tier limits are copied onto the record at provisioning/upgrade, so
//     a later tier-table change never rewrites a paying customer.
//     Upgrades apply immediately; downgrades at currentPeriodEnd.
//   - Webhooks are not ordered: a provider event strictly older than
//     the last applied providerEventAt is ignored (a late
//     payment_failed must not re-grace a paid record, an old checkout
//     must not reactivate after deletion). Same-second events apply
//     (Stripe `created` is second-granular); disputes and operator
//     actions are exempt — a late dispute is still an open dispute.
//   - Unknown/illegal transitions are ignored with a reason. Unknown
//     state is said out loud, never guessed into an upgrade.
import crypto from "node:crypto";
import fs from "node:fs";
import { TIERS } from "./checkout.mjs";
import { writeFileAtomicSync } from "../core/atomic-files.mjs";

export const GRACE_DAYS = 7;
export const RETENTION_DAYS = 30;
const DAY_MS = 86400e3;
const MAX_SEEN_EVENT_IDS = 500;

const iso = (d) => new Date(d).toISOString();
const plusDays = (d, n) => iso(new Date(d).getTime() + n * DAY_MS);

function tierLimits(tier) {
  const t = TIERS[tier];
  return { seats: t.seats, concurrentRuns: t.concurrentRuns, workspaceGb: t.workspaceGb };
}

function provision(event, now, previous) {
  if (!Object.hasOwn(TIERS, event.tier ?? "")) {
    throw new TypeError(
      `Unknown tier: ${String(event.tier)}. Expected one of ${Object.keys(TIERS).join(", ")}.`);
  }
  if (!event.accountId) throw new TypeError("accountId is required to provision an entitlement.");
  return {
    accountId: event.accountId,
    tier: event.tier,
    ...tierLimits(event.tier),
    status: "active",
    provider: event.provider ?? previous?.provider ?? null,
    providerCustomerId: event.providerCustomerId ?? previous?.providerCustomerId ?? null,
    providerSubscriptionId: event.providerSubscriptionId ?? previous?.providerSubscriptionId ?? null,
    currentPeriodEnd: event.currentPeriodEnd ?? previous?.currentPeriodEnd ?? null,
    graceUntil: null,
    retentionUntil: null,
    pendingTier: null,
    pendingTierEffectiveAt: null,
    suspensionHold: false,
    lastProviderEventAt: previous?.lastProviderEventAt ?? null,
    createdAt: previous?.createdAt ?? iso(now),
    updatedAt: iso(now),
    seenEventIds: previous?.seenEventIds ?? [],
  };
}

/**
 * Apply one verified billing event. Pure: returns a new record, never
 * mutates the input. `event.id` is the provider event id (dedupe key);
 * operator actions pass their own unique id. Returns
 * { record, applied, duplicate?, reason? }.
 */
export function applyBillingEvent(record, event, now = new Date()) {
  if (!event || typeof event.id !== "string" || !event.id || typeof event.type !== "string") {
    throw new TypeError("Billing event requires a string id (dedupe key) and type.");
  }
  if (record?.seenEventIds?.includes(event.id)) {
    return { record, applied: false, duplicate: true, reason: "duplicate provider event id" };
  }
  const eventAtMs = typeof event.providerEventAt === "string"
    ? Date.parse(event.providerEventAt) : NaN;
  const done = (next) => ({
    record: {
      ...next,
      // Watermark only moves forward, and only on applied events.
      lastProviderEventAt: Number.isFinite(eventAtMs)
        && !(Date.parse(next.lastProviderEventAt ?? "") > eventAtMs)
        ? iso(eventAtMs) : (next.lastProviderEventAt ?? null),
      updatedAt: iso(now),
      seenEventIds: [...(next.seenEventIds ?? []), event.id].slice(-MAX_SEEN_EVENT_IDS),
    },
    applied: true,
  });
  const ignore = (reason) => ({ record, applied: false, reason });

  // Webhooks are not ordered. After cancel + re-checkout the record
  // points at the NEW subscription, but a late event for the OLD one
  // (deleted / payment_failed / updated / invoice paid) still carries
  // the account id and would cancel, grace, re-tier, or re-date the
  // paying subscription. Subscription-scoped events must name the
  // subscription on the record when both sides carry an id (and the
  // same provider, so an id string collision across providers cannot
  // match). Events without a subscription id (disputes, operator
  // actions) and records without one (legacy) cannot be proven stale
  // and fall through to the per-type guards below.
  const SUBSCRIPTION_SCOPED = new Set([
    "payment_failed", "payment_succeeded",
    "subscription_updated", "subscription_deleted", "subscription_paused",
  ]);
  if (record && SUBSCRIPTION_SCOPED.has(event.type)
      && event.providerSubscriptionId && record.providerSubscriptionId
      && (event.providerSubscriptionId !== record.providerSubscriptionId
        || (event.provider && record.provider && event.provider !== record.provider))) {
    return ignore(
      `stale event for subscription ${event.providerSubscriptionId}; `
      + `record is on ${record.providerSubscriptionId}`);
  }

  const ORDER_GUARDED = new Set([
    "subscription_created", "checkout_completed",
    "payment_failed", "payment_succeeded",
    "subscription_updated", "subscription_deleted", "subscription_paused",
  ]);
  if (record && ORDER_GUARDED.has(event.type) && Number.isFinite(eventAtMs)) {
    const lastMs = Date.parse(record.lastProviderEventAt ?? "");
    if (Number.isFinite(lastMs) && eventAtMs < lastMs) {
      return ignore(
        `out-of-order provider event at ${iso(eventAtMs)}; `
        + `last applied at ${iso(lastMs)}`);
    }
  }

  switch (event.type) {
    case "subscription_created":
    case "checkout_completed": {
      // Fresh provision, or reactivation of a canceled record still in
      // retention. A suspended record is NOT reactivated by checkout —
      // operator review only.
      if (record?.status === "suspended" || record?.suspensionHold) {
        return ignore("suspended: operator review required");
      }
      if ((record?.status === "active" || record?.status === "paused")
          && record.providerSubscriptionId
          && event.providerSubscriptionId
          && record.providerSubscriptionId !== event.providerSubscriptionId) {
        return ignore(`already ${record.status} under a different subscription`);
      }
      return done(provision(event, now, record));
    }
    case "payment_failed": {
      if (!record) return ignore("no entitlement record");
      if (record.status !== "active" && record.status !== "past_due") {
        return ignore(`payment_failed does not apply from ${record.status}`);
      }
      // Repeat failures do not extend grace past the first failure.
      return done({
        ...record, status: "past_due",
        graceUntil: record.graceUntil ?? plusDays(now, GRACE_DAYS),
      });
    }
    case "payment_succeeded": {
      if (!record) return ignore("no entitlement record");
      if (record.status === "suspended") return ignore("suspended: operator review required");
      if (record.status === "canceled") return ignore("canceled: needs a new subscription");
      if (record.status === "paused") return ignore("paused: subscription resume required");
      // Unknown status is never guessed into active by a payment.
      if (record.status !== "active" && record.status !== "past_due") {
        return ignore(`payment_succeeded does not apply from unknown status ${String(record.status)}`);
      }
      return done({
        ...record, status: "active", graceUntil: null,
        currentPeriodEnd: event.currentPeriodEnd ?? record.currentPeriodEnd,
      });
    }
    case "subscription_updated": {
      if (!record) return ignore("no entitlement record");
      if (!Object.hasOwn(TIERS, event.tier ?? "")) {
        throw new TypeError(`Unknown tier: ${String(event.tier)}.`);
      }
      if (record.status === "canceled" || record.status === "suspended") {
        return ignore(`subscription_updated does not apply from ${record.status}`);
      }
      if (record.status !== "active" && record.status !== "past_due"
          && record.status !== "paused") {
        return ignore(`subscription_updated does not apply from unknown status ${String(record.status)}`);
      }
      // A legacy/corrupt record tier has no price to compare against;
      // ignore with a reason instead of crashing the webhook path.
      if (!Object.hasOwn(TIERS, record.tier ?? "")) {
        return ignore(`unknown record tier: ${String(record.tier)}; operator review required`);
      }
      const periodEnd = event.currentPeriodEnd ?? record.currentPeriodEnd;
      // Resume (Paddle subscription.resumed, Stripe updated back to
      // active) arrives as subscription_updated: a paused record
      // returns to active; past_due still needs payment_succeeded.
      const resumed = record.status === "paused"
        ? { status: "active", graceUntil: null } : {};
      const isUpgrade = TIERS[event.tier].priceUsdMonthly > TIERS[record.tier].priceUsdMonthly;
      if (isUpgrade || event.tier === record.tier) {
        return done({
          ...record, ...resumed, tier: event.tier, ...tierLimits(event.tier),
          pendingTier: null, pendingTierEffectiveAt: null,
          currentPeriodEnd: periodEnd,
        });
      }
      // Downgrade: paid-for limits hold until the period they paid for
      // ends. But a downgrade already pending keeps its earliest
      // effective date: the renewal subscription.updated carries the
      // new price AND the new period end, and re-pending to that date
      // would extend the higher tier another period on every renewal
      // (applyDueChanges only runs on read, so an idle account's
      // downgrade would never land). Already due — including paused
      // across the effective date, then resumed — applies now.
      const pendingMs = record.pendingTier
        ? Date.parse(record.pendingTierEffectiveAt ?? "") : NaN;
      if (record.pendingTier
          && (!Number.isFinite(pendingMs) || pendingMs <= now.getTime())) {
        return done({
          ...record, ...resumed, tier: event.tier, ...tierLimits(event.tier),
          pendingTier: null, pendingTierEffectiveAt: null,
          currentPeriodEnd: periodEnd,
        });
      }
      const periodMs = Date.parse(periodEnd ?? "");
      const effectiveAt = Number.isFinite(pendingMs)
        ? iso(Math.min(pendingMs,
            Number.isFinite(periodMs) ? periodMs : pendingMs))
        : periodEnd;
      return done({
        ...record, ...resumed, pendingTier: event.tier,
        pendingTierEffectiveAt: effectiveAt, currentPeriodEnd: periodEnd,
      });
    }
    case "subscription_paused": {
      if (!record) return ignore("no entitlement record");
      if (record.status === "paused") return ignore("already paused");
      if (record.status !== "active" && record.status !== "past_due") {
        return ignore(`subscription_paused does not apply from ${record.status}`);
      }
      // Grace clock stops with billing: resume re-derives state from
      // the provider instead of inheriting a stale grace deadline.
      return done({ ...record, status: "paused", graceUntil: null });
    }
    case "subscription_deleted": {
      if (!record) return ignore("no entitlement record");
      if (record.status === "canceled") return ignore("already canceled");
      return done({
        ...record, status: "canceled", graceUntil: null,
        pendingTier: null, pendingTierEffectiveAt: null,
        retentionUntil: plusDays(now, RETENTION_DAYS),
      });
    }
    case "dispute_opened":
    case "operator_suspend": {
      if (!record) return ignore("no entitlement record");
      // A dispute landing after cancellation still holds the account:
      // status stays canceled, but re-checkout needs operator review.
      if (record.status === "canceled") return done({ ...record, suspensionHold: true });
      return done({ ...record, status: "suspended", suspensionHold: true });
    }
    case "operator_reinstate": {
      if (!record) return ignore("no entitlement record");
      if (record.status === "suspended") {
        return done({ ...record, status: "active", suspensionHold: false });
      }
      // Hold on a canceled record: lift the hold only — there is no
      // live subscription to restore, a fresh checkout provisions anew.
      if (record.suspensionHold) return done({ ...record, suspensionHold: false });
      return ignore(`not suspended (${record.status})`);
    }
    case "operator_terminate": {
      if (!record) return ignore("no entitlement record");
      if (record.status === "canceled") return ignore("already canceled");
      return done({
        ...record, status: "canceled", graceUntil: null,
        retentionUntil: plusDays(now, RETENTION_DAYS),
      });
    }
    default:
      return ignore(`unknown event type: ${event.type}`);
  }
}

/**
 * Time-driven transitions, applied explicitly (the caller runs this on
 * read/schedule — never a timer guessing at provider state):
 * past_due past graceUntil -> canceled + retention; a pending downgrade
 * whose effective date has passed -> applied.
 */
export function applyDueChanges(record, now = new Date()) {
  if (!record) return record;
  let next = record;
  if (next.status === "past_due" && next.graceUntil && now > new Date(next.graceUntil)) {
    next = {
      ...next, status: "canceled", graceUntil: null,
      pendingTier: null, pendingTierEffectiveAt: null,
      retentionUntil: plusDays(next.graceUntil, RETENTION_DAYS),
      updatedAt: iso(now),
    };
  }
  if (next.pendingTier && (next.status === "active" || next.status === "past_due")) {
    if (!Object.hasOwn(TIERS, next.pendingTier)) {
      // Corrupt pending tier: clear it rather than crash every read.
      next = { ...next, pendingTier: null, pendingTierEffectiveAt: null, updatedAt: iso(now) };
    } else {
      const effectiveAt = new Date(next.pendingTierEffectiveAt ?? NaN);
      // A missing/invalid effective date must not keep the higher
      // tier forever: the downgrade was already requested, apply it.
      if (!Number.isFinite(effectiveAt.getTime()) || now >= effectiveAt) {
        next = {
          ...next, tier: next.pendingTier, ...tierLimits(next.pendingTier),
          pendingTier: null, pendingTierEffectiveAt: null, updatedAt: iso(now),
        };
      }
    }
  }
  return next;
}

const KNOWN_STATUSES = new Set(["active", "past_due", "canceled", "suspended", "paused"]);

/** May a new run start? Ceiling is account-level; over it, runs queue. */
export function canStartRun(record, { activeRuns, now = new Date() } = {}) {
  if (!record) return { allowed: false, reason: "no entitlement record", ceiling: 0 };
  const current = applyDueChanges(record, now);
  // A missing/corrupt ceiling is 0, never unlimited.
  const ceiling = Number.isFinite(current.concurrentRuns) && current.concurrentRuns >= 0
    ? current.concurrentRuns : 0;
  if (current.status === "suspended" || current.suspensionHold) {
    return { allowed: false, reason: "suspended pending operator review", ceiling };
  }
  if (current.status === "canceled") {
    return { allowed: false, reason: "subscription canceled", ceiling };
  }
  if (current.status === "paused") {
    return { allowed: false, reason: "subscription paused", ceiling };
  }
  // Unknown state is said out loud and denied, never allowed by fallthrough.
  if (!KNOWN_STATUSES.has(current.status)) {
    return { allowed: false, reason: `unknown entitlement status: ${String(current.status)}`, ceiling };
  }
  if (current.status === "past_due") {
    const graceUntil = new Date(current.graceUntil ?? NaN);
    if (!Number.isFinite(graceUntil.getTime())) {
      return { allowed: false, reason: "payment grace deadline unknown; operator review required", ceiling };
    }
    if (now > graceUntil) {
      return { allowed: false, reason: "payment grace period expired", ceiling };
    }
  }
  if (ceiling !== current.concurrentRuns) {
    return { allowed: false, reason: "concurrent-run ceiling unknown; operator review required", ceiling };
  }
  // An unknown run count cannot prove headroom under the ceiling.
  if (!Number.isFinite(activeRuns) || activeRuns < 0) {
    return { allowed: false, reason: "active run count unknown; run queues", ceiling };
  }
  if (activeRuns >= ceiling) {
    return {
      allowed: false,
      reason: `concurrent-run ceiling reached (${ceiling}); run queues`,
      ceiling,
    };
  }
  return { allowed: true, reason: current.status, ceiling };
}

/**
 * Verify a provider webhook signature BEFORE parsing trust.
 * Stripe: header `t=<unix>,v1=<hex>`, signed payload `${t}.${rawBody}`.
 * Paddle: header `ts=<unix>;h1=<hex>`, signed payload `${ts}:${rawBody}`.
 * Both HMAC-SHA256. Timestamp outside tolerance => replay, rejected.
 * Returns false (never throws) on any malformed input or empty secret.
 */
export function verifyWebhookSignature({
  provider, rawBody, signatureHeader, secret,
  now = new Date(), toleranceSec = 300,
} = {}) {
  // Exact provider match: anything else must not fall through to the
  // Stripe format and verify under the wrong scheme.
  if (provider !== "stripe" && provider !== "paddle") return false;
  if (!Number.isFinite(toleranceSec) || toleranceSec < 0) return false;
  if (!secret || typeof rawBody !== "string" || typeof signatureHeader !== "string") return false;
  const sep = provider === "paddle" ? ";" : ",";
  const fields = {};
  for (const part of signatureHeader.split(sep)) {
    const eq = part.indexOf("=");
    if (eq > 0) fields[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
  }
  const tsRaw = provider === "paddle" ? fields.ts : fields.t;
  const sig = provider === "paddle" ? fields.h1 : fields.v1;
  const ts = Number(tsRaw);
  if (!Number.isFinite(ts) || !sig || !/^[0-9a-f]+$/i.test(sig)) return false;
  if (Math.abs(now.getTime() / 1000 - ts) > toleranceSec) return false;
  const signed = provider === "paddle" ? `${tsRaw}:${rawBody}` : `${tsRaw}.${rawBody}`;
  const expected = crypto.createHmac("sha256", secret).update(signed).digest();
  const given = Buffer.from(sig, "hex");
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/**
 * JSON-file store, one record per account, written atomically (0600)
 * via the shared writer. Seen event ids persist with the record, so
 * dedupe survives restarts. Corrupt file throws loudly — billing state
 * is never silently reset to empty.
 */
export class EntitlementStore {
  constructor(file) {
    this.file = file;
    // Null-prototype map: account ids are provider-controlled strings,
    // and "__proto__"/"constructor" must persist like any other id
    // instead of mutating the prototype and vanishing from the JSON.
    this.records = Object.create(null);
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error(`Entitlement store ${file} is not a JSON object; refusing to reset billing state.`);
      }
      this.records = Object.assign(Object.create(null), parsed);
    }
  }

  get(accountId) {
    return Object.hasOwn(this.records, accountId) ? this.records[accountId] : null;
  }

  applyEvent(event, now = new Date()) {
    // Match by account, then subscription, then — for events that carry
    // neither (a dispute names only the customer) — a unique customer
    // match. Two records under one customer is ambiguous: never guess
    // which account a dispute suspends.
    // Provider ids are provider-scoped namespaces: a paddle id string
    // that equals a stripe record's id is a collision, not a match.
    // One provider subscription is one entitlement: an event naming a
    // subscription already owned by a different account is refused for
    // operator review instead of provisioning a second account off the
    // same paid subscription (later account-less events would then hit
    // whichever duplicate came first, leaving the other active).
    const sameProvider = (r) => !event?.provider || !r.provider
      || r.provider === event.provider;
    let accountId = event?.accountId;
    if (event?.providerSubscriptionId) {
      const owners = Object.entries(this.records)
        .filter(([, r]) => r.providerSubscriptionId === event.providerSubscriptionId
          && sameProvider(r))
        .map(([id]) => id);
      if (owners.length > 1) {
        return { record: null, applied: false, reason: "event subscription matches multiple accounts; operator review required" };
      }
      if (owners.length === 1) {
        if (accountId && accountId !== owners[0]) {
          return { record: null, applied: false, reason: "event subscription already belongs to a different account; operator review required" };
        }
        accountId = owners[0];
      }
    }
    if (!accountId && event?.providerCustomerId) {
      const byCustomer = Object.entries(this.records)
        .filter(([, r]) => r.providerCustomerId === event.providerCustomerId
          && sameProvider(r));
      if (byCustomer.length === 1) accountId = byCustomer[0][0];
      else if (byCustomer.length > 1) {
        return { record: null, applied: false, reason: "event customer matches multiple accounts; operator review required" };
      }
    }
    if (!accountId) {
      return { record: null, applied: false, reason: "event carries no accountId and matches no subscription" };
    }
    const result = applyBillingEvent(this.records[accountId] ?? null,
      { ...event, accountId }, now);
    if (result.applied) {
      const previous = Object.hasOwn(this.records, accountId)
        ? this.records[accountId] : undefined;
      this.records[accountId] = result.record;
      try {
        writeFileAtomicSync(this.file, JSON.stringify(this.records, null, 2) + "\n");
      } catch (err) {
        // Roll back: an event applied only in memory would dedupe the
        // provider's retry and never reach disk, losing the record on
        // restart. Throwing lets the webhook endpoint return non-2xx
        // so the provider retries against clean state.
        if (previous === undefined) delete this.records[accountId];
        else this.records[accountId] = previous;
        throw err;
      }
    }
    return result;
  }
}
