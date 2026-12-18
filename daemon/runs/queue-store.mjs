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
export function loadReceipts(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid receipt index');
  for (const [key,r] of Object.entries(raw)) {
    if (!digest.test(key) || !digest.test(r?.fingerprint) || !/^[a-zA-Z0-9-]{1,64}$/.test(r?.id || '')) throw new Error('invalid delivery receipt');
  }
  return {...raw};
}

// Caller owns the commit: receipt and queue row always land in the same rename.
// No silent eviction: after history pruning a duplicate is a conflict, not new work.
export function deliver(store, workspace, key, request, enqueue, HttpError) {
  if (key == null) return enqueue();
  if (typeof key !== 'string' || !key.trim() || key.length > 256) throw new HttpError(400,'invalid idempotency key');
  const index = hash([workspace,key]);
  const fingerprint = hash(request);
  const prior = store.receipts[index];
  if (prior) {
    if (prior.fingerprint !== fingerprint) throw new HttpError(409,'idempotency key used for different request');
    const row = store.queue.find(q => q.workspaceId === workspace && q.id === prior.id);
    if (!row) throw new HttpError(409,'delivery already processed; history expired');
    return row;
  }
  const row = enqueue();
  store.receipts[index] = { id:row.id, fingerprint };
  row.keyed = true;
  return row;
}

export function bindReservation(store, claim, runId) {
  const row = store.queue.find(q => q.id === claim.id);
  if (!row || row.status !== 'running' || row.attemptId !== claim.attemptId || row.phase !== 'claimed') throw new Error('queue reservation lost');
  row.runId = runId;
  row.phase = 'reserved';
}
