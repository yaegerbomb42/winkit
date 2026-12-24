import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { replace } from './storage.mjs';

// Single-daemon synchronous transaction boundary. Never turn parse/I/O errors
// into a fresh queue: that would throw away both work and delivery receipts.
export function readSnapshot(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('invalid scheduler JSON; refusing overwrite'); }
  if (!data || typeof data !== 'object' || Array.isArray(data) || (data.queue !== undefined && !Array.isArray(data.queue))) throw new Error('invalid scheduler snapshot');
  return data;
}

export function saveSnapshot(file, store) {
  replace(file, JSON.stringify(store));
}

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const digest = /^[a-f0-9]{64}$/;

// Receipts are idempotency tombstones inside the scheduler JSON, which is
// parsed and rewritten synchronously on every operation. Unbounded, they
// grow 1:1 with keyed deliveries forever and stall the daemon event loop
// (SubQ pass2). Bound them two ways: a tombstone expires RECEIPT_KEEP_MS
// after delivery (after which the key is honestly reusable as new work),
// and the index is count-capped oldest-first. A receipt whose queue row
// still exists is never age-pruned, so a duplicate can never double-deliver
// while its work is still in history.
export const RECEIPT_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
export const RECEIPT_MAX_COUNT = 10_000;

export function loadReceipts(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid receipt index');
  for (const [key,r] of Object.entries(raw)) {
    if (!digest.test(key) || !digest.test(r?.fingerprint) || !/^[a-zA-Z0-9-]{1,64}$/.test(r?.id || '')) throw new Error('invalid delivery receipt');
    // `at` is absent on pre-bound receipts (legacy); when present it must
    // be a finite timestamp or the tombstone math below is meaningless.
    if (r.at !== undefined && !Number.isFinite(r.at)) throw new Error('invalid delivery receipt');
  }
  return {...raw};
}

// Prune expired/over-cap tombstones in place. Returns how many were removed
// (legacy receipts first seen here are stamped with `now` for a full grace
// window instead of being dropped blind). Caller owns the commit.
// Receipt count cached per store object: Object.keys().length on a 10k
// index per delivery would reintroduce the quadratic cost being fixed.
const receiptCounts = new WeakMap();
function receiptCount(store) {
  let n = receiptCounts.get(store);
  if (n === undefined) { n = Object.keys(store.receipts || {}).length; receiptCounts.set(store, n); }
  return n;
}

export function pruneReceipts(store, now = Date.now(), { keepMs = RECEIPT_KEEP_MS, maxCount = RECEIPT_MAX_COUNT } = {}) {
  const receipts = store.receipts || (store.receipts = {});
  const liveIds = new Set((store.queue || []).map(q => q.id));
  let removed = 0;
  const entries = Object.entries(receipts);
  for (const [, r] of entries) if (!Number.isFinite(r.at)) r.at = now;
  for (const [key, r] of entries) {
    if (liveIds.has(r.id)) continue;
    if (now - r.at > keepMs) { delete receipts[key]; removed++; }
  }
  const remaining = Object.entries(receipts);
  if (remaining.length > maxCount) {
    // Oldest tombstones first; receipts backing live queue rows go last
    // (queue history is itself capped far below maxCount, so in practice
    // they are never reached).
    remaining.sort((a, b) => (liveIds.has(a[1].id) - liveIds.has(b[1].id)) || (a[1].at - b[1].at));
    for (const [key] of remaining.slice(0, remaining.length - maxCount)) { delete receipts[key]; removed++; }
  }
  receiptCounts.set(store, Object.keys(receipts).length);
  return removed;
}

// Caller owns the commit: receipt and queue row always land in the same rename.
// Inside the tombstone window a duplicate is a conflict, not new work; after
// expiry (pruneReceipts) the same key may deliver fresh work.
export function deliver(store, workspace, key, request, enqueue, HttpError, { now = Date.now() } = {}) {
  if (key == null) return enqueue();
  if (typeof key !== 'string' || !key.trim() || key.length > 256) throw new HttpError(400,'invalid idempotency key');
  const index = hash([workspace,key]);
  const fingerprint = hash(request);
  let prior = store.receipts[index];
  // Expired tombstone whose work left history: key is reusable. Checked
  // inline so the hot path stays O(1); full age/count sweeps run on the
  // scheduler tick (pruneSchedulerQueue) and when the cap is exceeded.
  if (prior && Number.isFinite(prior.at) && now - prior.at > RECEIPT_KEEP_MS &&
      !store.queue.some(q => q.workspaceId === workspace && q.id === prior.id)) {
    delete store.receipts[index];
    receiptCounts.set(store, receiptCount(store) - 1);
    prior = undefined;
  }
  if (prior) {
    if (prior.fingerprint !== fingerprint) throw new HttpError(409,'idempotency key used for different request');
    const row = store.queue.find(q => q.workspaceId === workspace && q.id === prior.id);
    if (!row) throw new HttpError(409,'delivery already processed; history expired');
    return row;
  }
  const row = enqueue();
  store.receipts[index] = { id:row.id, fingerprint, at: now };
  row.keyed = true;
  receiptCounts.set(store, receiptCount(store) + 1);
  if (receiptCount(store) > RECEIPT_MAX_COUNT) pruneReceipts(store, now, { maxCount: Math.floor(RECEIPT_MAX_COUNT * 0.9) });
  return row;
}

export function bindReservation(store, claim, runId) {
  const row = store.queue.find(q => q.id === claim.id);
  if (!row || row.status !== 'running' || row.attemptId !== claim.attemptId || row.phase !== 'claimed') throw new Error('queue reservation lost');
  row.runId = runId;
  row.phase = 'reserved';
}
