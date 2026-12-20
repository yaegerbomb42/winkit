// Public account/waitlist routes, flag-gated. Pure handler: returns
// {status, body, headers?} or null when path not handled. Disabled flags
// return 503 honestly; magic-link issue always answers generically so the
// endpoint cannot enumerate accounts. Tokens only ever leave via mail.
import { accountsEnabled, MagicLinkStore, SessionStore, sessionCookie, validEmail } from "./auth.mjs";
import { waitlistEnabled, Waitlist } from "./waitlist.mjs";
import { Mailer } from "./mail.mjs";

export function createOpsRoutes({ env = process.env, mailer = new Mailer({ env }),
  magic = new MagicLinkStore(), sessions = new SessionStore(),
  waitlist = new Waitlist(), siteUrl = env.WINKIT_SITE_URL || "https://winkit.live" } = {}) {
  return async function opsRoute(method, pathname, body = {}, headers = {}) {
    if (pathname === "/waitlist" && method === "POST") {
      if (!waitlistEnabled(env)) return { status: 503, body: { error: "waitlist not enabled" } };
      const r = waitlist.join(body);
      return r.ok ? { status: 200, body: { ok: true, duplicate: r.duplicate } }
        : { status: r.error === "rate limited" ? 429 : r.error === "storage unavailable" ? 503 : 400, body: { error: r.error } };
    }
    if (pathname === "/account/magic-link" && method === "POST") {
      if (!accountsEnabled(env)) return { status: 503, body: { error: "accounts not enabled" } };
      if (validEmail(body.email)) {
        const token = magic.issue(body.email);
        await mailer.send({ to: body.email, subject: "Your Winkit sign-in link",
          text: `Sign in: ${siteUrl}/account/verify?token=${token}\nExpires in 15 minutes. If you did not request this, ignore it.` });
      }
      return { status: 200, body: { ok: true, note: "if that email can sign in, a link is on its way" } };
    }
    if (pathname === "/account/verify" && method === "POST") {
      if (!accountsEnabled(env)) return { status: 503, body: { error: "accounts not enabled" } };
      const rec = magic.consume(body.token);
      if (!rec) return { status: 401, body: { error: "invalid or expired link" } };
      const id = sessions.create(rec.email);
      return { status: 200, body: { ok: true, email: rec.email }, headers: { "set-cookie": sessionCookie(id) } };
    }
    if (pathname === "/account/me" && method === "GET") {
      if (!accountsEnabled(env)) return { status: 503, body: { error: "accounts not enabled" } };
      const m = String(headers.cookie || "").match(/winkit_session=([^;]+)/);
      const rec = m && sessions.lookup(decodeURIComponent(m[1]));
      return rec ? { status: 200, body: { ok: true, email: rec.email } }
        : { status: 401, body: { error: "not signed in" } };
    }
    if (pathname === "/account/signout" && method === "POST") {
      const m = String(headers.cookie || "").match(/winkit_session=([^;]+)/);
      if (m) sessions.revoke(decodeURIComponent(m[1]));
      return { status: 200, body: { ok: true },
        headers: { "set-cookie": "winkit_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0" } };
    }
    return null;
  };
}
