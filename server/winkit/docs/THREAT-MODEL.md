# Winkit threat model

Date: 2026-12-18. Scope: `server/winkit/` — the Next.js app server, the host
daemon (`public/winkit.mjs`), the in-VM agent environment (`vm/`), and the
hosted-VPS proxy path. This document records assets, trust boundaries,
attacker models, mitigations present, and mitigations missing. Findings from
the 2026-12-18 security lane are marked **[fixed]** or **[documented]**.

## Assets

| Asset | Where it lives | Why it matters |
| --- | --- | --- |
| Provider API keys | Host vault (`~/.winkit/vault.enc`, AES-256-GCM, key in `vault.key` 0600 or `WINKIT_VAULT_KEY`) | Direct spend / account abuse |
| Connector credentials (GitHub, Google OAuth refresh bundle, Slack, Linear, Notion, Vercel, IMAP/CalDAV passwords, Telegram bot) | Host vault, injected only by the secret proxy / connector action API | Mail, calendar, drive, repos, chat identity |
| Account passwords + sessions | scrypt hashes; session tokens stored as SHA-256, cookie HMAC-signed, HttpOnly | Hosted multi-account isolation |
| Daemon session / operator / proxy tokens | Digests in `sessions.json` (0600); operator token file 0600; per-workspace proxy token in the run dir (0400) | Full daemon control / credentialed proxy use |
| Workspace files + home (incl. Chromium profile with logins) | Bind mounts into the VM | User data, browser sessions |
| Host filesystem outside mounts, Docker daemon | Host only | Total compromise if reached |
| Approval integrity | Human decisions on send/delete/merge | The difference between "agent drafts" and "agent acts as you" |
| Compute / spend | Local machine, VPS slots, provider quota | DoS / bill shock |

## Trust boundaries

1. **Browser ↔ app server.** Cookie session auth; `resolveOwner` gates
   owner-scoped stores; cross-site POSTs blocked by Origin check +
   SameSite=Lax; login rate-limited; signup off unless `ALLOW_SIGNUP`.
   Single-user local mode (no accounts, or `WINKIT_REQUIRE_LOGIN=0`) treats
   any caller that can reach the app server as the owner — bind it to
   loopback or put accounts on it.
2. **Browser ↔ daemon.** Host/Origin allowlists (DNS-rebinding defense),
   pairing codes (2 min TTL, single use, revoked after 5 failures), scoped
   session tokens (optional workspace namespace), 30 s single-use VNC
   tickets. Cross-site daemon cookies use SameSite=None; Secure; Partitioned.
3. **App server ↔ hosted daemon (VPS).** Admin-only `canUseVps`; path
   allowlist (`src/lib/vps-proxy.ts`), workspace namespace forced from the
   account, foreign workspace ids in query/body rejected, operator token
   injected server-side only.
4. **VM agent ↔ host daemon.** The agent is **untrusted**: it runs model
   output and tool calls, reads untrusted web/repo content (prompt
   injection), and has passwordless sudo inside the container. The
   container is hardened (cap-drop ALL, no-new-privileges, seccomp deny
   list, read-only rootfs, pids/memory/cpu clamps, unprivileged uid), but
   everything bind-mounted rw — `/workspace`, `/home/winkit`, `/run/winkit`
   — is agent-writable by design.
5. **VM agent ↔ credentialed services.** Only through the host secret proxy:
   fixed upstream origins, method/path allowlists, blocked credential-minting
   paths, manual redirects, proxy-token auth. Raw keys never enter the VM.
6. **External channels ↔ daemon.** Telegram (owner chat/user allowlist),
   Slack webhook (HMAC signature + 5 min replay window, retry dedupe).
   Anyone who can post in a connected Slack workspace can dispatch runs —
   channel membership is agent access.
7. **Catalog / MCP supply chain.** Registry entries are trust-tiered;
   installs are digest-pinned (npm sha512 / PyPI wheel sha256, no sdist),
   `--ignore-scripts`, command allowlist, remote URLs SSRF-checked, tool
   schema drift hashing. Installed MCP servers still run code inside the VM
   boundary — treat install as granting VM-level code execution.

## Attacker models

