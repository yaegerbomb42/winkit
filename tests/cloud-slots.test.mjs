/* Step 77 cloud bounded compute slots core.
   Failing-first: server/winkit/daemon/computer/cloud-slots.mjs did not
   exist before this lane (computer/quota.mjs is disk-only; no slot pool,
   per-account slot quota, lease, waitlist, or margin-floor pricing).
   Run: node --test tests/cloud-slots.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { CloudSlots, SlotError, SLOT_LIMITS, SLOT_TIERS, quoteSlot } from "../server/winkit/daemon/computer/cloud-slots.mjs";

const code = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof SlotError, String(e)); return e.code; } assert.fail("expected throw"); };
function pool(over = {}) {
  let t = 1700000000000;
  const p = new CloudSlots({ capacity: { standard: 4, heavy: 1 }, now: () => t, ...over });
  return { p, advance: (ms) => { t += ms; }, now: () => t };
}
const res = (p, acct = "alice", over = {}) =>
  p.reserve(acct, { tier: "standard", idempotencyKey: `k-${Math.random()}`, leaseMs: 60000, priceCentsPerHour: 50, ...over });

test("limits/tiers frozen; tier lookup is own-property (no prototype tiers)", () => {
  assert.ok(Object.isFrozen(SLOT_LIMITS) && Object.isFrozen(SLOT_TIERS) && Object.isFrozen(SLOT_TIERS.standard));
  const { p } = pool();
  for (const tier of ["constructor", "__proto__", "toString", "gpu", "", 3, null])
    assert.equal(code(() => res(p, "alice", { tier })), "invalid_tier", String(tier));
  assert.equal(code(() => res(p, "../evil")), "invalid_account");
  assert.equal(code(() => res(p, "alice", { leaseMs: 10 })), "invalid_lease");
  assert.equal(code(() => res(p, "alice", { leaseMs: Infinity })), "invalid_lease");
  assert.equal(code(() => res(p, "alice", { priceCentsPerHour: -1 })), "invalid_price");
  assert.equal(code(() => res(p, "alice", { priceCentsPerHour: 1.5 })), "invalid_price");
});

test("margin-positive pricing: quote refuses below-floor margin, integer cents, ceil", () => {
  const q = quoteSlot({ tier: "standard", minutes: 90, costCentsPerHour: 40, marginBps: 2500 });
  assert.equal(q.priceCentsPerHour, 50); assert.equal(q.totalCents, 75);
  assert.equal(quoteSlot({ tier: "heavy", minutes: 1, costCentsPerHour: 41, marginBps: 2000 }).totalCents, 1); // ceil, never 0 for paid time
  assert.equal(code(() => quoteSlot({ tier: "standard", minutes: 60, costCentsPerHour: 40, marginBps: 1999 })), "margin_below_floor");
  assert.equal(code(() => quoteSlot({ tier: "standard", minutes: 0, costCentsPerHour: 40, marginBps: 5000 })), "invalid_quote");
  assert.equal(code(() => quoteSlot({ tier: "standard", minutes: 60, costCentsPerHour: 0, marginBps: 5000 })), "invalid_quote");
  assert.equal(code(() => quoteSlot({ tier: "standard", minutes: 1e12, costCentsPerHour: 40, marginBps: 5000 })), "invalid_quote");
});

test("reserve-before-dispatch: per-account quota 3 standard / 1 heavy, capacity honest", () => {
  const { p } = pool();
  const a = [res(p), res(p), res(p)];
  assert.equal(new Set(a.map((x) => x.slotId)).size, 3);
  assert.equal(a[0].state, "reserved");
  assert.equal(code(() => res(p)), "quota_exceeded"); // 4th standard for alice
  res(p, "alice", { tier: "heavy" });
  assert.equal(code(() => res(p, "alice", { tier: "heavy" })), "quota_exceeded");
  res(p, "bob"); // 4th standard slot overall
  assert.equal(code(() => res(p, "carol")), "slot_unavailable"); // capacity full, honest refusal
  const s = p.stats();
  assert.equal(s.standard.leased, 4); assert.equal(s.standard.capacity, 4); assert.equal(s.heavy.leased, 1);
});

test("idempotency exactly-once: same key+payload duplicates, diff payload refused", () => {
  const { p } = pool();
  const one = res(p, "alice", { idempotencyKey: "same" });
  const two = res(p, "alice", { idempotencyKey: "same" });
  assert.equal(two.slotId, one.slotId); assert.equal(two.duplicate, true);
  assert.equal(p.stats().standard.leased, 1);
  assert.equal(code(() => res(p, "alice", { idempotencyKey: "same", tier: "heavy" })), "idempotency_conflict");
  // another account may reuse the same key string independently
  assert.notEqual(res(p, "bob", { idempotencyKey: "same" }).slotId, one.slotId);
});

test("dispatch/heartbeat/release lifecycle; release idempotent, no double-free", () => {
  const { p, advance } = pool();
  const r = res(p);
  assert.equal(p.dispatch("alice", r.slotId).state, "active");
  assert.equal(code(() => p.dispatch("alice", r.slotId)), "invalid_state");
  advance(30000);
  const hb = p.heartbeat("alice", r.slotId, 60000);
  assert.ok(hb.expiresAt > r.expiresAt);
  advance(90000); // 2 min total active-ish
  const rel = p.release("alice", r.slotId);
  assert.equal(rel.state, "released"); assert.equal(rel.meteredMinutes, 2); assert.equal(rel.chargeCents, 2); // ceil(50*2/60)
  const again = p.release("alice", r.slotId);
  assert.equal(again.duplicate, true); assert.equal(again.chargeCents, rel.chargeCents);
  assert.equal(p.stats().standard.leased, 0);
});

test("account isolation: stranger sees not_found for get/dispatch/heartbeat/release", () => {
  const { p } = pool();
  const r = res(p);
  assert.equal(p.get("bob", r.slotId), null);
  assert.equal(code(() => p.dispatch("bob", r.slotId)), "not_found");
  assert.equal(code(() => p.heartbeat("bob", r.slotId, 60000)), "not_found");
  assert.equal(code(() => p.release("bob", r.slotId)), "not_found");
  assert.equal(code(() => p.release("alice", "slot-nope")), "not_found"); // identical
  assert.equal(p.list("bob").length, 0);
});

test("expiry sweep frees + meters; expired reserved cannot dispatch", () => {
  const { p, advance } = pool();
  const r = res(p, "alice", { leaseMs: 60000 });
  advance(61000);
  assert.equal(code(() => p.dispatch("alice", r.slotId)), "lease_expired");
  const swept = p.sweep();
  assert.equal(swept.expired, 1);
  assert.equal(p.get("alice", r.slotId).state, "expired");
  assert.equal(p.stats().standard.leased, 0);
  assert.equal(p.sweep().expired, 0); // sweep idempotent
});

test("waitlist FIFO per tier: promotion on release, claim window expiry passes to next", () => {
  const { p, advance } = pool({ capacity: { standard: 1, heavy: 0 } });
  const r = res(p, "alice");
  const w1 = res(p, "bob", { waitlist: true });
  const w2 = res(p, "carol", { waitlist: true });
  assert.equal(w1.state, "waitlisted"); assert.equal(w1.position, 1); assert.equal(w2.position, 2);
  assert.equal(code(() => res(p, "dave", { waitlist: false })), "slot_unavailable");
  p.release("alice", r.slotId);
  const promoted = p.get("bob", w1.slotId);
  assert.equal(promoted.state, "reserved"); // FIFO head promoted, carol still waiting
  assert.equal(p.get("carol", w2.slotId).state, "waitlisted");
  advance(SLOT_LIMITS.claimWindowMs + 1); // bob never dispatches
  p.sweep();
  assert.equal(p.get("bob", w1.slotId).state, "expired");
  assert.equal(p.get("carol", w2.slotId).state, "reserved");
});

test("waitlist bounded + quota still applies to waitlisted accounts", () => {
  const { p } = pool({ capacity: { standard: 0, heavy: 0 } });
  for (let i = 0; i < 3; i++) res(p, "alice", { waitlist: true });
  assert.equal(code(() => res(p, "alice", { waitlist: true })), "quota_exceeded");
});

test("clock anomaly honest: backwards clock meters 0 and flags, never negative charge", () => {
  let t = 1700000000000;
  const p = new CloudSlots({ capacity: { standard: 1, heavy: 0 }, now: () => t });
  const r = res(p);
  p.dispatch("alice", r.slotId);
  t -= 3600000;
  const rel = p.release("alice", r.slotId);
  assert.equal(rel.meteredMinutes, 0); assert.equal(rel.chargeCents, 0); assert.equal(rel.clockAnomaly, true);
});

test("snapshot/restore: integrity, deep copy (no aliasing), restore validation", () => {
  const { p } = pool();
  const r = res(p);
  const snap = p.snapshot();
  snap.leases[0].state = "released"; // mutating snapshot must not touch live pool
  assert.equal(p.get("alice", r.slotId).state, "reserved");
  const clean = p.snapshot();
  const q = new CloudSlots({ capacity: { standard: 4, heavy: 1 }, now: () => 1700000000000 });
  q.restore(clean);
  assert.equal(q.get("alice", r.slotId).state, "reserved");
  clean.leases[0].account = "mallory"; // restore took a copy
  assert.equal(q.get("alice", r.slotId).state, "reserved");
  const tampered = p.snapshot(); tampered.leases[0].tier = "heavy";
  assert.equal(code(() => q.restore(tampered)), "snapshot_integrity");
  const bloated = p.snapshot();
  bloated.leases = Array.from({ length: SLOT_LIMITS.maxLeases + 1 }, (_, i) => ({ ...bloated.leases[0], slotId: `slot-${i}` }));
  assert.equal(code(() => q.restore(bloated)), "snapshot_invalid");
});

test("audit hash-chained, metadata only (no raw account), bounded with drop count", () => {
  const { p } = pool();
  const r = res(p); p.dispatch("alice", r.slotId); p.release("alice", r.slotId);
  const a = p.audit();
  assert.ok(a.entries.length >= 3);
  assert.ok(!JSON.stringify(a).includes("alice"));
  for (let i = 1; i < a.entries.length; i++) assert.equal(a.entries[i].prev, a.entries[i - 1].hash);
  a.entries[0].event = "forged"; // returned copy, live chain intact
  assert.notEqual(p.audit().entries[0].event, "forged");
});

test("constructor capacity validated; zero-capacity tier refuses honestly", () => {
  assert.equal(code(() => new CloudSlots({ capacity: { standard: -1 } })), "invalid_capacity");
  assert.equal(code(() => new CloudSlots({ capacity: { standard: 1e9 } })), "invalid_capacity");
  assert.equal(code(() => new CloudSlots({ capacity: { standard: 1.5 } })), "invalid_capacity");
  const { p } = pool({ capacity: { standard: 0, heavy: 0 } });
  assert.equal(code(() => res(p)), "slot_unavailable");
});

// --- audit520b regressions (failing-first) ---
import { createHash, randomUUID } from "node:crypto";
const sha = (s) => createHash("sha256").update(s).digest("hex");
// Recompute the (unkeyed) integrity hash after mutating a snapshot, simulating
// a forged/corrupt operator snapshot that passes the integrity check.
function rehash(snap) {
  const body = { version: snap.version, capacity: snap.capacity, seq: snap.seq, leases: snap.leases,
    idem: snap.idem, audit: snap.audit, auditDropped: snap.auditDropped, auditAnchor: snap.auditAnchor };
  for (const k of Object.keys(snap)) if (!(k in body) && k !== "integrity") body[k] = snap[k];
  return { ...body, integrity: sha(JSON.stringify(body)) };
}
const T0 = 1700000000000;
function terminalLease(i, over = {}) {
  return { slotId: `slot-${randomUUID()}`, account: "alice", tier: "standard", state: "released",
    createdAt: T0, createdSeq: i + 1, expiresAt: T0 + 60000, leaseMs: 60000, priceCentsPerHour: 50,
    dispatchedAt: null, endedAt: T0 + 1000, meteredMinutes: 0, chargeCents: 0, clockAnomaly: false,
    promotedAt: null, ...over };
}
function craftedSnap(leases, over = {}) {
  const body = { version: 1, capacity: { standard: 4, heavy: 1 },
    seq: Math.max(0, ...leases.map((l) => l.createdSeq)), leases, idem: [], audit: [],
    auditDropped: 0, auditAnchor: "0".repeat(64), ...over };
  return { ...body, integrity: sha(JSON.stringify(body)) };
}

test("restore rejects forged-but-integrity-valid snapshots (seq/state/charge/fields/idem/audit)", () => {
  const { p } = pool();
  const r = res(p); p.dispatch("alice", r.slotId);
  const good = p.snapshot();
  const mutations = {
    "seq regression below createdSeq/audit": (s) => { s.seq = 0; },
    "duplicate createdSeq": (s) => { s.leases.push({ ...s.leases[0], slotId: `slot-${randomUUID()}`, state: "released", endedAt: T0 + 1000 }); },
    "active expiresAt null (permanent hold)": (s) => { s.leases[0].expiresAt = null; },
    "active dispatchedAt null": (s) => { s.leases[0].dispatchedAt = null; },
    "expiresAt far future": (s) => { s.leases[0].expiresAt = T0 + 10 * SLOT_LIMITS.maxLeaseMs; },
    "extra smuggled lease field": (s) => { s.leases[0].secret = "x".repeat(100); },
    "missing promotedAt field": (s) => { delete s.leases[0].promotedAt; },
    "slotId not slot-uuid": (s) => { s.leases[0].slotId = "x".repeat(5000); },
    "numeric account coerced": (s) => { s.leases[0].account = 123; },
    "extra top-level field": (s) => { s.smuggled = { big: "y".repeat(1000) }; },
    "idem duplicate keys": (s) => { s.idem.push([...s.idem[0]]); },
    "idem fingerprint not sha256 hex": (s) => { s.idem[0][1].fingerprint = "z".repeat(5000); },
    "idem key unbounded": (s) => { s.idem[0][0] = `alice\n${"k".repeat(5000)}`; },
    "idem extra field": (s) => { s.idem[0][1].secret = "s"; },
    "idem account mismatch with lease": (s) => { s.idem[0][0] = s.idem[0][0].replace("alice", "mallory"); },
    "audit event forged (hash chain broken)": (s) => { s.audit[0].event = "released"; s.audit[0].state = "released"; },
    "audit extra field": (s) => { s.audit[0].account = "alice"; },
    "audit seq not increasing": (s) => { s.audit[1].seq = s.audit[0].seq; },
  };
  for (const [name, mut] of Object.entries(mutations)) {
    const snap = structuredClone(good); mut(snap);
    const q = new CloudSlots({ capacity: { standard: 4, heavy: 1 }, now: () => T0 });
    assert.equal(code(() => q.restore(rehash(snap))), "snapshot_invalid", name);
    assert.equal(q.stats().standard.leased, 0, `${name}: failed restore must be atomic`);
  }
  // waitlisted with expiresAt / terminal charge forgery / dispatched>ended without anomaly
  const w = pool({ capacity: { standard: 0, heavy: 0 } });
  res(w.p, "alice", { waitlist: true });
  const wsnap = w.p.snapshot(); wsnap.leases[0].expiresAt = T0 + 999999;
  assert.equal(code(() => new CloudSlots({ capacity: { standard: 1, heavy: 0 }, now: () => T0 }).restore(rehash(wsnap))), "snapshot_invalid", "waitlisted expiresAt set");
  const term = craftedSnap([terminalLease(0, { dispatchedAt: T0, endedAt: T0 + 3600000, expiresAt: T0 + 3600000, leaseMs: 3600000, meteredMinutes: 999999, chargeCents: 999999999 })]);
  assert.equal(code(() => pool().p.restore(term)), "snapshot_invalid", "metered/charge forgery");
  const backwards = craftedSnap([terminalLease(0, { dispatchedAt: T0 + 3600000, endedAt: T0, expiresAt: T0 + 3660000 })]);
  assert.equal(code(() => pool().p.restore(backwards)), "snapshot_invalid", "dispatched>ended, no anomaly flag/metering mismatch");
  // live accounts above maxAccounts
  const many = [];
  for (let i = 0; i < SLOT_LIMITS.maxAccounts; i++)
    many.push(terminalLease(i, { account: `acct${i}`, state: "reserved", endedAt: null }));
  many.push(terminalLease(SLOT_LIMITS.maxAccounts, { account: "one-too-many", tier: "heavy", state: "reserved", endedAt: null }));
  const big = craftedSnap(many, { capacity: { standard: 10000, heavy: 10000 } });
  const bigPool = new CloudSlots({ capacity: { standard: 10000, heavy: 10000 }, now: () => T0 });
  assert.equal(code(() => bigPool.restore(big)), "snapshot_invalid", "accounts > maxAccounts");
});

test("heartbeat: active-only (reserved claim cannot be extended), never shrinks, capped at dispatched+24h", () => {
  const { p, advance } = pool();
  const r = res(p, "alice", { leaseMs: SLOT_LIMITS.maxLeaseMs });
  assert.equal(code(() => p.heartbeat("alice", r.slotId, SLOT_LIMITS.maxLeaseMs)), "invalid_state");
  p.dispatch("alice", r.slotId);
  advance(1000);
  const hb = p.heartbeat("alice", r.slotId, SLOT_LIMITS.minLeaseMs); // tiny extend must not shrink
  assert.ok(hb.expiresAt >= r.expiresAt, `heartbeat shrank expiry ${hb.expiresAt} < ${r.expiresAt}`);
  advance(3600000);
  const capped = p.heartbeat("alice", r.slotId, SLOT_LIMITS.maxLeaseMs);
  assert.equal(capped.expiresAt, T0 + SLOT_LIMITS.maxLeaseMs); // dispatchedAt + 24h hard cap
});

test("price 0 is an intentional free slot (caller-authorized); quoteSlot never prices 0", () => {
  const { p, advance } = pool();
  const r = res(p, "alice", { priceCentsPerHour: 0, leaseMs: 7200000 });
  p.dispatch("alice", r.slotId); advance(3600000);
  const rel = p.release("alice", r.slotId);
  assert.equal(rel.meteredMinutes, 60); assert.equal(rel.chargeCents, 0);
});

test("list() is bounded/paginated, not unbounded per account", () => {
  const leases = Array.from({ length: 150 }, (_, i) => terminalLease(i));
  const { p } = pool(); p.restore(craftedSnap(leases));
  assert.equal(p.list("alice").length, 100); // default page
  assert.equal(p.list("alice", { limit: 1000 }).length, 150);
  assert.equal(p.list("alice", { limit: 10, offset: 145 }).length, 5);
  assert.equal(code(() => p.list("alice", { limit: 0 })), "invalid_request");
  assert.equal(code(() => p.list("alice", { limit: 1001 })), "invalid_request");
  assert.equal(code(() => p.list("alice", { offset: -1 })), "invalid_request");
});

test("restore into larger capacity / sweep promotes waitlist when capacity is free", () => {
  const src = pool({ capacity: { standard: 0, heavy: 0 } });
  const w = res(src.p, "alice", { waitlist: true });
  const q = new CloudSlots({ capacity: { standard: 2, heavy: 0 }, now: () => T0 });
  q.restore(src.p.snapshot());
  assert.equal(q.get("alice", w.slotId).state, "reserved"); // promoted on restore, not stuck
  assert.equal(q.sweep().expired, 0);
});

test("pruneTerminal + idem interplay: pruned terminal frees space, its key stays burned", () => {
  const leases = Array.from({ length: SLOT_LIMITS.maxLeases }, (_, i) => terminalLease(i));
  const snap = craftedSnap(leases, { idem: [[`alice\nburned-key`, { fingerprint: sha(JSON.stringify(["standard", 60000, 50, false])), slotId: leases[0].slotId }]] });
  const { p } = pool(); p.restore(snap);
  const fresh = res(p, "bob"); // triggers prune of oldest terminal (leases[0])
  assert.equal(fresh.state, "reserved");
  assert.equal(p.get("alice", leases[0].slotId), null); // pruned
  assert.equal(code(() => res(p, "alice", { idempotencyKey: "burned-key" })), "not_found"); // no silent re-reserve
});

test("genuine snapshots still roundtrip: promoted, cancelled, anomaly, heartbeat-extended, audit-dropped", () => {
  const { p, advance } = pool({ capacity: { standard: 1, heavy: 0 } });
  const r = res(p, "alice", { leaseMs: 3600000 });
  const w = res(p, "bob", { waitlist: true, leaseMs: 3600000 });
  const c = res(p, "carol", { waitlist: true });
  p.release("carol", c.slotId); // cancelled waitlist
  p.dispatch("alice", r.slotId);
  advance(1000); p.heartbeat("alice", r.slotId, 7200000); // extended active expiry
  const q = new CloudSlots({ capacity: { standard: 1, heavy: 0 }, now: () => T0 + 1000 });
  q.restore(p.snapshot());
  assert.equal(q.get("alice", r.slotId).state, "active");
  p.release("alice", r.slotId); // promotes bob
  assert.equal(p.get("bob", w.slotId).state, "reserved");
  const q2 = new CloudSlots({ capacity: { standard: 1, heavy: 0 }, now: () => T0 + 1000 });
  q2.restore(p.snapshot()); // promoted reserved + cancelled + released-active
  assert.equal(q2.get("bob", w.slotId).state, "reserved");
  assert.equal(q2.get("carol", c.slotId).state, "cancelled");
  // clock-anomaly terminal
  let t = T0;
  const a = new CloudSlots({ capacity: { standard: 1, heavy: 0 }, now: () => t });
  const ar = res(a); a.dispatch("alice", ar.slotId); t -= 3600000; a.release("alice", ar.slotId);
  const a2 = new CloudSlots({ capacity: { standard: 1, heavy: 0 }, now: () => t });
  a2.restore(a.snapshot());
  assert.equal(a2.get("alice", ar.slotId).clockAnomaly, true);
  // audit with dropped entries: anchor = last dropped hash, chain continues
  const anchor = sha("dropped-anchor");
  const entries = []; let prev = anchor;
  for (let seq = 5; seq <= 7; seq++) {
    const e = { seq, at: T0, event: "reserved", slotId: `slot-${randomUUID()}`, tier: "standard",
      state: "reserved", accountHash: sha("alice").slice(0, 16), prev };
    e.hash = sha(JSON.stringify([e.seq, e.at, e.event, e.slotId, e.tier, e.state, e.accountHash, e.prev]));
    entries.push(e); prev = e.hash;
  }
  const snap = craftedSnap([], { seq: 7, audit: entries, auditDropped: 2, auditAnchor: anchor });
  pool().p.restore(snap);
  const forged = craftedSnap([], { seq: 7, audit: entries, auditDropped: 99, auditAnchor: anchor });
  assert.equal(code(() => pool().p.restore(forged)), "snapshot_invalid");
});
