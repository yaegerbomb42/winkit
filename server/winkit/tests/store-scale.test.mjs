// SubQ pass2 P2: scheduler receipts and the share store were unbounded
// single-file JSON stores parsed/rewritten synchronously on every op.
// Receipts must stay bounded (age + count tombstones) and shares must
// prune expired records under a global byte/count cap, migration-safe.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.mjs";
import { deliver, loadReceipts, pruneReceipts, RECEIPT_MAX_COUNT } from "../daemon/runs/queue-store.mjs";
import { PlatformShareStore } from "../daemon/platform/shares.mjs";

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const DAY = 24 * 60 * 60 * 1000;

test("100k keyed deliveries keep persisted receipts bounded", () => {
  const store = { queue: [], receipts: {} };
  let n = 0;
  const t0 = 1_700_000_000_000;
  for (let i = 0; i < 100_000; i++) {
    // Queue rows finish and age out of history as new work arrives,
    // mirroring pruneSchedulerQueue's 24h retention.
    if (store.queue.length > 100) store.queue.splice(0, store.queue.length - 100);
    deliver(store, "ws1", `key-${i}`, { prompt: `job ${i}` },
      () => { const row = { id: `q${n++}`, workspaceId: "ws1" }; store.queue.push(row); return row; },
      HttpError, { now: t0 + i * 1000 });
  }
  const count = Object.keys(store.receipts).length;
  assert.ok(count <= RECEIPT_MAX_COUNT, `receipts bounded: ${count} <= ${RECEIPT_MAX_COUNT}`);
  assert.ok(JSON.stringify(store.receipts).length < 4 * 1024 * 1024, "receipt index stays small enough to parse per op");
});

test("receipt tombstones expire by age; live queue rows are never pruned", () => {
  const store = { queue: [], receipts: {} };
  const t0 = 1_700_000_000_000;
  const row = deliver(store, "ws1", "k-old", { prompt: "a" },
    () => { const r = { id: "q-old", workspaceId: "ws1" }; store.queue.push(r); return r; }, HttpError, { now: t0 });
  // Duplicate inside the tombstone window returns the same row, no new work.
  let enqueued = false;
  const dup = deliver(store, "ws1", "k-old", { prompt: "a" }, () => { enqueued = true; }, HttpError, { now: t0 + DAY });
  assert.equal(dup.id, row.id); assert.equal(enqueued, false);
  // While the queue row still exists the receipt survives any age.
  assert.equal(pruneReceipts(store, t0 + 365 * DAY), 0);
  assert.equal(Object.keys(store.receipts).length, 1);
  // Once history expires and the tombstone ages out, the key is reusable
  // as new work (documented expiry, never silent double-delivery inside it).
  store.queue = [];
  assert.equal(pruneReceipts(store, t0 + 8 * DAY), 1);
  const fresh = deliver(store, "ws1", "k-old", { prompt: "a" },
    () => { const r = { id: "q-new", workspaceId: "ws1" }; store.queue.push(r); return r; }, HttpError, { now: t0 + 8 * DAY });
  assert.equal(fresh.id, "q-new");
});

test("legacy receipts without timestamps load and get a grace tombstone", () => {
  const key = "a".repeat(64), fp = "b".repeat(64);
  const receipts = loadReceipts({ [key]: { id: "q1", fingerprint: fp } });
  assert.equal(receipts[key].id, "q1");
  const store = { queue: [], receipts };
  const t0 = 1_700_000_000_000;
  pruneReceipts(store, t0); // stamps legacy receipt, does not drop it blind
  assert.equal(Object.keys(store.receipts).length, 1);
  assert.equal(pruneReceipts(store, t0 + 8 * DAY), 1);
  assert.throws(() => loadReceipts({ [key]: { id: "q1", fingerprint: fp, at: "soon" } }), /invalid delivery receipt/);
});

test("shares: expired pruned, global count+byte caps evict oldest across users", () => {
  const dir = tmp("winkit-share-scale-");
  let clock = 1_700_000_000_000;
  const shares = new PlatformShareStore({ dir, now: () => clock, maxShares: 5, maxStoreBytes: 64 * 1024 });
  const grants = [];
  for (let i = 0; i < 8; i++) { clock += 1000; grants.push(shares.create(`user${i % 3}`, { events: [{ type: "x", pad: "y".repeat(2000) }] })); }
  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, "shares.json"), "utf8")).shares;
  assert.ok(onDisk.length <= 5, `global count cap: ${onDisk.length}`);
  assert.ok(fs.statSync(path.join(dir, "shares.json")).size <= 64 * 1024, "global byte cap");
  assert.equal(shares.resolve(grants[0].token), null, "oldest evicted globally");
  assert.ok(shares.resolve(grants[7].token), "newest live");
  // Expiry prune is explicit and persisted, not just filtered on read.
  clock += 31 * DAY;
  assert.ok(shares.prune() >= 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "shares.json"), "utf8")).shares.length, 0);
});

test("shares: pre-existing oversized store migrates down instead of cliff-failing", () => {
  const dir = tmp("winkit-share-oversized-");
  fs.mkdirSync(dir, { recursive: true });
  const clock = 1_700_000_000_000;
  // Legacy store written before caps: many expired + live records, well
  // over the new byte budget but valid JSON.
  const legacy = Array.from({ length: 200 }, (_, i) => ({
    id: `legacy${i}`, userId: "u1", sessionId: null, tokenHash: "c".repeat(64),
    events: [{ type: "x", pad: "z".repeat(4000) }],
    createdAt: clock - 40 * DAY + i * 1000,
    expiresAt: i < 190 ? clock - DAY : clock + DAY, revokedAt: null,
  }));
  fs.writeFileSync(path.join(dir, "shares.json"), JSON.stringify({ v: 1, shares: legacy }));
  const shares = new PlatformShareStore({ dir, now: () => clock, maxStoreBytes: 64 * 1024 });
  const grant = shares.create("u2", { events: [{ type: "x" }] });
  assert.ok(shares.resolve(grant.token), "create works on legacy oversized store");
  assert.ok(fs.statSync(path.join(dir, "shares.json")).size <= 64 * 1024, "store migrated under byte cap");
});
