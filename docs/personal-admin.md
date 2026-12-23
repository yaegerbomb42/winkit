# Personal admin

Winkit is James's personal agent first: one admin account, his providers,
his compute, long-running autonomous work through the website.

## Surface

- `/admin/` — login, provider key entry, detached runs, 24/7 persistent runs.
- Daemon API under `/winkit/admin/*` (same origin) or `api.winkit.live/admin/*`.

## Seed the account (email never committed)

Set on the daemon (VPS runner `.env`, mode 600 — deploy pins these from
GitHub production secrets when present):

- `WINKIT_ADMIN_EMAIL` — the admin email.
- `WINKIT_ADMIN_PASSWORD_HASH` — preferred. scrypt hash, same format as
  `scripts/seed-admin.mjs`. Generate locally, never commit the password.
- or `WINKIT_ADMIN_SETUP_TOKEN` (>=16 chars) — first-run setup at `/admin/`
  asks for email + chosen password + this token, once.
- `WINKIT_ADMIN_PASSWORD` — plaintext seed alternative; hashed on boot,
  never stored or logged. Prefer the hash.

The record lands in `~/.winkit/auth.json` (0600, role admin, tier paid,
computeMode vps), shared with the Next auth routes and `seed:admin`.
Login mints a daemon session (scope admin, unbound = host operator),
HttpOnly cookie, rate-limited, scrypt-verified with timing equalization.

## Providers

Verified defaults prefilled, LiteLLM Pool first
(`https://litellm.winkit.live/v1`, model `pool`), then Groq, Mistral,
NVIDIA, OpenRouter, Gemini, Z.AI, SiliconFlow, Cloudflare (account id),
Bedrock, Crusoe, Radium. Paste each key once at `/admin/`; validation hits
the provider `/models` endpoint, the profile lands in `providers.json`
(no secret) and the key only in the encrypted vault (`vault.enc`).
Muse-vault keys cannot transfer — one-time entry per provider is the design.
Base URLs are pinned to canonical provider hosts.

## Runs

- Detached task: `POST /admin/runs` -> 202 runId, trajectory/journal/replay
  via the existing `/runs/:id/*` routes, receipt in run output.
- 24/7 persistent: `POST /admin/persistent/start` with objective +
  budget (durationMs up to 24h, or untilDone with chain/token/cost bound)
  + optional alwaysOn. Chained trajectories, checkpoints in the journal,
  daemon restart resumes, pause/resume/stop at `/admin/persistent/*`.
- Runs execute on the runner (VPS) or paired daemon compute; closing the
  tab changes nothing. Verified output or UNCERTAIN, never fake done.
