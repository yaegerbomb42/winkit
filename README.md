# Winkit — get work done without staying to watch

One agent. Many models — yours.
Visible trajectory. Checkpoints.
Self-managed contexts, tools, MCP, connectors, skills.
No VM. Watching is optional.

![Winkit — give it a deadline, not a dial. One task, one trajectory, one output, 10m to 24h on free providers or your own compute.](assets/og-card.png)

[![winkit-ci](https://github.com/yaegerbomb42/winkit/actions/workflows/winkit-ci.yml/badge.svg)](https://github.com/yaegerbomb42/winkit/actions/workflows/winkit-ci.yml)
[![quality-ci](https://github.com/yaegerbomb42/winkit/actions/workflows/quality-ci.yml/badge.svg)](https://github.com/yaegerbomb42/winkit/actions/workflows/quality-ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Live: winkit.live](https://img.shields.io/badge/live-winkit.live-green.svg)](https://winkit.live)

## Try it now — nothing to install

1. Open **https://winkit.live**
2. Type one task. Pick how long it may run: 10 minutes, overnight, until done.
3. Connect a free model when asked (Gemini, OpenRouter `:free`, Groq, or
   local Ollama). Paste key → checked live → free models only. No account,
   no ads. Your key stays in your browser and goes only to the provider
   you pick.

Then walk away. Winkit checks in on your schedule, asks only before
consequential actions (destructive / external / send / spend), recovers
from stalls, and delivers verified output — or says **UNCERTAIN** instead
of inventing a result. Watching is optional, never required.

`https://winkit.live/` serves the Next app export in `apps/winkit`
(source in `server/winkit/src`). Root `index.html` is not that surface.
Deploy staging publishes the old root document at `/welcome/`.

## Hosted computer, and install on your own machine

Production health at `https://api.winkit.live/health` reports
`computer.enabled=true`, mode `persistent-admin`, `adminOnly=true`,
`isolation="container"`, and `vmAttach:false`. That hosted computer is an
admin-only container desktop, not a VM. Unauthenticated
`/computer/state` returns 401.

Install locally and the agent works on your hardware:

```bash
curl -fsSL https://raw.githubusercontent.com/yaegerbomb42/winkit/winkit-source/scripts/install.sh | bash
```

macOS / Linux, Node 22+ (git is only needed for the default clone path).
Installs under `~/.winkit`, no admin password; by default it also sets up
a local Ollama model and an optional computer-use VM (add `--no-ollama`
to skip those). Want to look before you leap? This changes nothing:

```bash
curl -fsSL https://raw.githubusercontent.com/yaegerbomb42/winkit/winkit-source/scripts/install.sh | bash -s -- --check
```

From a clone instead: `make winkit-local` (daemon `:7777` + web `:3000`).

![Winkit running: one task bar, the agent's computer screen beside it, live trajectory.](assets/screenshot-wide.png)

## What it is

Not another chat clone. A 24/7 agent harness with three jobs:

1. **Keep working without you** — deadline budget that reserves time to
   finish, stall detection, checkpoints, replay. Unknown outcome of an
   external action = **UNCERTAIN**, never a guess, never a duplicate.
2. **Use fewer tokens** — tool results sliced to the exact constraints,
   cache-aware context, separate cost ledgers (quota ≠ compute ≠ latency).
3. **Pick the right model per step** — across the free providers you
   enable, steered only by measured, verified outcomes.

## Proof — real numbers, honest labels

| Claim | Evidence | Status |
|---|---|---|
| Paired local computer | Mac daemon reports `vmAttach:true`; screen + pause/resume verified (`make paired-proof`, [docs](docs/PAIRED-VM-PROOF.md)) | ✅ proven on the dev Mac |
| Famous job | Paste a real GitHub repo → it runs → verified → you ask for a change. 5/5 real repos, 10/10 fixture kinds | ✅ proven |
| Replay / checkpoint | Every run journaled; crash resume without re-executing; replay reconstructs the run | ✅ proven |
| Cheap proof run | Real-key end-to-end proof (#630, Groq free tier, local daemon): completed in 3.3s, **92 input / 54 output tokens**, replay ok; earlier Mac proof 3,158 input tokens (was 19k-class before) | ✅ measured; tiny proof task, not a benchmark |
| Hosted computer | `api.winkit.live/health` reports `computer.enabled=true`, mode `persistent-admin`, `adminOnly=true`, `isolation="container"`, `vmAttach:false`. Admin-only container desktop, not a VM | ✅ live health; not a public VM screen |
| Strangers | 5-stranger unassisted test not run yet. You could be the first — issues welcome | ❌ not yet |

Synthetic benchmarks are labeled synthetic in-repo (e.g. 5.7× fewer tokens
at equal protected-evidence recall in the harness, not a live claim).
Honest limit: browser/local runs need your machine awake today.

Free labels are honest too: Mistral's free web tier includes no API
usage; Cerebras is a trial. The UI says so instead of pretending.

Pro continuity ($12/mo test price) is waitlist-only today — nothing is
charged, no checkout exists. On winkit.live, anonymous funnel counts
(random anonymous id + UTM slugs, no task text, keys, or email) are sent
to Winkit's own daemon only if you opt in (Dashboard → Analytics, default
off — nothing leaves your browser until you turn it on; even then the
daemon drops them unless the operator has enabled public metrics); no
third-party tracker. See the privacy policy.

## Structure

```
index.html          Old static landing. Production serves this document at /welcome/, not at /
apps/winkit/        Next app static export, served at winkit.live/ (alias /apps/winkit/)
server/winkit/      daemon source and Next app source (`src/`)
ops/                VPS ops runbook + deploy CLI (read ops/AGENTS.md first)
docs/               launch assets, testing, proof, linkcheck
tests/              site/UI guard tests
```

## Develop

- Site: `winkit.live/` is the `apps/winkit` export. Static marketing pages
  live in folders such as `start/`, `about/`, and `pricing/`. Root
  `index.html` is the old landing served at `/welcome/`. Run UI tests in
  `tests/`. PR only — never push main.
- Daemon: `server/winkit/daemon/runs/{pillar1,pillar2,pillar3,wiring,learning}.mjs`
  with node:test suites beside them.
- Deploy: merge to main auto-deploys via GitHub Actions (site + daemon,
  health-verified, auto-rollback). Manual VPS work only via
  `ops/scripts/vps.mjs` after reading `ops/AGENTS.md`, one operator at a
  time. Never touch the hand-written NPM `55.conf`.

Zero secrets live in this repo. Provider keys stay in the user's browser or
on their own machine.

Contributing: see [`CONTRIBUTING.md`](CONTRIBUTING.md). Security reports:
see [`SECURITY.md`](SECURITY.md) — privately, never as a public issue.

License: [`LICENSE`](LICENSE) — MIT.

If Winkit ran a real task for you while you did something else, a ⭐ helps
the next stranger find it.
