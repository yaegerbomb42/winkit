// Mail abstraction stub. No network, no credentials. Providers plug in via
// WINKIT_MAIL_PROVIDER (resend|postmark|smtp) + env secrets at deploy time;
// until then send() records intent in-memory and reports delivered:false so
// callers never claim an email was sent when it was not.
export const mailConfigured = (env = process.env) =>
  ["resend", "postmark", "smtp"].includes(env.WINKIT_MAIL_PROVIDER || "") &&
  Boolean(env.WINKIT_MAIL_FROM);

export class Mailer {
  constructor({ env = process.env, transport = null, maxOutbox = 1000 } = {}) {
    this.env = env; this.transport = transport; this.outbox = [];
    this.maxOutbox = maxOutbox; this.droppedOutbox = 0;
  }
  async send({ to, subject, text } = {}) {
    if (!to || !subject || !text) return { ok: false, delivered: false, error: "missing fields" };
    // Header-injection guard: a CR/LF (or other control/space) in the
    // recipient or subject must never reach an SMTP/API transport, where
    // it could append headers (e.g. a hidden Bcc). Caps bound record size.
    if (typeof to !== "string" || to.length > 254 || /[\s\u0000-\u001f\u007f]/.test(to) ||
        typeof subject !== "string" || subject.length > 200 || /[\r\n\u0000-\u001f\u007f]/.test(subject) ||
        typeof text !== "string" || text.length > 100_000) {
      return { ok: false, delivered: false, error: "invalid fields" };
    }
    if (!this.transport) {
      this.outbox.push({ to, subject, at: new Date().toISOString() }); // never store body/tokens
      // Bounded ring: with no provider every send lands here, so an
      // unbounded outbox is a slow memory leak. Oldest dropped, counted.
      while (this.outbox.length > this.maxOutbox) { this.outbox.shift(); this.droppedOutbox++; }
      return { ok: true, delivered: false, queued: true, reason: "no mail provider configured" };
    }
    try {
      await this.transport({ from: this.env.WINKIT_MAIL_FROM, to, subject, text });
      return { ok: true, delivered: true };
    } catch { return { ok: false, delivered: false, error: "transport failed" }; }
  }
}
