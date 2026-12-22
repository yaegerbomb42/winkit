// Step 77 — Cloud bounded compute slots (design-only core, honestly unwired).
//
// Gap this closes: computer/quota.mjs bounds disk per session, but nothing
// modeled the cloud slot pool itself — no per-account slot quota (plan:
// 3 standard / 1 heavy), no reserve-before-dispatch lease, no waitlist, no
// margin-floor pricing. A hosted tier built on ad-hoc counters would
// oversell capacity, double-free on retried releases, and could price
// below cost.
//
// This is a pure in-memory library core: no container is started, no
// network/provider call, no charge is made. Wiring (HTTP route + container
// lifecycle + billing settle) is a follow-up slice; the caller MUST derive
// `account` from an authenticated session (step 74), never from request
// body, and MUST treat snapshot()/restore() as operator-only (snapshots
// contain account ids and lease state).
//
// Invariants: reserve-before-dispatch (dispatch only from a live reserved
// lease), per-account quota counts reserved+active+waitlisted, capacity is
// never oversold, release/expire frees exactly once and promotes the FIFO
// waitlist head per tier, idempotency exactly-once per (account, key),
// integer-cent pricing with a margin floor, metering never negative
// (backwards clock = 0 minutes + clockAnomaly flag, honest UNCERTAIN),
// every axis bounded, audit hash-chained metadata-only (hashed accounts).
//
// Lease phases are each bounded: a reserved lease must dispatch within
// leaseMs (or claimWindowMs after waitlist promotion; heartbeat cannot
// extend a reserved claim), an active lease expires at dispatchedAt+leaseMs
// and heartbeat only extends it, never shrinks it, capped at
// dispatchedAt+maxLeaseMs. priceCentsPerHour 0 is an intentional free slot
// (caller-authorized promo/internal); quoteSlot() never prices paid time 0.
// Idempotency/prune retention is bounded: a pruned terminal lease's key
// stays burned until idempotency eviction under pressure, after which a
// replay is a new reservation — exactly-once holds within the retained
// window (maxLeases/maxIdempotencyKeys), not forever. list() is paginated
// (default 100, max 1000). restore() strictly revalidates every field,
// state/timestamp/metering relation, idempotency entry, and the audit hash
// chain, because the snapshot integrity hash is unkeyed: a forged snapshot
// with a recomputed hash must still not oversell, hold a slot forever, or
// forge a charge.
import { createHash, randomUUID } from "node:crypto";

export const SLOT_LIMITS = Object.freeze({
  maxCapacityPerTier: 10000,
  maxAccounts: 10000,
  maxLeases: 20000,          // retained lease records (incl. terminal)
  maxWaitlistPerTier: 1000,
  maxIdempotencyKeys: 20000,
  maxAuditEntries: 10000,
  minLeaseMs: 1000,
  maxLeaseMs: 24 * 60 * 60 * 1000,
  claimWindowMs: 5 * 60 * 1000, // promoted waitlist lease must dispatch within this
  marginFloorBps: 2000,         // price >= cost * 1.20, never below
  maxPriceCentsPerHour: 100000,
  maxQuoteMinutes: 60 * 24 * 31,
});

export const SLOT_TIERS = Object.freeze({
  standard: Object.freeze({ cpuMilli: 2000, memMiB: 4096, diskGiB: 20, perAccount: 3 }),
  heavy: Object.freeze({ cpuMilli: 8000, memMiB: 16384, diskGiB: 80, perAccount: 1 }),
});

export class SlotError extends Error {
  constructor(code, message) { super(message || code); this.code = code; }
}
const fail = (code, msg) => { throw new SlotError(code, msg); };
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const ACCT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SLOT_ID_RE = /^slot-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const exactKeys = (obj, keys) =>
  obj !== null && typeof obj === "object" && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every((k) => Object.hasOwn(obj, k));
const isInt = (n) => Number.isSafeInteger(n);

function validAccount(a) {
  if (typeof a !== "string" || !ACCT_RE.test(a)) fail("invalid_account");
  return a;
}
function validTier(t) {
  if (typeof t !== "string" || !Object.hasOwn(SLOT_TIERS, t)) fail("invalid_tier");
  return t;
}

