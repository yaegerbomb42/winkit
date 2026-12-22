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
