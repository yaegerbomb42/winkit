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
  });
}

export function notifySenderEnabled(config) {
  return Boolean(config?.webhookUrl || (config?.emailTo && config?.emailEndpoint));
}

async function postWithRetries({ url, headers, body, fetchImpl, sleep, attempts, jitterSeed }) {
  const delays = retrySchedule({ attempts: Math.max(0, attempts - 1), baseMs: 5_000, maxMs: 300_000, jitterSeed });
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const res = await fetchImpl(url, { method: "POST", headers, body });
      if (res && res.status >= 200 && res.status < 300) return { ok: true, status: res.status, attempts: attempt + 1 };
      lastError = new Error(`HTTP ${res?.status ?? "?"}`);
      // 4xx (except 429) will not fix itself: stop, report honestly.
      if (res && res.status >= 400 && res.status < 500 && res.status !== 429) {
        return { ok: false, status: res.status, attempts: attempt + 1, error: lastError.message };
      }
    } catch (e) { lastError = e; }
    if (attempt < delays.length) await sleep(delays[attempt]);
  }
  return { ok: false, status: null, attempts, error: String(lastError?.message || lastError || "send failed") };
}

/**
 * Send one notification event through configured channels.
 * Returns { delivered: {webhook?, email?}, skipped: [reasons], deferredUntil }
 * Never throws for delivery failure; throws only on a malformed event.
 */
export async function sendNotification(event, {
  config = notifySenderConfig(),
  fetchImpl = globalThis.fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  nowMs = Date.now(),
  dedupe = null,
  quietHours = null,
  urgentTypes = [],
  attempts = 3,
} = {}) {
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
      url: config.webhookUrl, headers, body, fetchImpl, sleep, attempts,
      jitterSeed: event.idempotencyKey,
    });
    if (!delivered.webhook.ok) release("webhook");
  }
  if (channels.includes("email") && claim("email")) {
    attempted++;
    const draft = emailDraft(event, { to: config.emailTo });
    const headers = { "content-type": "application/json", "x-winkit-idempotency-key": event.idempotencyKey };
    if (config.emailToken) headers.authorization = `Bearer ${config.emailToken}`;
    delivered.email = await postWithRetries({
      url: config.emailEndpoint, headers, body: JSON.stringify(draft), fetchImpl, sleep, attempts,
      jitterSeed: event.idempotencyKey,
    });
    if (!delivered.email.ok) release("email");
  }
  if (!attempted) return { delivered: {}, skipped: ["duplicate"], deferredUntil: null };
  return { delivered, skipped: [], deferredUntil: null };
}

export { createDedupeStore };
