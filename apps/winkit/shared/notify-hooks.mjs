// Done-notification hooks (retention lane): web-push / email delivery design
// as pure, tested planning code. NOTHING here sends anything.
//
// Contract:
// - External delivery is behind flags (WINKIT_NOTIFY_PUSH / WINKIT_NOTIFY_EMAIL,
//   both default off). With flags off, planNotification returns no channels
//   and the in-app RunNotifications surface remains the only notifier.
// - Payloads never carry task text, prompts, output, or keys — only the run
//   outcome class and a same-origin path back to the run. A leaked push/email
//   therefore leaks nothing about the work itself.
// - Endpoints/addresses are validated before any future sender sees them:
//   push endpoints must be https on a known push-service host shape; email
//   must be a plain addr-spec. Invalid targets are dropped, not queued.
// - A sender (future, separately reviewed) consumes `deliveries` and must
//   record per-channel results; UNCERTAIN outcomes say "ended", never "done".

export const NOTIFY_OUTCOMES = ["finished", "failed", "stopped", "ended", "approval"];

const PUSH_HOST_RE = /(^|\.)(googleapis\.com|push\.apple\.com|notify\.windows\.com|mozilla\.com|push\.services\.mozilla\.com)$/i;
const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

export function notifyFlags(env = {}) {
  return {
    push: env.WINKIT_NOTIFY_PUSH === "1",
    email: env.WINKIT_NOTIFY_EMAIL === "1",
  };
}

export function validatePushSubscription(input) {
  if (!input || typeof input !== "object") return null;
  let url;
  try {
    url = new URL(String(input.endpoint || ""));
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !PUSH_HOST_RE.test(url.hostname)) return null;
  const keys = input.keys && typeof input.keys === "object" ? input.keys : {};
  if (typeof keys.p256dh !== "string" || typeof keys.auth !== "string") return null;
  if (keys.p256dh.length > 512 || keys.auth.length > 256) return null;
  return { endpoint: url.toString(), keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

export function validateNotifyEmail(input) {
  if (typeof input !== "string") return null;
  const email = input.trim().toLowerCase();
  return email.length <= 254 && EMAIL_RE.test(email) ? email : null;
}

const COPY = {
  finished: { title: "Winkit run finished", body: "Your task completed. Open Winkit to see the verified output." },
  failed: { title: "Winkit run failed", body: "Your task hit an error. Open Winkit for details and retry options." },
  stopped: { title: "Winkit run stopped", body: "Your task was stopped before finishing." },
  ended: { title: "Winkit run ended", body: "Your task ended with an uncertain outcome. Open Winkit to check." },
  approval: { title: "Winkit needs your approval", body: "A run is waiting on your decision." },
};

/**
 * Plan (never send) done-notifications for one run outcome.
 * input: { outcome, runPath } — runPath must be a same-origin absolute path.
 * prefs: { pushSubscription?, email? } — validated here, dropped if invalid.
 * flags: from notifyFlags(). Returns { deliveries: [{channel, payload, target}], skipped: [reasons] }.
 */
export function planNotification(input, prefs = {}, flags = { push: false, email: false }) {
  const skipped = [];
  const deliveries = [];
  const outcome = NOTIFY_OUTCOMES.includes(input?.outcome) ? input.outcome : null;
  if (!outcome) return { deliveries, skipped: ["unknown-outcome"] };
  const runPath =
    typeof input.runPath === "string" && /^\/[A-Za-z0-9/_-]*$/.test(input.runPath) ? input.runPath : "/";
  const payload = { ...COPY[outcome], outcome, url: runPath, tag: "winkit-run-" + outcome };

  if (!flags.push) skipped.push("push-flag-off");
  else {
    const sub = validatePushSubscription(prefs.pushSubscription);
    if (!sub) skipped.push("push-subscription-invalid");
    else deliveries.push({ channel: "web-push", target: sub, payload });
  }
  if (!flags.email) skipped.push("email-flag-off");
  else {
    const email = validateNotifyEmail(prefs.email);
    if (!email) skipped.push("email-invalid");
    else
      deliveries.push({
        channel: "email",
        target: email,
        payload: { subject: payload.title, text: payload.body + "\n\nOpen: " + runPath },
      });
  }
  return { deliveries, skipped };
}
