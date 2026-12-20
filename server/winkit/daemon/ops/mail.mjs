// Mail abstraction stub. No network, no credentials. Providers plug in via
// WINKIT_MAIL_PROVIDER (resend|postmark|smtp) + env secrets at deploy time;
// until then send() records intent in-memory and reports delivered:false so
// callers never claim an email was sent when it was not.
export const mailConfigured = (env = process.env) =>
  ["resend", "postmark", "smtp"].includes(env.WINKIT_MAIL_PROVIDER || "") &&
  Boolean(env.WINKIT_MAIL_FROM);

export class Mailer {
  constructor({ env = process.env, transport = null } = {}) {
    this.env = env; this.transport = transport; this.outbox = [];
  }
  async send({ to, subject, text } = {}) {
    if (!to || !subject || !text) return { ok: false, delivered: false, error: "missing fields" };
    if (!this.transport) {
      this.outbox.push({ to, subject, at: new Date().toISOString() }); // never store body/tokens
      return { ok: true, delivered: false, queued: true, reason: "no mail provider configured" };
    }
    try {
      await this.transport({ from: this.env.WINKIT_MAIL_FROM, to, subject, text });
      return { ok: true, delivered: true };
    } catch { return { ok: false, delivered: false, error: "transport failed" }; }
  }
}
