/* Done notifications (sprint lane: templates / scheduling / notify).
 * Pure payload builders + policy helpers. This module NEVER sends anything:
 * no network, no Notification constructor, no secrets stored. Callers take a
 * payload and deliver it through their own channel. Webhook signing uses
 * WebCrypto (globalThis.crypto.subtle), available in browsers and Node >= 19,
 * so there are no Node-only imports.
 *
 * Event: { type: "done"|"failed"|"uncertain", runId, taskTitle, summary,
 *          endedAt, url, idempotencyKey }
 * "uncertain" is first-class: a run whose outcome is unknown must notify as
 * unknown, never be rounded up to done or down to failed.
 */

export const NOTIFY_TYPES = Object.freeze(["done", "failed", "uncertain"]);
export const NOTIFY_CHANNELS = Object.freeze(["browser", "webhook", "email"]);

const STATUS_ALIASES = Object.freeze({
  done: "done", completed: "done", complete: "done", finished: "done",
  succeeded: "done", success: "done", "time-up": "done", "step-limit": "done",
  failed: "failed", error: "failed", killed: "failed", stopped: "failed",
  cancelled: "failed", canceled: "failed",
  uncertain: "uncertain", interrupted: "uncertain", unknown: "uncertain",
});

/** Map a run status to a notify type, or null if it should not notify. */
export function notifyTypeForStatus(status) {
  return STATUS_ALIASES[String(status ?? "").toLowerCase()] ?? null;
}

function truncate(text, max) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length <= max ? s : s.slice(0, max - 1).trimEnd() + "…";
}

/* FNV-1a 32-bit over UTF-8-ish code units; deterministic across runtimes.
 * Good enough for an idempotency/dedupe key — it is not a security hash. */
