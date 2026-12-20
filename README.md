# Winkit — the 24/7 agent harness

![Winkit — give it a deadline, not a dial. One task, one trajectory, one output, 10m to 24h on free providers or your own compute.](assets/og-card.png)

[![winkit-ci](https://github.com/yaegerbomb42/winkit/actions/workflows/winkit-ci.yml/badge.svg)](https://github.com/yaegerbomb42/winkit/actions/workflows/winkit-ci.yml)
[![quality-ci](https://github.com/yaegerbomb42/winkit/actions/workflows/quality-ci.yml/badge.svg)](https://github.com/yaegerbomb42/winkit/actions/workflows/quality-ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Live: winkit.live](https://img.shields.io/badge/live-winkit.live-green.svg)](https://winkit.live)

**Live: https://winkit.live**

**Start the work. Walk away.** No human has to watch while work gets done.
Type one task, set how long it may run (10 minutes, overnight, or until
done), the effort, and what you are shipping, then press enter. Winkit
runs unattended on a free provider key or your own compute, checks in on
your schedule, asks only for consequential actions (destructive / external
/ send / spend), recovers from stalls, and delivers verified — or says
UNCERTAIN instead of inventing output. Watching the VM/telemetry is
optional, never required. Honest limit: browser/local runs need your
machine awake today.

Winkit is not another chat clone. It is an agent harness built around three
systems, each learned from verified outcomes rather than vibes:

1. **24/7 operation** — a budget governor that reserves time to finish,
   stall detection, checkpointing, quota pacing across providers, and an
   honesty ledger: if an external action's outcome is unknown, Winkit says
   **UNCERTAIN** instead of guessing or duplicating it.
2. **Token efficiency** — tool-result slicing that preserves exact
   constraints, cache-aware context, tiered verification, and separate cost
   ledgers (quota ≠ compute ≠ latency). Synthetic harness: 5.7× fewer tokens
   at equal protected-evidence recall (measured in-repo, not a live claim).
3. **Model routing** — per-step choice across the free providers you enable,
   steered by capability posteriors, quota dual prices, and error-correlation
   aware reviewer pairing. Simulation gates passed vs all-pro / cheapest /
   round-robin baselines (fixture traces, labeled as such).

Every run teaches the router: only measured, verified outcomes update the
learning loop, and shipped defaults change only through an offline eval gate.

## Try it — about 2 minutes once you have a free key

1. Open https://winkit.live
2. Type a task, pick a time budget.
3. Connect a free model when asked — Gemini, OpenRouter `:free`, or Groq
   (paste key → validated live → free models only), or local Ollama.
   Your key stays in your browser's local storage and goes only to the
   provider you pick. No account and no ads; Pro continuity ($12/mo test
   price) is planned but waitlist-only today, so nothing is charged and no
   checkout exists yet.
4. Walk away. Get check-ins and the verified (or honestly UNCERTAIN) output; watch the trajectory only if you want to. Dashboard (one tap, or `d` key):
   Runs / Providers / Ledger / Routing / Pillars / Analytics. No
   third-party tracker: on winkit.live, anonymous funnel counts (random
   anonymous id + UTM slugs, no task text, keys, or email) go to Winkit's
   own daemon; see the privacy policy.

Honest labels: Mistral's free web tier includes no API usage; Cerebras is a
trial. Winkit says so in the UI rather than pretending everything is free.

## Structure

```
index.html          Winkit v2: single input bar + dashboard (PWA)
apps/winkit/        redirects to root, preserves #pair=
server/winkit/      daemon source (pillars, wiring, learning loop, tests)
ops/                VPS ops runbook + deploy CLI (read ops/AGENTS.md first)
docs/               launch assets, testing, linkcheck
tests/              site/UI guard tests
```

## Develop

- Site: edit `index.html`, run UI tests in `tests/`, PR only — never push main.
- Daemon: `server/winkit/daemon/runs/{pillar1,pillar2,pillar3,wiring,learning}.mjs`
  with node:test suites beside them.
- Deploy: Pages via merge to main; VPS daemon only via `ops/scripts/vps.mjs`
  after reading `ops/AGENTS.md`. Never touch the hand-written NPM `55.conf`.

Zero secrets live in this repo. Provider keys stay in the user's browser or
on their own machine.

Contributing: see [`CONTRIBUTING.md`](CONTRIBUTING.md). Security reports:
see [`SECURITY.md`](SECURITY.md) — privately, never as a public issue.

License: [`LICENSE`](LICENSE) — MIT.
