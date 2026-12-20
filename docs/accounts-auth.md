# Accounts, auth, waitlist — design (stub shipped, disabled)
Status 2026-12-19: no accounts in product; keys browser-local; waitlist local-only.
## Principles
Passwordless magic-link (no password storage), hashed single-use expiring tokens,
HttpOnly Secure SameSite session cookie, BYO keys never leave browser/daemon
unless user explicitly opts into hosted custody (separate consent + encryption).
## Flow
POST /auth/link {email} -> mail provider sends link -> GET /auth/consume?token
-> session cookie -> account {email, tier, createdAt}. Rate-limit per email/IP,
generic responses (no account enumeration), audit log without tokens.
## Waitlist server capture
POST /waitlist {email,tier,utmSource}: validate, dedupe, rate-limit, append
JSONL (email/tier/time/source only). Double opt-in before marketing mail.
Export/delete endpoints admin-only. Stub: daemon/ops/waitlist.mjs.
## Enable checklist
WINKIT_ACCOUNTS=on + WINKIT_WAITLIST=on, mail provider (SPF/DKIM on winkit.live),
privacy/terms/AUP published (legal/), deletion flow, backups, abuse controls.
Stub code: server/winkit/daemon/ops/{auth,waitlist,status}.mjs + tests.