export function fnv1aHex(text) {
  let hash = 0x811c9dc5;
  const s = String(text);
  for (let i = 0; i < s.length; i++) {
    hash ^= s.charCodeAt(i) & 0xff;
    hash = Math.imul(hash, 0x01000193) >>> 0;
    hash ^= (s.charCodeAt(i) >> 8) & 0xff;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function idempotencyKeyFor({ runId, type }) {
  return `winkit-${type}-${fnv1aHex(`${runId}:${type}`)}-${String(runId).length}`;
}

export function buildNotificationEvent({
  runId, status, type = null, taskTitle = "", summary = "", endedAt = null, url = null,
} = {}) {
  if (!String(runId ?? "").trim()) throw new Error("runId is required");
  const resolvedType = type ?? notifyTypeForStatus(status);
  if (!NOTIFY_TYPES.includes(resolvedType)) {
    throw new Error(`cannot build notification for status ${JSON.stringify(status)}; expected one of ${NOTIFY_TYPES.join(", ")} (or a known alias)`);
  }
  const title = truncate(taskTitle || "Winkit task", 120);
  return Object.freeze({
    type: resolvedType,
    runId: String(runId),
    taskTitle: title,
    summary: truncate(summary, 280),
    endedAt: Number.isFinite(endedAt) ? endedAt : null,
    url: url ? String(url) : null,
    idempotencyKey: idempotencyKeyFor({ runId, type: resolvedType }),
  });
}

const HEADLINES = Object.freeze({
  done: "Winkit run done",
  failed: "Winkit run failed",
  uncertain: "Winkit run outcome uncertain",
});

export function headlineFor(event) {
  return HEADLINES[event.type];
}

function bodyFor(event) {
  const parts = [event.taskTitle];
  if (event.type === "uncertain") parts.push("Winkit does not know whether it finished; nothing was retried automatically.");
  if (event.summary) parts.push(event.summary);
  return truncate(parts.join(" — "), 240);
}

/** Payload for `new Notification(title, options)` — caller constructs it. */
export function browserNotificationPayload(event) {
  return {
    title: headlineFor(event),
    options: {
      body: bodyFor(event),
      tag: event.idempotencyKey, // same tag replaces instead of stacking
      renotify: false,
      requireInteraction: event.type !== "done",
      data: { runId: event.runId, type: event.type, url: event.url, idempotencyKey: event.idempotencyKey },
    },
  };
}

/** JSON body + headers for a webhook POST. Sign with signWebhookPayload. */
export function webhookPayload(event, { timestampMs } = {}) {
  const body = JSON.stringify({
    event: `run.${event.type}`,
    runId: event.runId,
    taskTitle: event.taskTitle,
    summary: event.summary,
    endedAt: event.endedAt,
    url: event.url,
    idempotencyKey: event.idempotencyKey,
  });
  const headers = {
    "content-type": "application/json",
    "x-winkit-event": `run.${event.type}`,
    "x-winkit-idempotency-key": event.idempotencyKey,
  };
  if (Number.isFinite(timestampMs)) headers["x-winkit-timestamp"] = String(Math.floor(timestampMs / 1000));
  return { body, headers };
}

function subtle() {
  const c = globalThis.crypto;
  if (!c?.subtle) throw new Error("WebCrypto (crypto.subtle) is unavailable in this runtime");
  return c.subtle;
}

async function hmacKey(secret) {
  if (!String(secret ?? "")) throw new Error("webhook secret is required for signing (pass it in; it is never stored here)");
  return subtle().importKey(
    "raw", new TextEncoder().encode(String(secret)),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"],
  );
}

const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (hex) => Uint8Array.from(String(hex).match(/../g) ?? [], (h) => parseInt(h, 16));

/**
 * HMAC-SHA256 signature over `${timestampSeconds}.${body}` (or just body when
 * no timestamp). Returns "sha256=<hex>", ready for x-winkit-signature.
 */
export async function signWebhookPayload(body, secret, { timestampMs = null } = {}) {
  const key = await hmacKey(secret);
  const signed = Number.isFinite(timestampMs) ? `${Math.floor(timestampMs / 1000)}.${body}` : String(body);
  const sig = await subtle().sign("HMAC", key, new TextEncoder().encode(signed));
  return `sha256=${toHex(sig)}`;
}

export async function verifyWebhookSignature(body, secret, signature, { timestampMs = null } = {}) {
  const hex = String(signature ?? "").replace(/^sha256=/, "");
  if (!/^[0-9a-f]{64}$/i.test(hex)) return false;
  const key = await hmacKey(secret);
  const signed = Number.isFinite(timestampMs) ? `${Math.floor(timestampMs / 1000)}.${body}` : String(body);
  return subtle().verify("HMAC", key, fromHex(hex), new TextEncoder().encode(signed));
}

/** A draft only — addressing/sending is the caller's mail system. */
export function emailDraft(event, { to = "" } = {}) {
  const lines = [
    `${headlineFor(event)}: ${event.taskTitle}`,
    "",
    event.summary || "(no summary)",
  ];
  if (event.type === "uncertain") {
    lines.push("", "The outcome is UNCERTAIN: the run may or may not have completed. Nothing was retried automatically; check before starting a duplicate.");
  }
  if (event.endedAt) lines.push("", `Ended: ${new Date(event.endedAt).toISOString()}`);
  if (event.url) lines.push(`Run: ${event.url}`);
  lines.push("", `Run id: ${event.runId}`, `Idempotency key: ${event.idempotencyKey}`);
  return {
    to: String(to ?? ""),
    subject: `[Winkit] ${event.type}: ${truncate(event.taskTitle, 80)}`,
    text: lines.join("\n"),
  };
}

/* ---- dedupe ---- */

/** In-memory dedupe set with optional expiry; persistence is the caller's. */
export function createDedupeStore({ windowMs = 24 * 3600_000 } = {}) {
  const seen = new Map(); // idempotencyKey -> firstSeenMs
  return {
    has(event, nowMs) {
      const at = seen.get(event.idempotencyKey);
      if (at == null) return false;
      if (Number.isFinite(nowMs) && nowMs - at > windowMs) { seen.delete(event.idempotencyKey); return false; }
      return true;
    },
    mark(event, nowMs) { seen.set(event.idempotencyKey, nowMs); },
    /** Roll back a mark (e.g. delivery failed) so a later retry can deliver. */
    unmark(event) { seen.delete(event.idempotencyKey); },
    /** True the first time an event is presented, false on repeats. */
    checkAndMark(event, nowMs) {
      if (this.has(event, nowMs)) return false;
      this.mark(event, nowMs);
      return true;
    },
    get size() { return seen.size; },
    keys() { return [...seen.keys()]; },
  };
}

/* ---- quiet hours ---- */

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
function minutesOfDay(time) {
  const m = TIME_RE.exec(String(time ?? ""));
  if (!m) throw new Error(`quiet-hours time must be "HH:MM", got ${JSON.stringify(time)}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * quietHours: { start: "22:00", end: "07:00", timeZone } — may wrap
 * midnight. start === end means quiet all day. timeZone is an IANA name
 * (DST-aware, preferred); tzOffsetMinutes (fixed, minutes east of UTC)
 * remains for legacy callers.
 */
function quietOffsetMs(nowMs, quietHours) {
  const tz = quietHours.timeZone;
  if (tz) {
    try {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
      }).formatToParts(new Date(nowMs));
      const get = (t) => Number(parts.find((x) => x.type === t)?.value);
      const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
      return asUtc - Math.floor(nowMs / 1000) * 1000;
    } catch { /* invalid zone: fall through to fixed offset */ }
  }
  return (quietHours.tzOffsetMinutes ?? 0) * 60_000;
}

export function isQuietHours(nowMs, quietHours) {
  if (!quietHours) return false;
  const start = minutesOfDay(quietHours.start);
  const end = minutesOfDay(quietHours.end);
  if (start === end) return true;
  const local = new Date(nowMs + quietOffsetMs(nowMs, quietHours));
  const mins = local.getUTCHours() * 60 + local.getUTCMinutes();
  return start < end ? mins >= start && mins < end : mins >= start || mins < end;
}

/** Epoch ms when quiet hours next end, or nowMs if not currently quiet. */
export function nextAllowedTime(nowMs, quietHours) {
  if (!isQuietHours(nowMs, quietHours)) return nowMs;
  const end = minutesOfDay(quietHours.end);
  // Offset can change across a DST boundary before quiet hours end, so
  // resolve iteratively against the candidate instant, not just nowMs.
  let offset = quietOffsetMs(nowMs, quietHours);
  for (let i = 0; i < 3; i++) {
    const local = new Date(nowMs + offset);
    let candLocal = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), Math.floor(end / 60), end % 60);
    if (candLocal <= nowMs + offset) candLocal += 86_400_000;
    const candUtc = candLocal - offset;
    const nextOffset = quietOffsetMs(candUtc, quietHours);
    if (nextOffset === offset) return candUtc;
    offset = nextOffset;
    if (i === 2) return candLocal - offset;
  }
  return nowMs;
}

/* ---- retry backoff ---- */

/**
 * Deterministic exponential backoff schedule (delays before retry 1..n).
 * Jitter is seeded by `jitterSeed` so schedules are reproducible in tests
 * and logs; pass a per-event seed (e.g. idempotencyKey) in production.
 */
export function retrySchedule({ attempts = 5, baseMs = 30_000, maxMs = 3600_000, factor = 2, jitterSeed = null } = {}) {
  if (!Number.isInteger(attempts) || attempts < 0) throw new Error("attempts must be a non-negative integer");
  const delays = [];
  for (let i = 0; i < attempts; i++) {
    let delay = Math.min(maxMs, baseMs * factor ** i);
    if (jitterSeed != null) {
      const frac = parseInt(fnv1aHex(`${jitterSeed}:${i}`), 16) / 0xffffffff; // 0..1
      delay = Math.round(delay * (0.75 + frac * 0.5)); // ±25%
      delay = Math.min(maxMs, delay);
    }
    delays.push(delay);
  }
  return delays;
}

export function nextRetryDelay(attempt, opts = {}) {
  const schedule = retrySchedule({ ...opts, attempts: attempt + 1 });
  return schedule[attempt] ?? null;
}

/**
 * Combine dedupe + quiet hours + channel payloads into a delivery plan.
 * Returns { deliver, reason, deliverAt, payloads: {browser?, webhook?, email?} }.
 * A duplicate or quiet-hours plan still carries payloads so the caller can
 * queue them for deliverAt. Failed/uncertain can bypass quiet hours with
 * urgentTypes (default: none bypass — silence means silence).
 */
export function planDelivery(event, {
  channels = ["browser"], quietHours = null, dedupe = null, nowMs,
  emailTo = "", urgentTypes = [],
} = {}) {
  if (!Number.isFinite(nowMs)) throw new Error("nowMs is required — the clock is injectable, never implicit");
  for (const c of channels) {
    if (!NOTIFY_CHANNELS.includes(c)) throw new Error(`unknown notify channel: ${c}`);
  }
  const payloads = {};
  if (channels.includes("browser")) payloads.browser = browserNotificationPayload(event);
  if (channels.includes("webhook")) payloads.webhook = webhookPayload(event, { timestampMs: nowMs });
  if (channels.includes("email")) payloads.email = emailDraft(event, { to: emailTo });

  // Planning must not consume the dedupe slot: a quiet-hours deferral or a
  // failed send has delivered nothing, and marking here would make the
  // retry at deliverAt (or after the endpoint recovers) a "duplicate" for
  // the whole window. The sender marks per channel, on success only.
  if (dedupe && dedupe.has(event, nowMs)) {
    return { deliver: false, reason: "duplicate", deliverAt: null, payloads };
  }
  if (quietHours && isQuietHours(nowMs, quietHours) && !urgentTypes.includes(event.type)) {
    return { deliver: false, reason: "quiet-hours", deliverAt: nextAllowedTime(nowMs, quietHours), payloads };
  }
  return { deliver: true, reason: "ok", deliverAt: nowMs, payloads };
}