- **A1 Prompt-injected / malicious agent** (untrusted content steers the
  model): wants credentialed sends/deletes, secret exfiltration, host escape.
- **A2 Malicious website** in the user's browser: wants to reach the local
  daemon/app (CSRF, DNS rebinding, PNA).
- **A3 Network attacker** on LAN / internet-facing deployment: wants auth
  bypass, pairing brute force, SSRF into metadata/private ranges.
- **A4 Malicious or curious tenant** on a hosted multi-account deployment:
  wants another tenant's workspace, profiles, or VPS compute.
- **A5 Supply-chain attacker**: malicious MCP catalog entry, npm/PyPI
  package, or provider endpoint (redirect/DNS games).
- **A6 Local unprivileged process/user** on the host: wants vault, tokens,
  session files. (Same-OS-user processes are out of scope: they own the
  files by definition.)

## Findings (2026-12-18 lane)

### HIGH — approval gate was forgeable from inside the VM **[fixed]**

Approval records, `hitl.lock`, and `hitl.mode` live on the rw `/run/winkit`
bind mount, and the pretool hook runs as the same uid as the agent (which
also has sudo). A prompt-injected agent could write `hitl.mode=never`,
delete the takeover lock, forge an `approved` record, or skip the hook
entirely and call `/connectors/action` / direct secret-proxy routes with the
readable proxy token — executing email send/delete, calendar/drive delete,
issue/PR create/merge, and Slack post with vault credentials and no human
involvement. The hook is a guardrail against model mistakes, not a security
boundary.

Fix: host-side approval gate in the daemon. Approvals resolved through the
daemon (authenticated UI or Telegram) mint a one-time, action-scoped grant
in daemon memory (15 min TTL); the secret proxy consumes one matching grant
before dispatching a gated connector action or direct send/delete/merge
route. HITL mode is tracked in daemon memory (seeded once from disk, then
changed only via the authenticated `/hitl/mode` route), so VM-side file
edits cannot switch the gate off. Forged approval files mint nothing.
`WINKIT_APPROVAL_GATE=off` is the operator escape hatch (e.g.
authority-profile yolo setups that intentionally allow sends without
asking). Residuals: a `hitl.mode=never` planted before the daemon first
reads it (previous run, daemon restart) is still honored at seed time;
non-connector high-stakes actions inside the VM (payments in the browser,
publishing via arbitrary sites) remain hook-only; git push through the
proxy is intentionally ungated (core workflow) — the GitHub token's scope
is the blast radius, so use fine-grained, repo-scoped tokens.

### MEDIUM — saved provider secret could be probed to an arbitrary host **[fixed]**

`POST /api/providers/probe` mixed `profileId` (vaulted secret) with a
caller-supplied `baseUrl`/`authScheme`, so any same-origin caller (XSS,
malicious page content with API access, local-mode caller) could exfiltrate
a saved key to an attacker endpoint, including as a query parameter. Fix:
when the secret comes from a profile, destination/protocol/auth scheme are
pinned to that profile; caller overrides are ignored.

### MEDIUM — DNS-rebinding TOCTOU in provider probing **[documented]**

`checkProbeUrlResolved` resolves and classifies addresses, but the
subsequent `fetch` re-resolves by hostname; a hostile authoritative server
can answer public for the check and private for the fetch (hosted mode
impact: SSRF to private ranges; metadata/link-local literal and resolved
forms are blocked, redirects are manual). Closing this needs connection
pinning with SNI/Host preservation (custom undici dispatcher), which is a
larger change; hosted deployments should also egress-filter private ranges
at the network layer. The same pattern applies to catalog remote MCP URLs
(static check only) and Ollama discovery.

### LOW — login lockout / rate-limit keying **[documented]**

Login limiting is keyed `clientIp|email`; without `WINKIT_TRUSTED_PROXY`
configured, `clientIp` is the constant `direct`, so 10 failed attempts lock
that email for everyone for 15 minutes (victim lockout DoS) and distributed
guessing is only bounded per email. Set `WINKIT_TRUSTED_PROXY` behind a
reverse proxy so buckets are per real client. There is no MFA, password
reset flow, or breached-password check; session TTL is 30 days with no
idle timeout or device list (revocation exists server-side).

