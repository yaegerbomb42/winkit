# Changelog

All notable changes to Winkit are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and Winkit aims to
follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html) once it
reaches 1.0. Until then, `0.x` releases may change behaviour between minor
versions.

There are no tagged releases yet; `0.3.0` below is the version in
`package.json` and the Pages export stamp. Entries are grouped from the
`server/winkit/` git history (first mirrored 2026-12-16) rather than written
per commit — see `git log -- server/winkit` for the full record.

## [Unreleased]

### Added

- Foundation wiring: Brain compiles a versioned execution contract and
  dispatches tools through `createToolRegistry`; the live gateway admits
  provider calls through the durable resource ledger with catalog/header
  quotas only; calibration records persist under `WINKIT_HOME`.
- Live verification hierarchy (deterministic > tool > reconcile > user >
  independent model > self-report), task-class deterministic verifiers,
  protected verification reserve, disagreement metrics, DecisionRecord
  routing, cheapest-under-LCB selection, drift/version estimators, and
  measured cascade s/f/q.
- Context OS evidence + memory: five memories (working/project/preferences/evidence/history), page provenance/hash/validity/confidence/auth-scope, protected constraint pages, dirty persist before evict, summarization that retains the original, retrieval budget with redundancy penalty, refault/reuse telemetry, and auth filtering before scoring.
- Media, comms, calendar, and monitor tools: local/free-routed image gen/edit,
  chunked transcribe, TTS, library provenance; approval-gated exactly-once
  email/message sends with timezone scheduling; price/news/site watchers with
  diff evidence, deadline daemon runs, and a kill switch.
- Terminal sandbox (`daemon/tools/terminal.mjs`): CPU/memory/time limits, default-deny network with host allowlist, chroot fs jail, checkpoint/restore, journaled installs, and long-job log streaming.
- Docs and data tools (`docs.mjs`, `data.mjs`): PDF/DOCX/XLSX/PPTX/CSV parse-transform, chart artifacts, and deterministic table reconciliation that fails closed on mismatch.
- Search agent: query decomposition, contradiction detection, source-quality
  scoring, deadline-bounded deep research, and a citation gate that requires
  every claim sentence to cite a merged result.
- Browser agent: SSRF-gated navigate, forms, structured extraction,
  jailed download/upload, credential-free login handoff, anti-flake retries
  with screenshot evidence, and origin-scoped site memory.
### Fixed

- Receipt table: the Predicted / Actual comparison now has a proper `<thead>` with `<th scope="col">` headers (SonarCloud S5256).
- Helper/install: an explicit `--model` outside the catalog is now honored as a
  custom model (plan, pull, and disk preflight) instead of silently falling
  back to the recommended model; install text no longer prints an undefined
  download size for custom models.
- Onboarding: the Escape-to-skip handler now depends on `explicitSetup`, so it
  cannot act on a stale closure after the user starts typing a prompt.
- Test suite: characterization updated for the current export surface and
  canonical `winkit.live` URLs; installer tests use a prefix the `/var` guard
  accepts on macOS; runner MCP fixture materializes its `vmDir`; mount-jail
  terminal tests skip where `unshare` is unavailable. Full suite green.

## [0.3.0] - 2026-12-19

Pillars era: 24/7 operation, token efficiency, model routing, and the
learning loop merged and live on the site; daemon version bumped to match.

### Added

- Public-readiness pack: MIT `LICENSE`, `CONTRIBUTING.md`, `SECURITY.md`,
  `CODE_OF_CONDUCT.md`, this changelog, and GitHub issue/pull-request
  templates.
- Secret-free workspace transfer bundle: export/import of preferences,
  memories, goals, and procedures in one checksummed file, with trajectories
  opt-in and redacted (`npm run workspace:export` / `workspace:import`,
  [`docs/workspace-bundles.md`](docs/workspace-bundles.md)).
- Proactive watchers: scheduled checks with last/next fire status.
- Health/status section: runner, VM, provider, and queue state at a glance.
- First-run checklist (pair, provider, first task) driven by live state, and
  a headless stranger test that proves landing → first task on a fresh
  profile (`npm run test:stranger`).
- Keyboard shortcuts overlay (`?` / `mod+/`) with a focus-trapped palette.
- Leave-and-return continuity: mirror run state so work survives leaving the
  page, plus a replay library for saved runs.
- Run cost/time receipt card: tokens, cost, duration, and model mix per run.
- Voice in/out: dictation and a spoken run summary.
- Edit saved procedures in place, with add-step and delete-undo.
- Persistent Mode: time/deadline-budgeted chained trajectories without human
  oversight, with approval gates kept for destructive/external actions.
- Agent-managed capability store: the agent installs the MCP servers, skills,
  and tools it needs (signed, sandboxed, journaled), prompting only for
  credentials or profile access.

### Changed

