/**
 * Typed platform telemetry events (pure, no fs/network).
 *
 * Every agent action becomes one event with a fixed schema:
 *   { id, ts, type, actor, title, detail, tokens, cost, files, route, status }
 *
 * Contract:
 * - Unknown fields are dropped, never stored. Invalid events are rejected
 *   (sanitizeTelemetryEvent returns null; makeTelemetryEvent throws).
 * - Every string is redacted (credential shapes and host home paths) before
 *   it is frozen into an event. Events are deeply frozen — callers cannot
 *   mutate recorded history.
 * - Reconstruction is deterministic: the same set of events always produces
 *   the same steps/summary/integrity regardless of input order.
 */

import { redactString, redactValue } from "./redact.mjs";

export const TELEMETRY_EVENT_TYPES = Object.freeze([
  "run.started",
  "run.finished",
  "message",
  "thinking",
  "tool.call",
  "tool.result",
  "file.write",
  "command",
  "approval.requested",
  "approval.resolved",
  "connector.action",
  "connector.connect",
  "session.resumed",
  "snapshot.saved",
  "notification",
  "error",
]);

export const TELEMETRY_ACTORS = Object.freeze(["user", "agent", "system", "connector"]);
export const TELEMETRY_STATUSES = Object.freeze([
  "pending", "running", "ok", "success", "error", "failed", "denied", "uncertain", "stopped", "skipped",
]);

export const TELEMETRY_TITLE_MAX = 160;
export const TELEMETRY_DETAIL_MAX = 600;
export const TELEMETRY_FILES_MAX = 32;
export const TELEMETRY_FILE_PATH_MAX = 512;

const EVENT_ID_RE = /^evt_[A-Za-z0-9_-]{1,80}$/;
const ROUTE_RE = /^[A-Za-z0-9_.:/-]{1,80}$/;

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/* ───────────────────────── redaction ───────────────────────── */
// Step 61: one shared redactor (shared/redact.mjs) — no per-surface copies.
export const redactTelemetryString = redactString;
export const redactTelemetryValue = redactValue;

/* ───────────────────────── schema ───────────────────────── */

const cleanText = (v, max) => redactTelemetryString(String(v ?? "").replace(/\s+/g, " ").trim()).slice(0, max);

function normalizeFiles(files) {
  if (files === undefined || files === null) return [];
  if (!Array.isArray(files)) return null;
  const out = [];
  for (const f of files.slice(0, TELEMETRY_FILES_MAX)) {
    if (typeof f !== "string") return null;
    const path = redactTelemetryString(f.trim()).slice(0, TELEMETRY_FILE_PATH_MAX);
    if (path) out.push(path);
  }
  return out;
}

function normalizeTokens(tokens) {
  if (tokens === undefined || tokens === null) return 0;
  const n = Number(tokens);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n);
}

function normalizeCost(cost) {
  if (cost === undefined || cost === null) return null;
  const n = Number(cost);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 1e6) / 1e6;
}

/**
 * Validate and normalize one event to the strict schema, or return null.
 * Unknown fields are dropped. `id`/`ts` may be omitted ONLY for
 * makeTelemetryEvent, which fills them; sanitizeTelemetryEvent requires both.
 */
export function sanitizeTelemetryEvent(input) {
  if (!isObj(input)) return null;
  if (typeof input.type !== "string" || !TELEMETRY_EVENT_TYPES.includes(input.type)) return null;
  if (typeof input.id !== "string" || !EVENT_ID_RE.test(input.id)) return null;
  if (typeof input.ts !== "number" || !Number.isFinite(input.ts) || input.ts < 0) return null;
  const actor = typeof input.actor === "string" && TELEMETRY_ACTORS.includes(input.actor) ? input.actor : null;
  if (!actor) return null;
  if (typeof input.title !== "string") return null;
  const tokens = normalizeTokens(input.tokens);
  if (tokens === null) return null;
  const cost = normalizeCost(input.cost);
  if (cost === null && input.cost !== undefined && input.cost !== null) return null;
  const files = normalizeFiles(input.files);
  if (files === null) return null;
  const status = input.status === undefined || input.status === null ? "ok" : input.status;
  if (typeof status !== "string" || !TELEMETRY_STATUSES.includes(status)) return null;
  let route = null;
  if (input.route !== undefined && input.route !== null) {
    if (typeof input.route !== "string" || !ROUTE_RE.test(input.route)) return null;
    route = input.route;
  }
  const detail = typeof input.detail === "string" ? input.detail : input.detail === undefined || input.detail === null ? "" : null;
  if (detail === null) return null;
  return Object.freeze({
    id: input.id,
    ts: Math.round(input.ts),
    type: input.type,
    actor,
    title: cleanText(input.title, TELEMETRY_TITLE_MAX),
    detail: cleanText(detail, TELEMETRY_DETAIL_MAX),
    tokens,
    cost,
    files: Object.freeze(files),
    route,
    status,
  });
}

