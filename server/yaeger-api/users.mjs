/* Neutral user store for the auth bridge and admin user listing.
 *
 * Users are demo-grade profiles keyed by uid in `state.users`; there are no
 * passwords here (register/login just create-or-reuse a profile and mint a
 * signed bridge token in server.mjs). Minting is capped so unauthenticated
 * register calls cannot grow the state file without bound.
 */
import crypto from "node:crypto";

export const MAX_USERS = 5000;

function ensureUsers(state) {
  if (!state.users || typeof state.users !== "object" || Array.isArray(state.users)) {
    state.users = {};
  }
  return state.users;
}

/** Existing user by uid, or null. Never creates. */
export function findUser(state, uid) {
  if (!uid) return null;
  return ensureUsers(state)[uid] || null;
}

/**
 * Create-or-reuse a user by uid, then by email. Returns null when a brand
 * new user would exceed MAX_USERS (callers answer 503); existing users are
 * always returned.
 */
export function getOrCreateUser(state, { email, username, uid } = {}) {
  const users = ensureUsers(state);
  const cleanEmail = String(email || "").trim().toLowerCase();
  if (uid && users[uid]) return users[uid];
  if (cleanEmail) {
    const byEmail = Object.values(users).find(
      (u) => (u.email || "").toLowerCase() === cleanEmail,
    );
    if (byEmail) return byEmail;
  }
  if (Object.keys(users).length >= MAX_USERS) return null;

  const newUid = uid || `user_${crypto.randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  const user = {
    uid: newUid,
    email: cleanEmail || `${newUid}@yaeger.local`,
    username: String(username || (cleanEmail ? cleanEmail.split("@")[0] : `user_${newUid.slice(-4)}`)),
    is_admin: 0,
    online_status: "online",
    last_seen: now,
    created_at: now,
  };
  users[newUid] = user;
  return user;
}
