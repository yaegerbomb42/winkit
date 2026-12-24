// Public account/waitlist routes, flag-gated. Pure handler: returns
// {status, body, headers?} or null when path not handled. Disabled flags
// return 503 honestly; magic-link issue always answers generically so the
// endpoint cannot enumerate accounts. Tokens only ever leave via mail.
import { accountsEnabled, MagicLinkStore, SessionStore, sessionCookie, validEmail, normalizeEmail } from "./auth.mjs";
import { waitlistEnabled, Waitlist, WAITLIST_FIELDS } from "./waitlist.mjs";
import { Mailer } from "./mail.mjs";

export function createOpsRoutes({ env = process.env, mailer = new Mailer({ env }),
  magic = new MagicLinkStore(), sessions = new SessionStore(),
  waitlist = new Waitlist(), siteUrl = env.WINKIT_SITE_URL || "https://winkit.live" } = {}) {
  // A malformed %-escape in the cookie must answer 401, never throw.
  const sessionIdFrom = (headers) => {
    const m = String(headers?.cookie || "").match(/winkit_session=([^;]+)/);
    if (!m) return null;
    try { return decodeURIComponent(m[1]); } catch { return null; }
  };
  return async function opsRoute(method, pathname, body = {}, headers = {}) {
    if (pathname === "/waitlist" && (method === "POST" || method === "DELETE")) {
      if (!waitlistEnabled(env)) return { status: 503, body: { error: "waitlist not enabled" } };
      if (!body || typeof body !== "object" || Array.isArray(body))
        return { status: 400, body: { error: "invalid body" } };
      if (method === "DELETE") {
        if (Object.keys(body).some((k) => !["email", "token"].includes(k)))
          return { status: 400, body: { error: "unknown field" } };
        const r = waitlist.deleteEntry(body);
        return r.ok ? { status: 200, body: { ok: true, deleted: true } }
          : { status: r.error === "storage unavailable" ? 503 : 403, body: { error: r.error } };
      }
      if (Object.keys(body).some((k) => !WAITLIST_FIELDS.includes(k)))
        return { status: 400, body: { error: "unknown field" } };
      // x-winkit-remote is set by the daemon from the socket (overwrites
      // any client-supplied value); limiter key only, never stored.
      const r = waitlist.join(body, String(headers?.["x-winkit-remote"] || "unknown"));
      return r.ok ? { status: 200, body: { ok: true, duplicate: r.duplicate,
          ...(r.deletionToken ? { deletionToken: r.deletionToken } : {}) } }
        : { status: r.error === "rate limited" ? 429 : r.error === "storage unavailable" ? 503 : 400, body: { error: r.error } };
    }
    if (pathname === "/account/magic-link" && method === "POST") {
      if (!accountsEnabled(env)) return { status: 503, body: { error: "accounts not enabled" } };
      if (validEmail(body.email)) {
        const token = magic.issue(body.email); // null when rate-limited
        if (token) {
          let delivered = false;
          try {
            const r = await mailer.send({ to: normalizeEmail(body.email), subject: "Your Winkit sign-in link",
              text: `Sign in: ${siteUrl}/account/verify?token=${token}\nExpires in 15 minutes. If you did not request this, ignore it.` });
            delivered = Boolean(r && r.delivered);
          } catch { delivered = false; }
          // A link that never reached the inbox must not stay verifiable
          // (its body/token is not stored anywhere for later delivery).
          if (!delivered) magic.revoke(token);
        }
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
      const id = sessionIdFrom(headers);
      const rec = id && sessions.lookup(id);
      return rec ? { status: 200, body: { ok: true, email: rec.email } }
        : { status: 401, body: { error: "not signed in" } };
    }
    if (pathname === "/account/signout" && method === "POST") {
      const id = sessionIdFrom(headers);
      if (id) sessions.revoke(id);
      return { status: 200, body: { ok: true },
        headers: { "set-cookie": "winkit_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0" } };
    }
    return null;
  };
}