- README hero is now the two-click flow: hardware-matched local model table,
  bring-your-own-key lane, and honest first-run limits.
- Install documentation and `install.sh --check` now state the enforced
  minimum, Node.js 22+, instead of the older Node 20+ bootstrap wording
  (the installer itself already required 22; Node 20 cannot load the source
  TypeScript).

### Fixed

- Clean-install production build: the first-run checklist read
  `localStorage`/`Date.now()` in initial state, which fails the
  cacheComponents prerender of `/` and therefore `next build` inside the
  one-command installer. It now starts hidden/deterministic and loads
  persisted state in an effect (found by clean-HOME install verification).
- Ollama user-local download on Linux: the helper fetched
  `ollama-linux-*.tgz`, which now 404s; upstream ships `.tar.zst`
  (verified live against ollama.com/download). URLs, ROCm overlay, and
  extraction (`tar --zstd`, with a zstd-missing hint) updated — found by
  clean-HOME install verification, where the install otherwise succeeded
  but exited 1 on the model step.
- Runner proxy auth and first-run preflight, found by the stranger test.
- Savings ledger: free-local and ledger-dropped turns are shown honestly, and
  a corrupt ledger read no longer wipes the ledger.
- Journal reads tolerate safe-JSON / metadata-less entries.

## [0.2.0] - 2026-12-18

First version-stamped tree (`package.json` and the Pages export both
`0.2.0`). Highlights from the history that produced it:

### Added

- Runner-first agent system: a daemon runner keeps agent activity going
  24/7 headless (autonomous cycles, scheduled jobs, parallel lanes) with
  shell/file tools and browser-via-proxy connectors; the live computer-use
  VM is an optional tool a runner attaches locally.
- Multiple contexts as tabs, live VM view, and the full trajectory in the
  agent action log, with saved work and replays.
- Helper installer: one command detects CPU/GPU/RAM/disk, recommends an
  Ollama model that fits, installs/starts Ollama, pulls the model, installs
  Winkit under `~/.winkit`, creates a hardware-matched VM, and opens the web
  app already paired (`--dry-run` previews; re-running resumes/repairs).
- Cross-platform installers (`scripts/install.sh`, `scripts/install.ps1`
  with WSL2 hand-off) and [`docs/PLATFORMS.md`](docs/PLATFORMS.md).
- Landing → first-task flow with Ollama catalog/reliability data and a
  bring-your-own-key lane (provider auto-detected, key validated, saved to
  the host vault, never inside the VM).
- Smart routing: pro models when needed, grunt workers when needed, with an
  honest savings ledger (exactly-once accounting, unknown price never shown
  as $0, free-local turns counted).
- App-adapter registry with policy-as-data (fail-closed
  `.winkit/adapter-policy.json`), per-invocation egress proxy, sandbox scope
  enforcement, risk-tier gates, and an invocation audit log.
- VM authority profiles (safe-read / workspace-auto / vm-full / yolo-sandbox)
  with a kill switch and JSONL audit; runnable high-authority playbooks with
  real host launch wiring.
- Fast browser control and fast VM control tools (compact DOM snapshots,
  batch actions, region capture, wait-for-change).
- Installable PWA (manifest, safe service worker, iOS/Android install
  banner).
- Semantic recall and procedure capture/replay; memory evidence classes with
  retrieval recall.
- Self-host and runner-only deployment shapes (Docker Compose, loopback-only,
  no provider keys in compose or `.env`), with
  [`docs/self-hosting.md`](docs/self-hosting.md).
- Real-worker task suite (5 jobs) plus timezone/approval/checkpoint fixes.

### Fixed

- Reliability and error paths: crash recovery (including replay returning
  zero frames), provider 429/402 handling with a capped `Retry-After`,
  pairing, atomic writes, flake-free ports, queue start-failure cap,
  auth/billing pause, and error redaction.
- Routing honesty: baseline-capped pro tier, tier capability floors, and
  free-first selection.

## Release notes

No GitHub release has been cut yet. When the maintainer cuts the first one,
suggested shape:

- Tag `winkit-v0.2.0` (prefixed, because this repository also hosts the
  Pages site and other services) at the `server/winkit` tree that matches
  the `winkit-source` snapshot, and refresh that snapshot from the same tree
  so the one-command installer serves the released code.
- Lead with the two-click first run (helper install → type a task), the
  hardware/model table, and the bring-your-own-key alternative.
- State the honest limits up front: first model pull is a real download,
  local-model quality varies, and real Ollama install/pull plus VM boot on a
  clean stranger machine are proven by the stranger-test script in this
  repo, not yet by a 5-person clean-machine run.
- Link `SECURITY.md`, `CONTRIBUTING.md`, and this changelog.

[Unreleased]: https://github.com/yaegerbomb42/yaegerbomb42.github.io/compare/main...HEAD
