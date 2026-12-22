# OAuth device flows (connect without pasting a token) — GitHub + Google

Status: implemented server-side, **not live until James registers the OAuth
app and sets one env var** (see "Needs James"). Until then both endpoints
return an honest `501 oauth_not_configured` naming the missing var and the
paste-a-token fallback — no fake connection states.

## How it works

RFC 8628 device authorization grant against GitHub:

1. Client calls `POST /api/oauth/github/start` (authenticated session;
   optional `{ "scopes": [...] }`, default `["read:user"]`).
2. Server posts `client_id` + scope to
   `https://github.com/login/device/code` and returns
   `{ userCode, verificationUri, verificationUriComplete, deviceCode,
   expiresInSec, intervalSec, scopes }`.
3. UI shows the user code and links to the verification URI (normally
   `https://github.com/login/device`). The user approves on GitHub.
   `deviceCode` stays in client memory only — short-lived, treat as a
   secret, never log or persist it.
4. Client polls `POST /api/oauth/github/poll` with
   `{ deviceCode, intervalSec }`, waiting `intervalSec` between polls.
   Server makes exactly one upstream poll per request
   (`POST https://github.com/login/oauth/access_token`,
   `grant_type=urn:ietf:params:oauth:grant-type:device_code`):
   - `200 {status:"pending"}` — keep polling at the same interval.
   - `200 {status:"slow_down", intervalSec}` — adopt the larger interval
     (RFC 8628: +5s) and keep polling.
   - `200 {status:"authorized", accessToken, tokenType, scopes}` — done.
     The token is returned once, to the authenticated session that started
     the flow, with `cache-control: no-store`. The client stores it the
     same way it stores other provider keys (browser/vault). It is never
     persisted server-side in plaintext and never logged.
   - `410 expired` / `403 denied` / `400 incorrect_device_code` — terminal;
     start over.
   - `501 oauth_not_configured` / `502` upstream errors — honest failure
     with a paste-a-token fallback.

Code: `server/winkit/src/lib/server/oauth-device.ts` (byte-identical mirror
in `apps/winkit/`), routes under `src/app/api/oauth/github/{start,poll}/`
in both trees, tests in `server/winkit/tests/oauth-device.test.mjs`
(mocked upstream; no live GitHub calls in tests).

## Security properties

- Client id only from `WINKIT_GITHUB_OAUTH_CLIENT_ID`; never hardcoded.
  Device flow needs no client secret.
- Scope allowlist in code: `read:user`, `user:email`, `read:org`,
  Broader scopes (`repo`, `workflow`, `admin:*`,
  `delete_repo`, …) are rejected before any upstream call, and a token
  granted broader scopes than the allowlist is discarded, not returned.
- Session-authenticated via the existing `resolveOwner` convention
  (including cross-site POST blocking and the local single-user rule).
- Per-owner rate limits: 10 starts and 240 polls per 15 minutes (a legit
  flow polls every ≥5s for ≤15 min).
- Upstream calls: fixed `github.com` URLs only, 10s timeout, 64 KiB
  streaming body cap, verification URIs must be `https://github.com/...`.
- Upstream error text is never echoed (it is untrusted and could contain
  credential-shaped strings); errors carry a stable code + generic copy.
  The access token never appears in any error result.
- Polling loop helper (`pollGitHubDeviceFlow`, for non-HTTP callers) is
  bounded by the code's expiry and a hard cap of 200 polls.

## Needs James (one-time, ~2 minutes)

1. GitHub → Settings → Developer settings → OAuth Apps → New OAuth App.
   Homepage URL: `https://winkit.live`. Authorization callback URL is
   unused by device flow; set it to `https://winkit.live`.
2. Tick **Enable Device Flow** on the app and save.
3. Copy the **Client ID** (not a client secret — none is needed) into the
   server environment as `WINKIT_GITHUB_OAUTH_CLIENT_ID` and restart /
   redeploy the daemon through the normal ops path.
4. Verify: `POST /api/oauth/github/start` returns a user code instead of
   501, and approving at github.com/login/device yields an authorized
   poll. This live proof has **not** been done yet — it is blocked on
   steps 1–3, and no claim is made that it works against real GitHub
   until then. The protocol branches are covered by mocked-upstream tests.

## Honest limits

- **Copilot is not claimed.** This issues a GitHub OAuth token for the
  requested scopes. Copilot chat additionally needs Copilot's own token
  exchange and an eligible Copilot subscription on the user's account;
  that exchange is a separate slice and is not implemented here.
- **Google: implemented, inert until configured (Step 52).** Real
  RFC 8628 limited-input flow: `POST /api/oauth/google/start|poll`
  against `oauth2.googleapis.com/device/code` + `/token`, identity
  scopes only (`openid email` default, `profile` optional; Gmail/Drive
  scopes refused in code), owner-bound device codes, granted-scope
  ceiling (broader grant discards tokens). `POST
  /api/oauth/google/refresh` (invalid_grant → honest 401
  reauth_required) and `/revoke` included. Needs James: Google Cloud
  console → OAuth client type **"TVs and Limited Input devices"** →
  set `WINKIT_GOOGLE_OAUTH_CLIENT_ID` +
  `WINKIT_GOOGLE_OAUTH_CLIENT_SECRET` server-side (secret never logged/
  returned) → redeploy → live-verify start/poll/refresh/revoke. Until
  then all four endpoints 501 with paste-a-token fallback. Mocked-
  upstream tests only; no live Google claim yet.
- **Copilot: no public third-party device flow.** Copilot chat needs a
  GitHub token plus Copilot's own token exchange + eligible
  subscription; not implemented, not claimed.
- **No UI wiring in this slice.** The provider picker's OAuth notes still
  say "paste the token"; wiring a "Connect with GitHub" button to these
  endpoints is the follow-up once the client id exists (wiring it before
  then would ship a button that only ever 501s).
- One token per user, used as that user's own credential — no pooling or
  rotation, same rule as pasted keys.

## Rollback

Unset `WINKIT_GITHUB_OAUTH_CLIENT_ID` (and restart): both endpoints return
501 and the paste-a-token path is untouched. Code rollback is a plain
revert of this PR; there is no schema or stored state to migrate (the flow
is stateless server-side).
