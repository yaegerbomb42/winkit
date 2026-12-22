/* Notification sending (webhook + email), behind explicit config.
 * Default OFF: with no config, sendNotification is a no-op that reports
 * skipped channels — nothing is ever sent because code exists.
 *
 * Config (env, daemon-side only; secrets never logged or returned):
 *   WINKIT_NOTIFY_WEBHOOK_URL     https endpoint for signed webhook POSTs
 *   WINKIT_NOTIFY_WEBHOOK_SECRET  optional HMAC secret (x-winkit-signature)
 *   WINKIT_NOTIFY_EMAIL_TO        recipient address
 *   WINKIT_NOTIFY_EMAIL_ENDPOINT  https provider endpoint accepting
 *                                 JSON {to, subject, text} (e.g. a mail API
 *                                 or relay); WINKIT_NOTIFY_EMAIL_TOKEN is
 *                                 sent as a Bearer token when set.
 * Email is deliberately provider-endpoint based, not raw SMTP: no new
 * dependency, no credential handling beyond a bearer token in env.
 *
 * Delivery: dedupe by idempotency key, quiet-hours deferral (reported,
 * not silently dropped), bounded retries with the notify.mjs backoff
 * schedule. fetch/sleep/clock are injectable for tests.
 */
import {
  webhookPayload, signWebhookPayload, emailDraft, planDelivery,
  createDedupeStore, retrySchedule,
} from "./notify.mjs";
import { createPinnedFetch } from "../tools/pinned-fetch.mjs";

export function notifySenderConfig(env = process.env) {
  const httpsUrl = (v) => {
    try { const u = new URL(String(v || "")); return u.protocol === "https:" ? u.toString() : null; }
    catch { return null; }
  };
  return Object.freeze({
    webhookUrl: httpsUrl(env.WINKIT_NOTIFY_WEBHOOK_URL),
    webhookSecret: env.WINKIT_NOTIFY_WEBHOOK_SECRET || null,
    emailTo: String(env.WINKIT_NOTIFY_EMAIL_TO || "").trim() || null,
    emailEndpoint: httpsUrl(env.WINKIT_NOTIFY_EMAIL_ENDPOINT),
    emailToken: env.WINKIT_NOTIFY_EMAIL_TOKEN || null,
    allowPrivate: ["1", "true", "yes"].includes(String(env.WINKIT_NOTIFY_ALLOW_PRIVATE || "").trim().toLowerCase()),
  });
}

export function notifySenderEnabled(config) {
  return Boolean(config?.webhookUrl || (config?.emailTo && config?.emailEndpoint));
}

// Per-attempt ceiling (estimate): a hung endpoint must never block the
// caller — the recurring pump awaits notify inside its tick, so an
// unbounded fetch starves every later recurring task indefinitely.
export const NOTIFY_TIMEOUT_MS = 10_000;

function redact(text, secrets) {
  let out = String(text ?? "");
  for (const secret of secrets) {
    if (secret) out = out.split(String(secret)).join("[redacted]");
  }
  return out;
}

async function cancelBody(res) {
  // The response body is never read; cancelling releases the socket
  // instead of holding it open on a slow/oversized body we ignore.
  if (res?.body && typeof res.body.cancel === "function") {
    try { await res.body.cancel(); } catch { /* already closed */ }
  }
}

async function postWithRetries({ url, headers, body, fetchImpl, sleep, attempts, jitterSeed, timeoutMs, secrets = [] }) {
  const tries = Number.isFinite(attempts) ? Math.max(1, Math.floor(attempts)) : 1;
  const ceiling = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : NOTIFY_TIMEOUT_MS;
  const delays = retrySchedule({ attempts: Math.max(0, tries - 1), baseMs: 5_000, maxMs: 300_000, jitterSeed });
  let lastError = null;
  for (let attempt = 0; attempt < tries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ceiling);
    // Race as well as signal: a fetchImpl that ignores the signal must
    // still settle at the ceiling so retries/dedupe-release can proceed.
    const timedOut = new Promise((_, reject) => {
      ctrl.signal.addEventListener("abort", () => reject(new Error(`timed out after ${ceiling}ms`)), { once: true });
    });
    try {
      // redirect:"manual" — never forward the signed payload (or bearer
      // token) to a redirect target the operator did not configure; a
      // 301/302 would also silently turn the POST into a bodyless GET
      // and could report a false "delivered".
      const res = await Promise.race([
        fetchImpl(url, { method: "POST", headers, body, redirect: "manual", signal: ctrl.signal }),
        timedOut,
      ]);
      await cancelBody(res);
      if (res && res.status >= 200 && res.status < 300) return { ok: true, status: res.status, attempts: attempt + 1 };
      if (res && res.status >= 300 && res.status < 400) {
        return { ok: false, status: res.status, attempts: attempt + 1, error: `HTTP ${res.status} redirect not followed; fix the configured endpoint URL` };
      }
      lastError = new Error(`HTTP ${res?.status ?? "?"}`);
      // 4xx (except 429) will not fix itself: stop, report honestly.
      if (res && res.status >= 400 && res.status < 500 && res.status !== 429) {
        return { ok: false, status: res.status, attempts: attempt + 1, error: lastError.message };
      }
    } catch (e) { lastError = e; } finally { clearTimeout(timer); }
    if (attempt < delays.length) await sleep(delays[attempt]);
  }
  // Webhook URLs commonly embed a secret path; errors are returned to
  // callers that log them, so url/secret/token never ride along.
  return { ok: false, status: null, attempts: tries, error: redact(lastError?.message || lastError || "send failed", [url, ...secrets]) };
}

