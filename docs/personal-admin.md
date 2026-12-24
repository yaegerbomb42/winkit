# Personal admin

Winkit is James's personal agent first: one admin account, his providers,
his compute, long-running autonomous work through the website.

## Surface

- `/admin/` — login, provider key entry, detached runs, 24/7 persistent runs.
- Daemon API under `/winkit/admin/*` (same origin) or `api.winkit.live/admin/*`.

## Seed the account — exact steps (James)

1. GitHub repo → Settings → Environments → **production** → add secrets:
   - `WINKIT_ADMIN_EMAIL` — your admin email (never committed).
   - `WINKIT_ADMIN_SETUP_TOKEN` — any long random string (>=16 chars) you
     invent; you paste it once at first setup, then it is useless.
   - (Alternative: `WINKIT_ADMIN_PASSWORD_HASH` instead of the token —
     scrypt hash from `scripts/seed-admin.mjs`; account seeds on boot.)
2. Merge to main (or re-run the deploy workflow). Deploy pins the
   secrets into the VPS runner env (mode 600); values are never printed.
3. Open https://winkit.live/admin/ — first run asks for the seeded
   email, a password you choose, and the setup token, once. That
   creates the account and logs you in.
4. Paste your keys (next section), then start a detached or 24/7 run.

The record lands in `~/.winkit/auth.json` (0600, role admin, tier paid,
computeMode vps), shared with the Next auth routes and `seed:admin`.
Login mints a daemon session (scope admin, unbound = host operator),
HttpOnly cookie, rate-limited, scrypt-verified with timing equalization.
Rotating the password revokes existing admin sessions immediately.

## Providers — all 13, one paste

In `/admin/`, paste one .env block; every recognized key is validated
against its provider, then stored only in the encrypted vault
(`vault.enc`). Profiles land in `providers.json` (no secret). Per-row
results are honest: a rejected key saves nothing for that provider.

```
LITELLM_API_KEY=...        # LiteLLM Pool, default route (model pool)
GROQ_API_KEY=...
MISTRAL_API_KEY=...
NVIDIA_API_KEY=...
OPENROUTER_API_KEY=...
GEMINI_API_KEY=...         # GOOGLE_API_KEY also accepted
ZAI_API_KEY=...
SILICONFLOW_API_KEY=...
CLOUDFLARE_API_TOKEN=...
CLOUDFLARE_ACCOUNT_ID=...
BEDROCK_API_KEY=...
CRUSOE_API_KEY=...
RADIUM_API_KEY=...
NEWSAPI_API_KEY=...        # headlines connector, NOT a chat model
```

Pool-only shortcut: paste just `LITELLM_API_KEY=...` — that alone
powers chats/runs through the pool. Add the rest whenever.

Defaults (base URL + model) are prefilled and pinned to canonical
provider hosts: LiteLLM Pool (`https://litellm.winkit.live/v1`, model
`pool`) first, then Groq, Mistral, NVIDIA, OpenRouter, Gemini, Z.AI,
SiliconFlow, Cloudflare, Bedrock, Crusoe, Radium. Single-key entry per
provider still works below the bulk paste. NewsAPI validates via
top-headlines with the key in the `X-Api-Key` header (never in a URL)
and is stored as a vault connector, clearly marked not-a-chat-model.
Muse-vault keys cannot transfer — this one-time paste is the design.
One working key per provider; no pooling/rotation.

## Runs

- Detached task: `POST /admin/runs` -> 202 runId, trajectory/journal/replay
  via the existing `/runs/:id/*` routes, receipt in run output.
- 24/7 persistent: `POST /admin/persistent/start` with objective +
  budget (durationMs up to 24h, or untilDone with chain/token/cost bound)
  + optional alwaysOn. Chained trajectories, checkpoints in the journal,
  daemon restart resumes, pause/resume/stop at `/admin/persistent/*`.
- Runs execute on the runner (VPS) or paired daemon compute; closing the
  tab changes nothing. Verified output or UNCERTAIN, never fake done.

## Set up providers and keys (agent-assisted onboarding)

Preferred path — secure daemon import, agent never sees values:

1. Add one bootstrap key first (Gemini or OpenRouter; both have free
   tiers), or just the LiteLLM pool key for admin.
2. Upload a keys file (`.env`/JSON/CSV/txt, duplicates and multiple
   keys per provider fine) or paste in the "Set up providers and
   keys" card. Upload goes direct to the daemon
   (`POST /providers/import-upload`, admin: `/admin/providers/import-upload`),
   returns a masked preview + `uploadId`; the agent then calls
   `import_provider_file(uploadId)` (or the UI posts
   `.../import-upload/:id/import`). Temp file is securely deleted
   after import; nothing is saved in chat/trajectory/journal.
3. Every key is validated. One active key per provider (first
   valid); extras are inactive vault backups — no rotation/pooling
   to evade rate limits. A backup is promoted only when the active
   key is revoked/invalid (401/403), with a journal note. Identical
   keys dedupe; ambiguous bare `sk-` keys come back as a masked
   question, never guessed. Report is grouped/masked
   (active/backup/invalid per provider); admin settings show backup
   counts.

Fallbacks: keys pasted into chat are intercepted before model
context/journal and imported daemon-side (masked placeholders in the
trajectory). Opt-in "agent setup from paste"
(`agentKeyImportConsent: true` on the run request, per import) lets
the agent see the paste and call `add_provider_key` /
`import_provider_keys`; consent is journaled masked and
journal/trajectory/logs still redact values. Default for future
users stays the secure path. Account owner is always derived from
the session/workspace, never the request body; imports are
rate-limited per account and audited masked
(`provider-import-audit.jsonl`).

"Use server LiteLLM pool" (admin button / agent tool
`configure_server_pool()` / `POST /admin/providers/server-pool`):
daemon reads the pool key from its own server env
(`LITELLM_API_KEY`/`LITELLM_MASTER_KEY`/`WINKIT_LITELLM_API_KEY`/
`LITELLM_POOL_API_KEY`) or `~/litellm.env`, vaults it to the admin
account, validates, masked report naming only the source. Key
never shown in chat/trajectory. If absent, honest note — set it
in the runner env or paste once in admin.

Owner recovery (2026-12-24): signed-in admin can reveal the pool
key in dashboard Provider settings ("Reveal pool key", confirm +
`POST /admin/providers/server-pool/reveal`, rate-limited 5/10min,
`Cache-Control: no-store`, audit line in
`provider-import-audit.jsonl` records source/time only, never the
value; agent tools cannot call it). Source order: daemon env
(names above) -> `~/litellm.env`/`~/.env` -> admin vault active
`litellm-pool` key. Endpoint `https://litellm.winkit.live/v1`,
model `pool`. The same key logs into the LiteLLM dashboard at
`https://litellm.winkit.live/ui/` (username `admin`, password =
master key) if it is the master key; there James can mint virtual
keys. Rotating the master key itself happens on the VPS (pool
container env/config is VPS-only, manual deploy, not in this repo
or GitHub secrets): set new `LITELLM_MASTER_KEY` for the
`litellm-pool` container and `LITELLM_API_KEY` in the runner env,
restart both, verify `GET /health/liveliness` + authenticated
`GET /v1/models`.

Normal login: admin session is a normal dashboard session with
`role:"admin"` (`GET /auth/me`). Dashboard settings use
`GET /providers/settings`, `POST /providers/settings/configure`,
`POST /providers/import(-upload)`, `POST /providers/server-pool`.
The `/admin` page is legacy and redirects to dashboard settings
once the dashboard UI lands.
