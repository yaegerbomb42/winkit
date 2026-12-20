# Contributing to Winkit

Winkit is a 24/7 agent harness: one task, a deadline you set (10 minutes to
24 hours), one trajectory, one output — on a free provider key or your own
compute. Live at <https://winkit.live>. Contributions that make the stranger
path (landing → key → first run) shorter, the agent cheaper per task, or
the security posture stronger are the most valuable.

## Before you start

- **Security vulnerability?** Do not open a public issue or pull request.
  Report privately:
  <https://github.com/yaegerbomb42/winkit/security/advisories/new>
  (see [`SECURITY.md`](SECURITY.md)).
- **Bug or idea?** Open an issue first for anything large, so effort is not
  duplicated. First-run / clean-install bugs are especially welcome — use
  the bug template and redact keys, pairing codes, and tokens.
- Read [`AGENTS.md`](AGENTS.md) for the repo map and hard rules, and
  `ops/AGENTS.md` before any VPS/deploy work.

## Repo map

| Part | Path |
|---|---|
| Static site + landing | `index.html`, `assets/`, `apps/winkit/` |
| Daemon source | `server/winkit/` |
| Ops / deploy | `ops/` |
| Site guard tests | `tests/` |
| Launch / product docs | `docs/` |

## Making a change

1. Branch off `main`; open a pull request. **Never push to main** and never
   force-push.
2. Keep the change PR-sized: one slice, with tests. Bug fixes need a test
   that fails before the fix and passes after.
3. Run the gates that cover what you touched and report the counts in the
   PR description:
   - Daemon: `cd server/winkit && npm test`
   - Site / growth assets: `node tests/growth-assets.test.mjs` and the
     other suites in `tests/`
   - TypeScript, where touched: `npx tsc --noEmit` in `server/winkit/`
4. If you change mirrored code (`apps/winkit/` export vs `server/winkit/`
   source), keep the mirrors identical or say in the PR why not.

## House rules

- **No secrets, ever.** No `.env`, keys, tokens, or pairing codes in code,
  tests, issues, or PRs. Provider keys stay in the user's browser or on
  their own machine.
- **Measured claims only.** Numbers in copy, docs, or PRs must come from a
  measurement you can point to; label estimates as estimates and fixtures
  as fixtures. No superlatives you cannot back.
- **Honest free labels.** If a provider's free tier has no API usage or is
  a trial, say so — Winkit never presents a card-gated trial as free.
- **Honest uncertainty.** If an external action's outcome is unknown, the
  product says **UNCERTAIN** instead of guessing or duplicating it. Keep
  that behavior; do not add silent retries of non-idempotent actions.
- **One key per provider.** No key pooling or rotation to evade provider
  limits.
- UI is hand-built and quiet: dark-first, minimal, no neon. Generated
  images are exploration only; shipped artwork is hand-built SVG/PNG with
  its generator in-repo.

## What gets merged

Small, gated, honestly-labeled changes with a clear before/after. If a gate
is red for a pre-existing reason, say so in the PR and show the same failure
on clean `main` — do not hide it, and do not fix unrelated failures in the
same PR.