/**
 * Send one notification event through configured channels.
 * Returns { delivered: {webhook?, email?}, skipped: [reasons], deferredUntil }
 * Never throws for delivery failure; throws only on a malformed event.
 */
export async function sendNotification(event, {
  config = notifySenderConfig(),
  // Default transport is the DNS-pinned sender (never global fetch by
  // name: a rebinding answer could take the signed payload / bearer
  // token to a private/metadata address). fetchImpl stays injectable
  // for tests; lookup/request impls inject into the pinned default.
  fetchImpl = null,
  lookupImpl = undefined,
  httpRequestImpl = undefined,
  httpsRequestImpl = undefined,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  nowMs = Date.now(),
  dedupe = null,
  quietHours = null,
  urgentTypes = [],
  attempts = 3,
  timeoutMs = NOTIFY_TIMEOUT_MS,
} = {}) {
  fetchImpl ??= createPinnedFetch({
    lookupImpl, httpRequestImpl, httpsRequestImpl,
    allowPrivate: Boolean(config.allowPrivate),
  });
  const channels = [];
  if (config.webhookUrl) channels.push("webhook");
  if (config.emailTo && config.emailEndpoint) channels.push("email");
  if (!channels.length) return { delivered: {}, skipped: ["notify-not-configured"], deferredUntil: null };

  // Quiet-hours only here: dedupe is per channel below, so a deferral
  // consumes nothing and a partial delivery retries only what failed.
  const plan = planDelivery(event, {
    channels, quietHours, nowMs, emailTo: config.emailTo || "", urgentTypes,
  });
  if (!plan.deliver) {
    return { delivered: {}, skipped: [plan.reason], deferredUntil: plan.deliverAt };
  }
  // Claim a channel's dedupe slot before sending (concurrent repeats see
  // "duplicate"); release it if every retry fails so a later send can land.
  const claim = (channel) => {
    if (!dedupe) return true;
    return dedupe.checkAndMark({ idempotencyKey: `${event.idempotencyKey}:${channel}` }, nowMs);
  };
  const release = (channel) => {
    if (dedupe) dedupe.unmark({ idempotencyKey: `${event.idempotencyKey}:${channel}` });
  };

  const delivered = {};
  let attempted = 0;
  if (channels.includes("webhook") && claim("webhook")) {
    attempted++;
    const { body, headers } = webhookPayload(event, { timestampMs: nowMs });
    if (config.webhookSecret) {
      headers["x-winkit-signature"] = await signWebhookPayload(body, config.webhookSecret, { timestampMs: nowMs });
    }
    delivered.webhook = await postWithRetries({
      url: config.webhookUrl, headers, body, fetchImpl, sleep, attempts, timeoutMs,
      jitterSeed: event.idempotencyKey, secrets: [config.webhookSecret, config.emailToken, config.emailEndpoint],
    });
    if (!delivered.webhook.ok) release("webhook");
  }
  if (channels.includes("email") && claim("email")) {
    attempted++;
    const draft = emailDraft(event, { to: config.emailTo });
    const headers = { "content-type": "application/json", "x-winkit-idempotency-key": event.idempotencyKey };
    if (config.emailToken) headers.authorization = `Bearer ${config.emailToken}`;
    delivered.email = await postWithRetries({
      url: config.emailEndpoint, headers, body: JSON.stringify(draft), fetchImpl, sleep, attempts, timeoutMs,
      jitterSeed: event.idempotencyKey, secrets: [config.emailToken, config.webhookSecret, config.webhookUrl],
    });
    if (!delivered.email.ok) release("email");
  }
  if (!attempted) return { delivered: {}, skipped: ["duplicate"], deferredUntil: null };
  return { delivered, skipped: [], deferredUntil: null };
}

export { createDedupeStore };