// Margin-positive quote: integer cents only, BigInt math, ceil so paid
// time never prices to 0 and rounding never eats the margin.
export function quoteSlot({ tier, minutes, costCentsPerHour, marginBps } = {}) {
  validTier(tier);
  if (!isInt(minutes) || minutes < 1 || minutes > SLOT_LIMITS.maxQuoteMinutes ||
      !isInt(costCentsPerHour) || costCentsPerHour < 1 ||
      costCentsPerHour > SLOT_LIMITS.maxPriceCentsPerHour ||
      !isInt(marginBps) || marginBps > 100000) fail("invalid_quote");
  if (marginBps < SLOT_LIMITS.marginFloorBps) fail("margin_below_floor");
  const num = BigInt(costCentsPerHour) * BigInt(10000 + marginBps);
  const priceCentsPerHour = Number((num + 9999n) / 10000n);
  if (priceCentsPerHour > SLOT_LIMITS.maxPriceCentsPerHour) fail("invalid_quote");
  const totalNum = BigInt(priceCentsPerHour) * BigInt(minutes);
  const totalCents = Number((totalNum + 59n) / 60n);
  return Object.freeze({ tier, minutes, costCentsPerHour, marginBps, priceCentsPerHour, totalCents });
}

const LIVE = new Set(["reserved", "active", "waitlisted"]);
const TERMINAL = new Set(["released", "expired", "cancelled"]);

export class CloudSlots {
  #capacity; #now; #leases = new Map(); #idem = new Map(); #audit = [];
  #auditDropped = 0; #auditAnchor = "0".repeat(64); #seq = 0;

  constructor({ capacity = { standard: 0, heavy: 0 }, now = Date.now } = {}) {
    if (!capacity || typeof capacity !== "object" || Array.isArray(capacity) ||
        !Object.keys(capacity).every((k) => Object.hasOwn(SLOT_TIERS, k))) fail("invalid_capacity");
    this.#capacity = {};
    for (const tier of Object.keys(SLOT_TIERS)) {
      const c = capacity[tier] ?? 0;
      if (!isInt(c) || c < 0 || c > SLOT_LIMITS.maxCapacityPerTier) fail("invalid_capacity");
      this.#capacity[tier] = c;
    }
    if (typeof now !== "function") fail("invalid_capacity");
    this.#now = now;
  }

