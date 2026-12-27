# Winkit — start here (agents)

This repo is the Winkit site plus its backends, in one tree:

| Part | Path | What it is |
|---|---|---|
| Static site (primary) | `index.html`, `assets/`, `apps/winkit/` | Static site + Winkit Pages export, served at https://winkit.live (the old yaegerbomb42.github.io mirror 404s since the repo rename — do not link it) |
| Backend (VPS source of truth) | `server/winkit/` | The Winkit daemon — deployed to the Oracle VPS. (The former `server/yaeger-api/` backend was removed 2026-12-19, dead on the VPS and unused; git history preserves it — restore with `git checkout <pre-removal-sha> -- server/yaeger-api`.) |
| Ops | `ops/` | **Read `ops/AGENTS.md` before any VPS/deploy work.** Service registry, deploy/doctor scripts, dated inventory |

## Hard rules

1. **Never commit secrets.** No `.env`, keys, tokens, or `*.bak.*` files. Check `git status` / staged diff before every commit. Server `.env` files live only on the VPS (mode `600`). `node ops/scripts/audit-env.mjs` runs a secret tripwire over the tree — run it before pushing if unsure.
2. **Never recreate the sslip.io host in the Nginx Proxy Manager UI.** Its routing is a hand-written config (`55.conf`, see `ops/inventory.md`) — recreating it in the UI wipes the manual locations. The winkit.live hosts (`60.conf`, `61.conf`, sources in `ops/proxy/`) are file-managed the same way.
3. **Winkit has two homes.** `apps/winkit/` on `main` is the Pages static export. The deployable daemon source is the `winkit-source` branch, mirrored at `server/winkit/`. Deploy via `ops/scripts/vps.mjs deploy winkit`.
4. **Deploy only through `ops/scripts/vps.mjs`** (or `make deploy-*`), which rsyncs `server/` sources and runs compose on the VPS. Do not hand-copy files over SSH.
5. Editing `apps/winkit` web code? That app carries its own agent rules — read `apps/winkit/AGENTS.md` (Next.js version warnings) before writing code there.

## Quick commands

```bash
make doctor            # live health of every service (HTTPS + SSH + TLS)
make status            # docker ps on the VPS via ssh alias `yaeger-vps`
make inventory         # read-only VPS inventory probe
make deploy-winkit     # deploy winkit daemon (branch flow)
make logs S=winkit    # last 100 log lines of a service
make check             # offline repo checks (app audit, env+secrets, storage scan)
```

Repo tooling (offline, no VPS needed): `node ops/scripts/repo.mjs help` —
`list | check | storage`, plus passthrough to every `vps.mjs` command.
Persistence map: `ops/STORAGE-MAP.md`.

First time on a new machine: add the SSH alias from `ops/ssh-config.snippet` to `~/.ssh/config`, then `ssh yaeger-vps` must work password-free.

Key docs: `ops/README.md` (humans + architecture), `ops/AGENTS.md` (agent runbook), `ops/inventory.md` (dated snapshot — `make doctor` is the live truth), `ops/services.json` (machine-readable registry), `README.md` (site notes).

## Keep token use low

- One job per session. After a PR or deploy, write a short handoff (branch, state, what failed and why, next steps) and start a new session.
- Search `server/winkit/public/winkit.mjs` with long lines dropped: `grep -n ... | awk 'length<300'`. One embedded line is over 300 KB.
- Print only failures and totals from test runs; group steps into one command.
- Never skip the tests or the security checks to save tokens.