/** Build one immutable event. Throws on any schema violation. */
export function makeTelemetryEvent(input, { now = Date.now, randomBytes = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)) } = {}) {
  if (!isObj(input)) throw new TypeError("telemetry event must be an object");
  if (typeof input.type !== "string" || !TELEMETRY_EVENT_TYPES.includes(input.type)) {
    throw new TypeError("invalid telemetry event type: " + JSON.stringify(input.type));
  }
  const id = input.id === undefined || input.id === null
    ? "evt_" + Buffer.from(randomBytes(8)).toString("hex").slice(0, 16)
    : input.id;
  const ts = input.ts === undefined || input.ts === null ? now() : input.ts;
  const event = sanitizeTelemetryEvent({ ...input, id, ts });
  if (!event) throw new TypeError("invalid telemetry event: " + JSON.stringify({ id, ts, type: input.type }));
  return event;
}

/* ───────────────────────── capped append ───────────────────────── */

export const TELEMETRY_MAX_EVENTS = 500;
export const TELEMETRY_MAX_BYTES = 256 * 1024;

const utf8Bytes = (text) => new TextEncoder().encode(text).length;

/**
 * Append one event immutably, dropping the oldest events until both the
 * count cap and the byte cap hold. Always returns a new array.
 */
export function appendCapped(events, event, { maxEvents = TELEMETRY_MAX_EVENTS, maxBytes = TELEMETRY_MAX_BYTES } = {}) {
  const next = [...events, event];
  const countCap = Math.max(1, Number(maxEvents) || TELEMETRY_MAX_EVENTS);
  while (next.length > countCap) next.shift();
  const byteCap = Math.max(0, Number(maxBytes) || TELEMETRY_MAX_BYTES);
  while (next.length > 1 && utf8Bytes(JSON.stringify(next)) > byteCap) next.shift();
  return next;
}

/* ───────────────────────── replay reconstruction ───────────────────────── */

const canonical = (e) => JSON.stringify(e);

function uniqueOrdered(events) {
  const sorted = [...(Array.isArray(events) ? events : [])]
    .filter((e) => e && typeof e === "object" && typeof e.id === "string")
    .map((e) => ({ e, key: canonical(e) }))
    .sort((a, b) => (Number(a.e.ts) - Number(b.e.ts)) || a.e.id.localeCompare(b.e.id) || a.key.localeCompare(b.key));
  let duplicates = 0;
  let outOfOrder = false;
  const seen = new Set();
  const out = [];
  for (const item of sorted) {
    if (seen.has(item.e.id)) {
      duplicates++;
      continue;
    }
    seen.add(item.e.id);
    out.push(item.e);
  }
  // Integrity: input order differed from canonical order (ts,id).
  const raw = (Array.isArray(events) ? events : []).filter((e) => e && typeof e.id === "string");
  for (let i = 1; i < raw.length; i++) {
    const a = raw[i - 1], b = raw[i];
    if (Number(a.ts) > Number(b.ts) || (Number(a.ts) === Number(b.ts) && String(a.id) > String(b.id))) {
      outOfOrder = true;
      break;
    }
  }
  return { events: out, duplicates, outOfOrder };
}

export function summarizeTelemetry(events) {
  const { events: unique, duplicates } = uniqueOrdered(events);
  let tokens = 0;
  let cost = 0;
  let costKnown = false;
  const files = new Set();
  for (const e of unique) {
    tokens += Number.isFinite(Number(e.tokens)) ? Number(e.tokens) : 0;
    if (typeof e.cost === "number" && Number.isFinite(e.cost)) {
      cost += e.cost;
      costKnown = true;
    }
    for (const f of Array.isArray(e.files) ? e.files : []) files.add(String(f));
  }
  return {
    eventCount: unique.length,
    duplicates,
    tokens,
    costUsd: costKnown ? Math.round(cost * 1e6) / 1e6 : null,
    files: [...files].sort(),
  };
}

/**
 * Reconstruct a replay from a set of telemetry events. Deterministic:
 * same events in any input order yield deep-equal output.
 */
export function reconstructReplay(events) {
  const { events: unique, duplicates, outOfOrder } = uniqueOrdered(events);
  const t0 = unique.reduce((min, e) => Math.min(min, Number(e.ts)), Number.POSITIVE_INFINITY);
  const start = Number.isFinite(t0) ? t0 : 0;
  const steps = unique.map((e) => ({
    id: e.id,
    ts: e.ts,
    offsetMs: Math.max(0, Number(e.ts) - start),
    type: e.type,
    actor: e.actor,
    title: e.title,
    detail: e.detail,
    tokens: e.tokens,
    cost: e.cost,
    files: e.files,
    route: e.route,
    status: e.status,
  }));
  return {
    steps,
    summary: summarizeTelemetry(unique),
    integrity: { ok: duplicates === 0, duplicates, outOfOrder },
  };
}