  #log(event, lease) {
    const entry = {
      seq: ++this.#seq, at: this.#now(), event,
      slotId: lease.slotId, tier: lease.tier, state: lease.state,
      accountHash: sha256(lease.account).slice(0, 16),
      prev: this.#audit.length ? this.#audit[this.#audit.length - 1].hash : this.#auditAnchor,
    };
    entry.hash = sha256(JSON.stringify([entry.seq, entry.at, entry.event, entry.slotId, entry.tier, entry.state, entry.accountHash, entry.prev]));
    this.#audit.push(entry);
    if (this.#audit.length > SLOT_LIMITS.maxAuditEntries) {
      const dropped = this.#audit.splice(0, this.#audit.length - SLOT_LIMITS.maxAuditEntries);
      this.#auditDropped += dropped.length;
      this.#auditAnchor = dropped[dropped.length - 1].hash;
    }
  }

  #leasedCount(tier) {
    let n = 0;
    for (const l of this.#leases.values())
      if (l.tier === tier && (l.state === "reserved" || l.state === "active")) n++;
    return n;
  }
  #accountCount(account, tier) {
    let n = 0;
    for (const l of this.#leases.values())
      if (l.account === account && l.tier === tier && LIVE.has(l.state)) n++;
    return n;
  }
  #waitlist(tier) {
    return [...this.#leases.values()]
      .filter((l) => l.tier === tier && l.state === "waitlisted")
      .sort((a, b) => a.createdSeq - b.createdSeq);
  }
  #public(l, extra = {}) {
    const out = {
      slotId: l.slotId, tier: l.tier, state: l.state,
      createdAt: l.createdAt, expiresAt: l.expiresAt,
      priceCentsPerHour: l.priceCentsPerHour, duplicate: false, ...extra,
    };
    if (l.state === "waitlisted")
      out.position = this.#waitlist(l.tier).findIndex((x) => x.slotId === l.slotId) + 1;
    if (TERMINAL.has(l.state)) {
      out.meteredMinutes = l.meteredMinutes; out.chargeCents = l.chargeCents;
      out.clockAnomaly = l.clockAnomaly;
    }
    return out;
  }
  #own(account, slotId) {
    const l = typeof slotId === "string" ? this.#leases.get(slotId) : undefined;
    if (!l || l.account !== account) fail("not_found"); // stranger == nonexistent
    return l;
  }
  #settle(l, endState) {
    const now = this.#now();
    const start = l.dispatchedAt ?? l.createdAt;
    // Metering caps at lease expiry: a late sweep/release never bills
    // past the lease the account actually held.
    const end = l.dispatchedAt != null && l.expiresAt != null ? Math.min(now, l.expiresAt) : now;
    const elapsed = end - start;
    l.clockAnomaly = elapsed < 0;
    l.meteredMinutes = l.clockAnomaly ? 0 : Math.ceil(elapsed / 60000);
    // Reserved-but-never-dispatched and waitlist time is not metered.
    if (l.dispatchedAt == null) { l.meteredMinutes = 0; }
    l.chargeCents = Number((BigInt(l.priceCentsPerHour) * BigInt(l.meteredMinutes) + 59n) / 60n);
    l.state = endState; l.endedAt = now;
    this.#log(endState, l);
  }
  #promote(tier) {
    while (this.#leasedCount(tier) < this.#capacity[tier]) {
      const head = this.#waitlist(tier)[0];
      if (!head) return;
      const now = this.#now();
      head.state = "reserved"; head.promotedAt = now;
      head.expiresAt = now + SLOT_LIMITS.claimWindowMs;
      this.#log("promoted", head);
    }
  }
  #pruneTerminal() {
    if (this.#leases.size < SLOT_LIMITS.maxLeases) return;
    for (const [id, l] of this.#leases) {
      if (this.#leases.size < SLOT_LIMITS.maxLeases) break;
      if (TERMINAL.has(l.state)) this.#leases.delete(id);
    }
    if (this.#leases.size >= SLOT_LIMITS.maxLeases) fail("pool_full");
  }

  reserve(account, { tier, idempotencyKey, leaseMs, priceCentsPerHour, waitlist = false } = {}) {
    validAccount(account); validTier(tier);
    if (typeof idempotencyKey !== "string" || !KEY_RE.test(idempotencyKey)) fail("invalid_idempotency_key");
    if (!isInt(leaseMs) || leaseMs < SLOT_LIMITS.minLeaseMs || leaseMs > SLOT_LIMITS.maxLeaseMs) fail("invalid_lease");
    if (!isInt(priceCentsPerHour) || priceCentsPerHour < 0 || priceCentsPerHour > SLOT_LIMITS.maxPriceCentsPerHour) fail("invalid_price");
    if (typeof waitlist !== "boolean") fail("invalid_request");

    const idemKey = `${account}\n${idempotencyKey}`;
    const fingerprint = sha256(JSON.stringify([tier, leaseMs, priceCentsPerHour, waitlist]));
    const prior = this.#idem.get(idemKey);
    if (prior) {
      if (prior.fingerprint !== fingerprint) fail("idempotency_conflict");
      const l = this.#leases.get(prior.slotId);
      if (l) return this.#public(l, { duplicate: true });
      fail("not_found"); // pruned terminal lease; key stays burned, no silent re-reserve
    }
    const accounts = new Set([...this.#leases.values()].filter((l) => LIVE.has(l.state)).map((l) => l.account));
    if (!accounts.has(account) && accounts.size >= SLOT_LIMITS.maxAccounts) fail("pool_full");
    if (this.#accountCount(account, tier) >= SLOT_TIERS[tier].perAccount) fail("quota_exceeded");

    const hasCapacity = this.#leasedCount(tier) < this.#capacity[tier] && this.#waitlist(tier).length === 0;
    if (!hasCapacity && !waitlist) fail("slot_unavailable");
    if (!hasCapacity && this.#waitlist(tier).length >= SLOT_LIMITS.maxWaitlistPerTier) fail("waitlist_full");
    this.#pruneTerminal();
    if (this.#idem.size >= SLOT_LIMITS.maxIdempotencyKeys) {
      // Evict oldest keys whose lease is terminal/gone; refuse if all live.
      for (const [k, v] of this.#idem) {
        if (this.#idem.size < SLOT_LIMITS.maxIdempotencyKeys) break;
        const l = this.#leases.get(v.slotId);
        if (!l || TERMINAL.has(l.state)) this.#idem.delete(k);
      }
      if (this.#idem.size >= SLOT_LIMITS.maxIdempotencyKeys) fail("pool_full");
    }
    const now = this.#now();
    const lease = {
      slotId: `slot-${randomUUID()}`, account, tier,
      state: hasCapacity ? "reserved" : "waitlisted",
      createdAt: now, createdSeq: ++this.#seq,
      expiresAt: hasCapacity ? now + leaseMs : null,
      leaseMs, priceCentsPerHour, dispatchedAt: null, endedAt: null, promotedAt: null,
      meteredMinutes: 0, chargeCents: 0, clockAnomaly: false,
    };
    this.#leases.set(lease.slotId, lease);
    this.#idem.set(idemKey, { fingerprint, slotId: lease.slotId });
    this.#log(lease.state === "reserved" ? "reserved" : "waitlisted", lease);
    return this.#public(lease);
  }

  dispatch(account, slotId) {
    validAccount(account);
    const l = this.#own(account, slotId);
    if (l.state !== "reserved") fail("invalid_state");
    const now = this.#now();
    if (now > l.expiresAt) fail("lease_expired"); // sweep() settles + promotes
    l.state = "active"; l.dispatchedAt = now;
    l.expiresAt = l.dispatchedAt + l.leaseMs;
    this.#log("dispatched", l);
    return this.#public(l);
  }

  heartbeat(account, slotId, extendMs) {
    validAccount(account);
    if (!isInt(extendMs) || extendMs < SLOT_LIMITS.minLeaseMs || extendMs > SLOT_LIMITS.maxLeaseMs) fail("invalid_lease");
    const l = this.#own(account, slotId);
    // Active only: a reserved claim must dispatch within its window, it
    // cannot be heartbeat-extended into a long-term hold.
    if (l.state !== "active") fail("invalid_state");
    const now = this.#now();
    if (now > l.expiresAt) fail("lease_expired");
    // Extend-only (never shrink), hard-capped at dispatchedAt + maxLeaseMs.
    l.expiresAt = Math.max(l.expiresAt,
      Math.min(now + extendMs, l.dispatchedAt + SLOT_LIMITS.maxLeaseMs));
    this.#log("heartbeat", l);
    return this.#public(l);
  }

  release(account, slotId) {
    validAccount(account);
    const l = this.#own(account, slotId);
    if (TERMINAL.has(l.state)) return this.#public(l, { duplicate: true }); // no double-free
    const wasLeased = l.state === "reserved" || l.state === "active";
    this.#settle(l, l.state === "waitlisted" ? "cancelled" : "released");
    if (wasLeased) this.#promote(l.tier);
    return this.#public(l);
  }

  sweep() {
    const now = this.#now();
    let expired = 0;
    for (const l of [...this.#leases.values()]) {
      if ((l.state === "reserved" || l.state === "active") && now > l.expiresAt) {
        this.#settle(l, "expired"); expired++;
        this.#promote(l.tier);
      }
    }
    for (const tier of Object.keys(SLOT_TIERS)) this.#promote(tier);
    return { expired };
  }

  get(account, slotId) {
    validAccount(account);
    const l = typeof slotId === "string" ? this.#leases.get(slotId) : undefined;
    return l && l.account === account ? this.#public(l) : null;
  }
  list(account, { limit = 100, offset = 0 } = {}) {
    validAccount(account);
    if (!isInt(limit) || limit < 1 || limit > 1000 || !isInt(offset) || offset < 0)
      fail("invalid_request");
    return [...this.#leases.values()].filter((l) => l.account === account)
      .sort((a, b) => a.createdSeq - b.createdSeq)
      .slice(offset, offset + limit).map((l) => this.#public(l));
  }
  stats() {
    const out = {};
    for (const tier of Object.keys(SLOT_TIERS)) {
      out[tier] = {
        capacity: this.#capacity[tier], leased: this.#leasedCount(tier),
        waitlisted: this.#waitlist(tier).length, perAccount: SLOT_TIERS[tier].perAccount,
      };
    }
    return out;
  }
  audit() {
    return { entries: this.#audit.map((e) => ({ ...e })), dropped: this.#auditDropped, anchor: this.#auditAnchor };
  }

  snapshot() {
    const body = {
      version: 1, capacity: { ...this.#capacity }, seq: this.#seq,
      leases: [...this.#leases.values()].map((l) => ({ ...l })),
      idem: [...this.#idem.entries()].map(([k, v]) => [k, { ...v }]),
      audit: this.#audit.map((e) => ({ ...e })),
      auditDropped: this.#auditDropped, auditAnchor: this.#auditAnchor,
    };
    return { ...body, integrity: sha256(JSON.stringify(body)) };
  }

  restore(snap) {
    if (!snap || typeof snap !== "object" || Array.isArray(snap) || snap.version !== 1 ||
        !exactKeys(snap, ["version", "capacity", "seq", "leases", "idem", "audit",
          "auditDropped", "auditAnchor", "integrity"]))
      fail("snapshot_invalid");
    const { integrity, ...body } = snap;
    // Shape/bounds first: a bloated snapshot is invalid even before hashing.
    if (!exactKeys(body.capacity, Object.keys(SLOT_TIERS)) ||
        !Object.values(body.capacity).every((c) => isInt(c) && c >= 0 && c <= SLOT_LIMITS.maxCapacityPerTier) ||
        !Array.isArray(body.leases) || body.leases.length > SLOT_LIMITS.maxLeases ||
        !Array.isArray(body.idem) || body.idem.length > SLOT_LIMITS.maxIdempotencyKeys ||
        !Array.isArray(body.audit) || body.audit.length > SLOT_LIMITS.maxAuditEntries ||
        !isInt(body.seq) || body.seq < 0 || !isInt(body.auditDropped) || body.auditDropped < 0 ||
        typeof body.auditAnchor !== "string" || !HEX64_RE.test(body.auditAnchor))
      fail("snapshot_invalid");
    if (typeof integrity !== "string" || sha256(JSON.stringify(body)) !== integrity)
      fail("snapshot_integrity");
    // The integrity hash is unkeyed, so revalidate every relation a genuine
    // snapshot satisfies before mutating live state (atomic restore): exact
    // field sets (no smuggled storage), state/timestamp/metering equations,
    // quotas/capacity/accounts, idempotency shape, audit hash chain, and seq
    // monotonicity (a regressed seq would duplicate createdSeq/audit seqs
    // and corrupt waitlist FIFO order).
    const now = this.#now();
    const LEASE_KEYS = ["slotId", "account", "tier", "state", "createdAt", "createdSeq",
      "expiresAt", "leaseMs", "priceCentsPerHour", "dispatchedAt", "endedAt",
      "meteredMinutes", "chargeCents", "clockAnomaly", "promotedAt"];
    const seen = new Set(); const seenSeq = new Set();
    const perTierLeased = { standard: 0, heavy: 0 };
    const perAccountTier = new Map(); const waitPerTier = { standard: 0, heavy: 0 };
    const liveAccounts = new Set(); const byId = new Map();
    let maxSeq = 0;
    for (const l of body.leases) {
      if (!exactKeys(l, LEASE_KEYS) ||
          typeof l.slotId !== "string" || !SLOT_ID_RE.test(l.slotId) || seen.has(l.slotId) ||
          typeof l.account !== "string" || !ACCT_RE.test(l.account) ||
          typeof l.tier !== "string" || !Object.hasOwn(SLOT_TIERS, l.tier) ||
          ![...LIVE, ...TERMINAL].includes(l.state) ||
          !isInt(l.createdAt) || !isInt(l.createdSeq) || l.createdSeq < 1 || seenSeq.has(l.createdSeq) ||
          !(l.expiresAt === null || isInt(l.expiresAt)) ||
          !isInt(l.leaseMs) || l.leaseMs < SLOT_LIMITS.minLeaseMs || l.leaseMs > SLOT_LIMITS.maxLeaseMs ||
          !isInt(l.priceCentsPerHour) || l.priceCentsPerHour < 0 ||
          l.priceCentsPerHour > SLOT_LIMITS.maxPriceCentsPerHour ||
          !isInt(l.meteredMinutes) || l.meteredMinutes < 0 ||
          !isInt(l.chargeCents) || l.chargeCents < 0 ||
          typeof l.clockAnomaly !== "boolean" ||
          !(l.dispatchedAt === null || isInt(l.dispatchedAt)) ||
          !(l.endedAt === null || isInt(l.endedAt)) ||
          !(l.promotedAt === null || isInt(l.promotedAt))) fail("snapshot_invalid");
      seen.add(l.slotId); seenSeq.add(l.createdSeq); byId.set(l.slotId, l);
      maxSeq = Math.max(maxSeq, l.createdSeq);
      // Phase equations. Reserved: exact claim window, never dispatched.
      // Waitlisted/cancelled: no expiry, never promoted/dispatched.
      // Active/dispatched-terminal: dispatched within its claim window,
      // expiry in [dispatched+leaseMs, dispatched+maxLeaseMs].
      const claimOk = l.promotedAt !== null
        ? l.dispatchedAt === null || l.dispatchedAt - l.promotedAt <= SLOT_LIMITS.claimWindowMs
        : l.dispatchedAt === null || l.dispatchedAt - l.createdAt <= l.leaseMs;
      if (l.state === "waitlisted" || l.state === "cancelled") {
        if (l.expiresAt !== null || l.dispatchedAt !== null || l.promotedAt !== null)
          fail("snapshot_invalid");
      } else if (l.state === "reserved" || (TERMINAL.has(l.state) && l.dispatchedAt === null)) {
        const want = l.promotedAt !== null
          ? l.promotedAt + SLOT_LIMITS.claimWindowMs : l.createdAt + l.leaseMs;
        if (l.expiresAt !== want) fail("snapshot_invalid");
      } else { // active, or terminal after dispatch
        if (l.dispatchedAt === null || !claimOk || l.expiresAt === null ||
            l.expiresAt - l.dispatchedAt < l.leaseMs ||
            l.expiresAt - l.dispatchedAt > SLOT_LIMITS.maxLeaseMs)
          fail("snapshot_invalid");
      }
      if (LIVE.has(l.state)) {
        if (l.endedAt !== null || l.meteredMinutes !== 0 || l.chargeCents !== 0 || l.clockAnomaly)
          fail("snapshot_invalid");
        // No live lease may hold a slot beyond one max lease from restore
        // time (null/far-future expiry = permanent hold). A snapshot whose
        // clock stepped backwards past this fails closed, operator-visible.
        if (l.state !== "waitlisted" && l.expiresAt > now + SLOT_LIMITS.maxLeaseMs)
          fail("snapshot_invalid");
        liveAccounts.add(l.account);
        const k = `${l.account}\n${l.tier}`;
        const n = (perAccountTier.get(k) ?? 0) + 1;
        if (n > SLOT_TIERS[l.tier].perAccount) fail("snapshot_invalid");
        perAccountTier.set(k, n);
      } else {
        if (l.endedAt === null) fail("snapshot_invalid");
        // Recompute metering/charge exactly as #settle does: forged
        // meteredMinutes/chargeCents (or a missing clock-anomaly flag on a
        // backwards interval) cannot survive restore.
        const start = l.dispatchedAt ?? l.createdAt;
        const end = l.dispatchedAt !== null && l.expiresAt !== null
          ? Math.min(l.endedAt, l.expiresAt) : l.endedAt;
        const anomaly = end - start < 0;
        const metered = l.dispatchedAt === null || anomaly ? 0 : Math.ceil((end - start) / 60000);
        const charge = Number((BigInt(l.priceCentsPerHour) * BigInt(metered) + 59n) / 60n);
        if (l.clockAnomaly !== anomaly || l.meteredMinutes !== metered || l.chargeCents !== charge)
          fail("snapshot_invalid");
      }
      if (l.state === "reserved" || l.state === "active") perTierLeased[l.tier]++;
      if (l.state === "waitlisted" && ++waitPerTier[l.tier] > SLOT_LIMITS.maxWaitlistPerTier)
        fail("snapshot_invalid");
    }
    if (liveAccounts.size > SLOT_LIMITS.maxAccounts) fail("snapshot_invalid");
    for (const tier of Object.keys(SLOT_TIERS))
      if (perTierLeased[tier] > this.#capacity[tier]) fail("snapshot_invalid"); // never oversell on restore
    const idemKeys = new Set(); const idemSlots = new Set();
    for (const e of body.idem) {
      if (!Array.isArray(e) || e.length !== 2 || typeof e[0] !== "string" ||
          !exactKeys(e[1], ["fingerprint", "slotId"]) ||
          typeof e[1].fingerprint !== "string" || !HEX64_RE.test(e[1].fingerprint) ||
          typeof e[1].slotId !== "string" || !SLOT_ID_RE.test(e[1].slotId) ||
          idemKeys.has(e[0]) || idemSlots.has(e[1].slotId)) fail("snapshot_invalid");
      const parts = e[0].split("\n");
      if (parts.length !== 2 || !ACCT_RE.test(parts[0]) || !KEY_RE.test(parts[1]))
        fail("snapshot_invalid");
      const lease = byId.get(e[1].slotId); // may reference a pruned terminal lease
      if (lease && lease.account !== parts[0]) fail("snapshot_invalid");
      idemKeys.add(e[0]); idemSlots.add(e[1].slotId);
    }
    const AUDIT_STATE = { reserved: "reserved", waitlisted: "waitlisted", promoted: "reserved",
      dispatched: "active", heartbeat: "active", released: "released",
      expired: "expired", cancelled: "cancelled" };
    if (body.audit.length === 0) {
      if (body.auditDropped !== 0 || body.auditAnchor !== "0".repeat(64)) fail("snapshot_invalid");
    } else if ((body.auditDropped === 0) !== (body.auditAnchor === "0".repeat(64)) ||
        body.auditDropped > body.audit[0].seq - 1) fail("snapshot_invalid");
    let prevHash = body.auditAnchor; let prevSeq = 0;
    for (const e of body.audit) {
      if (!exactKeys(e, ["seq", "at", "event", "slotId", "tier", "state", "accountHash", "prev", "hash"]) ||
          !isInt(e.seq) || e.seq < 1 || e.seq <= prevSeq || !isInt(e.at) ||
          !Object.hasOwn(AUDIT_STATE, e.event) || AUDIT_STATE[e.event] !== e.state ||
          typeof e.slotId !== "string" || !SLOT_ID_RE.test(e.slotId) ||
          typeof e.tier !== "string" || !Object.hasOwn(SLOT_TIERS, e.tier) ||
          typeof e.accountHash !== "string" || !/^[0-9a-f]{16}$/.test(e.accountHash) ||
          e.prev !== prevHash || typeof e.hash !== "string" || !HEX64_RE.test(e.hash) ||
          e.hash !== sha256(JSON.stringify([e.seq, e.at, e.event, e.slotId, e.tier, e.state, e.accountHash, e.prev])))
        fail("snapshot_invalid");
      prevHash = e.hash; prevSeq = e.seq; maxSeq = Math.max(maxSeq, e.seq);
    }
    if (body.seq < maxSeq) fail("snapshot_invalid"); // seq regression: duplicate seqs/FIFO corruption
    this.#leases = new Map(body.leases.map((l) => [l.slotId, { ...l }]));
    this.#idem = new Map(body.idem.map(([k, v]) => [k, { ...v }]));
    this.#audit = body.audit.map((e) => ({ ...e }));
    this.#auditDropped = body.auditDropped; this.#auditAnchor = body.auditAnchor;
    this.#seq = body.seq;
    // Free capacity (e.g. restored into a larger pool) promotes the waitlist
    // head immediately instead of leaving it stuck behind new reservations.
    for (const tier of Object.keys(SLOT_TIERS)) this.#promote(tier);
    return { restored: this.#leases.size };
  }
}