### LOW — unauthenticated catalog search amplification **[documented]**

`GET /api/catalog?q=` is unauthenticated and each query triggers a live
registry search (8 s timeout, fixed upstream host, query is a search term
only — no SSRF). It is an egress/CPU amplification surface on hosted
deployments; the refresh endpoint is auth-gated and cooled down, search is
not cached or rate-limited.

### LOW — miscellaneous **[documented]**

- VNC password is 8 chars behind DES (protocol-inherent); protection is the
  single-use ticket + daemon auth, not the password. Keep VNC ports
  loopback-only (they are published on 127.0.0.1).
- VPS proxy buffers request bodies unbounded in the app server (daemon caps
  at 512 MB); caller is admin-only, so this is self-DoS, not tenant DoS.
- Notion/Linear/Vercel/BrowserUse proxy mutations are not approval-gated;
  credential scope is the control. Linear GraphQL and Notion page writes can
  still act as the user.
- Calendar event creation with guest notification via direct gcal proxy is
  not gated (connector-action path is classified by the hook; direct route
  is not), unlike calendar delete.
- Slack: no per-user allowlist; any workspace member who can invoke the
  command/mention can start runs in the mapped workspace.
- `loginRequired` auto mode fails open if the account count query throws
  (availability choice for local installs; hosted deployments should set
  `WINKIT_REQUIRE_LOGIN=1` and `WINKIT_HOSTED=1` explicitly).
- Dependency audit: `npm audit` endpoint is blocked by this environment's
  egress policy; OSV batch query over the lockfile (531 packages) found one
  advisory — esbuild 0.18.20 (dev-only, via drizzle-kit) — fixed by
  override to 0.25.12 plus patch upgrades (drizzle-orm 0.45.4, drizzle-kit
  0.31.11, pg 8.23.1, postcss 8.5.35). Remaining outdated majors (next
  16.5, react 19.3, eslint 10, typescript 7, dotenv 18, tailwind 4.3) are
  documented, not taken in this lane.

## Mitigations present (verified in code)

- Auth: scrypt (N=2^15) + per-user salt, timing-safe verify, dummy-hash
  timing equalization, hashed session tokens, HMAC-signed HttpOnly cookies,
  signup gate, login/register rate limits, owner-scoped stores with
  namespace pinning for non-admin tenants, host-operator-only surfaces.
- SSRF: probe URL checks (scheme, credentials-in-URL, metadata hosts incl.
  trailing-dot and IPv4-mapped/NAT64/link-local IPv6 forms, hosted-mode
  private/loopback denial, resolved-address classification, mixed
  public/private rejection, HTTPS required for public hosts, manual
  redirects everywhere secrets are attached).
- Secret handling: AES-256-GCM vault, 0600 files / 0700 dirs, atomic
  private writes, symlink refusal on private dirs and VNC password,
  fingerprints only in API responses, redaction in approval/journal/audit
  payloads, service env names stripped from agent env and MCP configs.
- Daemon: Host/Origin allowlists, pairing limits, scoped sessions,
  constant-time token comparison, body size caps, preview proxy limited to
  detected in-VM ports of the caller's own workspace.
- VM: container hardening above, compute dual-ceiling clamps, checkpoint
  rollback without `git clean`, approval hook fails closed for mutating
  tools, destructive-command deny list.

## Missing / recommended next

1. Connection-pinned fetching for probe/catalog remote URLs (TOCTOU above),
   or documented egress filtering requirement for hosted mode.
2. Approval grants bound to the specific payload (recipient/repo), not just
   the action class; extend gating to Notion/Linear/Vercel mutations and
   gcal guest-notifying creates.
3. Per-user allowlist for Slack dispatch; MFA + shorter/idle session TTL
   for hosted accounts; catalog search caching/rate limit.
4. Run the pretool hook (and approval file ownership) as a different uid
   than the agent, or drop agent sudo, so in-VM guardrails become a real
   boundary for non-connector actions.
5. `npm audit` in CI (where the endpoint is reachable) instead of ad-hoc
   OSV queries; take the documented major upgrades on their own lane.
