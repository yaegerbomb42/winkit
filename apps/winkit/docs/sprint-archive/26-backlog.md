# WORK FINDER-26 — Ranked Work Queue & Hardening Track (WINKIT)

**Role:** FINDER-26 (Creative Strategist). **Deliverable:** this file only — no source edited.
**App root:** `/Users/yaeger/Desktop/winkit/apps/winkit`
**Evidence audited in full:** `sprint/01-scout-runner.md`, `sprint/02-plan.md`, `sprint/03-design.md`,
`sprint/05-vm-doctor.md`, `sprint/07-qa.md`, `sprint/08-service.md`, `sprint/10-integrator.md`,
`sprint/12-probes.md`, `sprint/15-preflight.md`, `TODO.md`, `WHY.md`, plus live re-verification
(2026-12-15, this machine): `git status`/`git diff`, `package.json`, `eslint.config.mjs`,
`.gitignore`, `tests/register-ts-loader.mjs`, `.env.example`, tracked-file list, silent-catch
recount, mirror-comment grep, seccomp profile read, `sprint/13–25` headers.

> **How the orchestrator uses this file:** take the lowest-numbered item whose `Depends on` is met
> in any lane (A runtime · B security/observability · C DX/hygiene · D premium). Paste its prompt
> verbatim to the freed agent. One daemon owner + one integrator (root-config owner) for the whole
> sprint (`sprint/10-integrator.md:63-69`). Never push unprompted (`sprint/10-integrator.md:10,221-228`).

## ⚠ Live-tree correction to QA-07 (load-bearing — read before assigning)

QA-07's findings are directionally right, but the tree has moved since. Verified today:

- The daemon rename is no longer a clean staged `R100`: `git status` shows **`RM winkit.mjs ->
  public/winkit.mjs`** (renamed *and* modified, uncommitted), plus uncommitted fixes already in the
  working tree: `engines.node >=20.9` (`package.json:4-6`), `supervise`/`supervise:prod` scripts
  (`package.json:11-12`), `_next/**` in eslint ignores (`eslint.config.mjs:7`), `logs/` in
  `.gitignore:24`, the stale usage string fixed, and `WINKIT_DAEMON_PORT` honoured daemon-side
  (PORT IIFE, `public/winkit.mjs` diff) — **none of it committed**, plus untracked
  `scripts/supervisor.mjs` + `tests/supervisor.test.mjs`. → Item 1 (freeze) exists because half the
  hardening is stranded in the working tree.
- Still true today (re-verified): loader still `module.register()`; **no** `sync:vm` script
  (grep: no hit); 24 Pages-export artifacts still git-tracked; `eslint.config.mjs:7` still lacks
  `_not-found/**`; `.env.example` still documents only 18 vars; ~315–339 silent catches still
  present; `src/lib/statusView.ts` and `scripts/preflight.mjs` do **not** exist (prototypes live
  only in `sprint/18-*` / `sprint/15-*`); no `/health` route in the daemon; seccomp still
  `SCMP_ACT_ALLOW` denylist (`public/winkit.mjs:466-487`).

## Verdict in one paragraph

WINKIT's engines are built (24/7 autonomous/scheduler, VM control, HITL, secret proxy — WHY Phase D
live-verified 2026-12-13); what is missing is **proof and plumbing**: nothing supervises or health-
checks the daemon process in a committed, runnable way, failures are swallowed silently 315+ times,
the test loader breaks on a future Node, and a pile of excellent `sprint/` prototypes (04, 05, 08,
13–25) are unlanded. The queue below therefore spends the next agents on **freeze → observability →
contracts → runtime proof**, and only then on premium surface. Features are deliberately last.

---

## 1) RANKED WORK QUEUE (18 items)

Effort: **S** ≤1d · **M** 2–4d · **L** ≥1wk (one builder, per `sprint/03-design.md:322-323`).
`Dep` = dependency order. Every prompt is paste-ready; "Build:" names the exact `sprint/` files the
agent must produce (integrator lands them into `scripts/`, `shared/`, `src/`, `public/` per
`sprint/10-integrator.md:73-92`).

### Item 1 — FREEZE-27: land the stranded hardening bundle before anything else [Lane A·C root]
- **Evidence:** `git status` (`RM winkit.mjs -> public/winkit.mjs`, `M package.json/.gitignore/eslint.config.mjs`, `?? scripts/supervisor.mjs`); `sprint/02-plan.md:89-96` (Phase 0.0 freeze); `sprint/10-integrator.md:214` (Commit 0); `sprint/07-qa.md:105-130` (C1: HEAD broken, 36 refs expect `public/winkit.mjs`).
- **Impact:** 24/7-runtime · **Effort:** S · **Dep:** none — blocks all.
- **Why first:** the rename is now `RM` not pure `R100`, so Commit 0 must be split (rename / engines+supervise scripts / eslint+gitignore / daemon PORT-alias+usage / supervisor files) and re-verified; every other agent editing this tree compounds the risk (`sprint/02-plan.md:322`).
```
You are FREEZE-27 (Integrator). In /Users/yaeger/Desktop/winkit/apps/winkit, do NOT add features: land the current uncommitted bundle as split, explicit-path commits (never git add -A): rename winkit.mjs->public/winkit.mjs, engines+supervise scripts, eslint _next ignore, .gitignore logs/, daemon WINKIT_DAEMON_PORT alias+usage fix, scripts/supervisor.mjs+tests/supervisor.test.mjs. Build /Users/yaeger/Desktop/winkit/apps/winkit/sprint/27-freeze.md listing each commit (files, message, gate result); stop before any push/PR.
Verify: node --check public/winkit.mjs (per-file loop), npm run typecheck && npm run lint && npm test (expect 754 pass/1 PG-skip), curl /ping winkit:true; git status clean except sprint/.
```

### Item 2 — LOADER-28: kill the deprecated `module.register()` test loader [Lane C]
- **Evidence:** `tests/register-ts-loader.mjs:1-2` (`register("./ts-loader.mjs", …)`, DEP0205); `tests/ts-loader.mjs:4-30`; loader on critical path `package.json:17,20`; `sprint/07-qa.md:170-181` (×70 DEP0205, ×56 MODULE_TYPELESS_PACKAGE_JSON per run). Live check today: Node v26.12.0 exposes `module.registerHooks` (`typeof === "function"`).
- **Impact:** bug-risk · **Effort:** M · **Dep:** 1.
- **Decision baked in:** feature-detect `registerHooks` with fallback, **or** bump `engines` to ≥22 LTS (already recommended by `sprint/15-preflight.md:9`) and require hooks — pick one, justify in report; do not silently break engines ≥20.9 hosts. Resolve typeless reparsing only if `"type":"module"` proves safe under both Next builds.
```
You are LOADER-28 (DX Engineer). Build /Users/yaeger/Desktop/winkit/apps/winkit/sprint/28-loader.md + a drop-in prototype /Users/yaeger/Desktop/winkit/apps/winkit/sprint/28-loader-prototype.mjs that replaces tests/register-ts-loader.mjs: use module.registerHooks where available (feature-detect + explicit engines decision), zero DEP0205; settle the MODULE_TYPELESS_PACKAGE_JSON warnings with evidence (do not add "type":"module" without both-build proof). Touch nothing outside sprint/28-*; integrator lands it.
Verify: npm test 2>&1 | grep -c DEP0205 == 0 and pass/skip counts unchanged (754/1), npm run gauntlet still loads, npm run typecheck clean; report before/after warning counts.
```

### Item 3 — SILENT-29: silent-catch triage, wave 1 = security paths only [Lane B]
- **Evidence:** `sprint/07-qa.md:134-150` (315 sites / 72 files; daemon 157, `src/lib/agent.ts` 16, `src/lib/storage.ts` 16; `src/lib/server/auth.ts:257ff` corrupt-secret indistinguishable from missing); live recount today ≈339 raw hits in `src/scripts/tests/public/shared/vm`.
- **Impact:** security · bug-risk · **Effort:** L (wave 1 is the M core) · **Dep:** 1. Parallel-safe with 2, 4, 5, 6.
- **Strategy (binding):** classify, don't blanket-rewrite (QA M1 warning). Buckets: **A** intentional best-effort → keep + `// best-effort: <reason>` comment; **B** log-at-debug with operation name, no behaviour change; **C** fallback changes security posture → rethrow-with-context or distinct error; **D** dead → remove. Wave-1 files first, in this order: `src/lib/server/{auth,vault,http,local-pair}.ts` → daemon secret-proxy/session/pairing/pool sections → `src/lib/{storage,agent,daemon}.ts`. Full strategy in §2-H1.
```
You are SILENT-29 (Observability Auditor). Build /Users/yaeger/Desktop/winkit/apps/winkit/sprint/29-silentcatch.md + machine inventory /Users/yaeger/Desktop/winkit/apps/winkit/sprint/29-silentcatch.json classifying every silent catch (QA regex, sprint/07-qa.md:145) as A intentional-comment / B log-debug / C rethrow-with-context / D dead, ordered wave-1-first (server/auth/vault, daemon secret-proxy+session, storage/agent/daemon). No source edits, no behaviour changes, never log secret values.
Verify: counts reconcile vs live grep (state your exact regex+scope), every C-bucket site names the posture change it hides, npm test baseline quoted unchanged; propose the ESLint no-empty exception rule text for the integrator.
```

### Item 4 — ENV-30: complete the env contract + CI gate (supersedes sprint/24 v1) [Lane B]
- **Evidence:** `sprint/07-qa.md:183-218` (80 source vars, 62 undocumented, 45 `WINKIT_*`; security subset `:190-195`); `.env.example` documents 18 (`sprint/10-integrator.md:138-145`); `sprint/24-envaudit.mjs` is a 30-line v1 scanning only `process.env.*` in daemon+scripts — misses param-style `poolConfig(env)`, `os.environ` in `vm/*.py`, `envOf()` in `scripts/dev.mjs`.
- **Impact:** security · DX · **Effort:** M · **Dep:** 1.
```
You are ENV-30 (Config Contractor). Build /Users/yaeger/Desktop/winkit/apps/winkit/sprint/30-envaudit.mjs (full auditor: process.env + env-param style + vm os.environ/envOf, all of public/ src/ scripts/ shared/ vm/) and /Users/yaeger/Desktop/winkit/apps/winkit/sprint/30-envcontract.md with the reconciled .env.example additions (default + meaning per var, security subset first: WINKIT_VAULT_KEY, WINKIT_AUTH_SECRET, WINKIT_WEBHOOK_TOKEN, WINKIT_REQUIRE_LOGIN, WINKIT_ALLOWED_HOSTS/ORIGINS, WINKIT_TRUSTED_PROXY, WINKIT_LOCAL_AUTOPAIR, WINKIT_HOME/PORT, TEST_DATABASE_URL, NEXT_EXPORT_PAGES). Supersede sprint/24-envaudit.mjs; do not edit it.
Verify: auditor exits 1 listing exactly the undocumented set on today's tree and 0 against your drafted contract; names-only output (plant a canary value, grep proves it absent, pattern from sprint/15-preflight.md:21,83).
```

### Item 5 — ARTIFACT-31: untrack Pages export output, finish lint/gitignore hygiene [Lane C]
- **Evidence:** live `git ls-files`: **24 tracked artifacts** (`_next/static/…` ×12, `404.html`, `404/index.html`, `index.html/.txt`, `__next.*.txt`, `_not-found/…`); `eslint.config.mjs:7` ignores `_next/**` (uncommitted) but not `_not-found/**`; `.gitignore:6-8` covers only `.next/`+`out/`; `sprint/07-qa.md:152-168` (M2, lint warning in generated chunk); `sprint/02-plan.md:224-234` (Phase 1.4).
- **Impact:** DX · bug-risk · **Effort:** S · **Dep:** 1. **Decision (default, 02-plan 1.4):** untrack, generate `out/` in CI via `scripts/build-pages.mjs` — agent must prove the publish path before recommending the untrack commit.
```
You are ARTIFACT-31 (Release Hygienist). Build /Users/yaeger/Desktop/winkit/apps/winkit/sprint/31-artifacts.md: exact untrack list from git ls-files, .gitignore + eslint.config.mjs additions (_not-found/**, root export files), and proof the Pages publish path survives untracking (build-pages -> out/ deployable). No git rm performed by you; integrator executes. Also confirm src/app/api restored after the build.
Verify: node scripts/build-pages.mjs && test -d src/app/api && npm run build both green, git status clean after build on a scratch worktree, npm run lint = 0 problems.
```

### Item 6 — SYNCVM-32: wire `sync:vm` + orphan scripts, guard the 98k-char line [Lane C]
- **Evidence:** `public/winkit.mjs:9024` one 98,879-char `EMBEDDED_VM_FILES` line (`sprint/07-qa.md:229-236`); `scripts/sync-embedded-vm.mjs:14` exists, no `package.json` entry (verified grep today); 7 orphan scripts unreachable (`sprint/07-qa.md:238-245`); interrupted build-pages strands `.api-pages-backup/` (`sprint/07-qa.md:243-244`, `sprint/10-integrator.md:125-128`); `sprint/02-plan.md:204-210` (Phase 1.2).
- **Impact:** bug-risk · DX · **Effort:** S · **Dep:** 1.
```
You are SYNCVM-32 (Build Plumber). Build /Users/yaeger/Desktop/winkit/apps/winkit/sprint/32-syncvm.md: package.json entries to add (sync:vm, build:pages, bench:context, bench:jit, probe:profiles, export:vm-context), a preflight/dev drift check that FAILS on embedded-VM drift without ever running the mutating sync script, and a build-pages SIGKILL-residue recovery note. Touch nothing outside sprint/32-*.
Verify the loop live: edit a vm/*.cjs comment in a scratch copy -> drift check FAILS -> node scripts/sync-embedded-vm.mjs -> tests/embedded-vm-sync.test.mjs green; restore scratch, report both outputs.
```

### Item 7 — HEALTH-33: daemon internal health route (`/health` readiness, `/ping` compat) [Lane A]
- **Evidence:** no `/health` anywhere (`sprint/01-scout-runner.md:58,118-119`); `GET /ping` at `public/winkit.mjs:13151` sits behind `validateRequest` (`:13145-13146`) so wrong-Host probes get 421/403; heartbeat file `host.alive` touched 15s (`sprint/17-soak.md` heartbeat honesty note); intentional exceptions that `/health` must respect: `sprint/12-probes.md:53-57` (navigate/no-cors/iframe-absent-Referer bypasses).
- **Impact:** 24/7-runtime · **Effort:** M · **Dep:** 1.
- **Spec:** keep `/ping` byte-compatible (dev.mjs `winkitDaemonAlive`, gauntlet, supervisor all depend on it). Add loopback/Host-gated `/health` returning readiness only: `{ok, version, uptimeMs, heartbeatAgeMs, docker:{state}, scheduler:{...}, runs:{active}}` — counts and states, **no tokens, paths, workspace names, or secret material**. Unauthenticated surface must be no richer than `/ping` + aggregates.
```
You are HEALTH-33 (Daemon/API Engineer). Build /Users/yaeger/Desktop/winkit/apps/winkit/sprint/33-health.md + insert-ready route code in /Users/yaeger/Desktop/winkit/apps/winkit/sprint/33-health-route.mjs: add GET /health to the daemon spec (same Host/Origin gate as /ping, readiness = heartbeat age + docker state + scheduler lag + active-run count, zero secrets/PII), keeping /ping byte-compatible. Explicitly re-check the sprint/12-probes.md:53-57 navigation/no-cors exceptions against your route. No source edits.
Verify: probe matrix (loopback Host 200, foreign Host 421, wrong Origin rejected, daemon-down refused) executed against a scratch daemon on an ephemeral port with temp WINKIT_HOME; npm test unaffected; rollback = delete route block.
```

### Item 8 — WATCHDOG-34: wire run-silence detection (external first) [Lane A]
- **Evidence:** hung-CC-inside-live-VM is undetected today (`sprint/02-plan.md:112-125` Phase 0.2: 10-min silence watchdog spec); `sprint/23-watchdog.mjs` exists — external, report-only, deliberately no `--act` (daemon exposes no resume route); daemon is a crash SPOF (`sprint/01-scout-runner.md:137`).
- **Impact:** 24/7-runtime · **Effort:** M · **Dep:** 1, 7.
- **Decisive call:** wire the **external** watchdog (sprint/23 journal+meta observer) into the supervisor (sprint/04, now `scripts/supervisor.mjs`) with webhook/escalation first — zero daemon-contract risk, journal is truth (`sprint/05-vm-doctor.md:77-85`). Daemon-internal watchdog is a follow-up only if external proves blind to a real hang class.
```
You are WATCHDOG-34 (Runtime On-call). Build /Users/yaeger/Desktop/winkit/apps/winkit/sprint/34-watchdog-wiring.md: wire sprint/23-watchdog.mjs into scripts/supervisor.mjs supervision (sense every 30-60s per sprint/05-vm-doctor.md:178-182, escalate silent->stalled with backoff, never kill/recycle from the watchdog), with the exact supervisor flags/env and log lines. State the kill criterion for preferring a daemon-internal watchdog later. No source edits.
Verify: induced-hang drill in a scratch WINKIT_HOME (SIGSTOP a fake run's journal writer / stale meta fixture): watchdog transitions alive->silent->stalled at configured thresholds, completion-unknown honesty rule holds, exit codes + webhook payload captured in your report.
```

### Item 9 — VMHEALTH-35: workspace VM probe set (read-only first, recycle spec second) [Lane A]
- **Evidence:** pool slots get 30s `poolReconcile()` + desktop health; named workspaces get none (`sprint/02-plan.md:127-138` Phase 0.3); safe-vs-dangerous healing law (`sprint/05-vm-doctor.md:201-240`); fleet policy already proven in sim (`sprint/14-fleet-sim.md` imports real `idleAction`/`poolSlotHealth`, 50,466 assertions).
- **Impact:** 24/7-runtime · **Effort:** L · **Dep:** 8.
- **Hard rule (02-plan 0.3):** never recycle under an active run or `hitl.lock`; queue it. Deliverable order is law: read-only probe → decision table → recycle spec. No auto-recycle in v1.
```
You are VMHEALTH-35 (VM SRE). Build /Users/yaeger/Desktop/winkit/apps/winkit/sprint/35-vmhealth.mjs (read-only probe in the sprint/05-vm-doctor.mjs style: container inspect -> vm.sock ping -> CDP :9222 /json/version -> VNC ticket mint, per workspace, --json rows) and /Users/yaeger/Desktop/winkit/apps/winkit/sprint/35-vmhealth.md with the recycle decision table (idle vs active-run vs HITL-locked, backoff, escalation) — spec only, no recycling code executes anything.
Verify: probe against a scratch daemon + (if Docker available) one live workspace: healthy row green; docker-kill-idle and kill-during-run drills recorded honestly as run/not-run (pattern sprint/10-integrator.md:184-187); probe never starts/stops a container.
```

### Item 10 — PROVIDER-36: probe-and-exclude dead provider profiles at 24/7 start [Lane A]
- **Evidence:** config rot proven external (`WHY.md:109`: Gemini/OpenRouter keys rejected, Groq model retired 404 + TPM < 1 CC request, NVIDIA EOL); `sprint/02-plan.md:140-151` (Phase 0.4); `scripts/probe-profiles.mjs` exists (4-token status-only probe, `sprint/01-scout-runner.md:72`).
- **Impact:** 24/7-runtime · bug-risk · **Effort:** S · **Dep:** 1.
```
You are PROVIDER-36 (Provider SRE). Build /Users/yaeger/Desktop/winkit/apps/winkit/sprint/36-provider.md: run scripts/probe-profiles.mjs, triage every stored profile (auth-dead / model-retired / healthy — fingerprints and model IDs only, NEVER print/store key values), and spec the boot-time probe-and-exclude (failed profile excluded that session + one event, never tight-loop retried; refresh path = Settings vault / npm run import:keys). No key-handling changes.
Verify: with one deliberately bad profile in a scratch WINKIT_HOME, a run completes on a healthy profile and logs the exclusion exactly once; cite tests/providers-router.test.mjs, tests/model-router.test.mjs, tests/secrets.test.mjs results.
```

### Item 11 — SECRETLOG-37: secrets-in-logs sweep + redaction spec [Lane B]
- **Evidence:** pairing link with live one-time code printed to stdout at daemon boot (`public/winkit.mjs:12608`, `sprint/01-scout-runner.md:141,172` — logs must be 0600, never shipped unredacted); no log rotation home (`sprint/01-scout-runner.md:141,173` — stale 210KB `dev.log`); supervisor captures child stdout/stderr to files (`sprint/04-supervisor.mjs` header); corrupt-vs-missing `auth.secret` indistinguishable (`src/lib/server/auth.ts:257ff`, `sprint/07-qa.md:143-144`).
- **Impact:** security · **Effort:** M · **Dep:** 1. Coordinates with Item 3: **29 owns adding logging; 37 owns ensuring logs never leak.** Do not duplicate.
```
You are SECRETLOG-37 (Security Auditor). Build /Users/yaeger/Desktop/winkit/apps/winkit/sprint/37-secretlog.md: inventory every console/log/print site in public/winkit.mjs, src/lib/server/*, scripts/supervisor.mjs that can carry tokens, pairing codes, vault material, or provider keys (grep-verified file:line list), classify leak-risk, and spec redaction (what is masked, log-file mode 0600, pairing-link handling) with zero behaviour change beyond masking. Never reproduce a real secret in your report — fingerprints or planted canaries only.
Verify: planted-canary test — run scratch daemon+supervisor with a canary token through boot/pair/error paths, grep all captured logs proves canary absent (count 0); npm test baseline quoted.
```

### Item 12 — STATUSVIEW-38: land canonical status view-model (P0-1 + P0-2) [Lane D]
- **Evidence:** three vocabularies for one poll (`sprint/03-design.md:227-247` §4.1; `TopBar.status()`, `Telemetry.STATUS`, VmScreen cards); poll discards last-known on failure (`src/lib/daemon.ts:438` `setState(null)`, 1800ms poll `:441`); spec P0-1/P0-2 (`sprint/03-design.md:327-328`); prototype exists unmerged: `sprint/18-statusview.mjs` (418 lines) + `sprint/18-statusview.test.mjs`; `src/lib/statusView.ts` verified absent today.
- **Impact:** premium-feel/frontier-quality · bug-risk · **Effort:** M · **Dep:** 1.
```
You are STATUSVIEW-38 (Frontend Engineer). Build /Users/yaeger/Desktop/winkit/apps/winkit/sprint/38-statusview-land.md: port sprint/18-statusview.mjs to integrator-ready src/lib/statusView.ts (pure mapper link×vm×hitl×run -> {tone,label,detail,action}), wire the SAME pill into TopBar/Telemetry/VmScreen off-state including P0-2 last-good + stale-age + offline-only-after-2-missed-polls behaviour in useDaemon, and carry over sprint/18-statusview.test.mjs as tests/statusview.test.mjs. No new polling, no new endpoints.
Verify: state-table tests cover every link×vm combo + stale/offline transitions, keyboard/360px/reduced-motion acceptance from sprint/03-design.md:435-443 spot-checked, npm run typecheck && npm test green (quote counts).
```

### Item 13 — ERRORS-39: one error grammar everywhere (P0-4), kill truncation [Lane D]
- **Evidence:** `ErrorBanner`+`classifyError` is the best pattern in the app but bypassed by one-off styling (`sprint/03-design.md:205-208,263-272` §4.3); VmScreen boot error rendered truncated under Start (`sprint/03-design.md:265-266`); dismissed-link-banner + state-nulling poll can show no banner after recovery (`sprint/03-design.md:270-272`); spec P0-4 (`sprint/03-design.md:330`).
- **Impact:** premium-feel/frontier-quality · bug-risk · **Effort:** M · **Dep:** 12.
```
You are ERRORS-39 (Frontend Engineer). Build /Users/yaeger/Desktop/winkit/apps/winkit/sprint/39-errors.md: route PreviewPane, VmScreen boot error (remove truncation — cause wraps, detail expands, never truncate+title), InputBar notes, GauntletPanel, SchedulerPanel, AuthModal through ErrorBanner compact variant + classifyError(msg, context) with copy-detail affordance; persistent slim status row for offline/unpaired/auth (not dismissible), transient errors dismissible. Follow src/lib/errorInfo.ts pattern; read node_modules/next/dist/docs/ before any framework API use.
Verify: every §4.3 call site from sprint/03-design.md listed with before/after, touch+keyboard check (no title-only errors), npm run typecheck && npm run lint && npm test green.
```

### Item 14 — MIRRORS-40: eliminate ONE proven mirror — vault format into `shared/` [Lane B]
- **Evidence:** proven mirror list + order (`sprint/02-plan.md:183-202` Phase 1.1, vault first by blast radius); live grep today: `src/lib/agent.ts:116`, `src/lib/settings.ts:289-303`, `src/lib/providers/router.ts:3`, `src/lib/gradient.ts:120`, `src/lib/sculptor.ts:130`, `src/lib/autonomous.ts:6`; vault implemented 3× (`src/lib/server/vault.ts:58` SecretVault, daemon, `scripts/import-provider-keys.mjs:2`); good precedent `shared/tool-risk.mjs` (`sprint/02-plan.md:191-192`).
- **Impact:** bug-risk · **Effort:** L · **Dep:** 1. **Binding constraints:** parity test written FIRST; bytes on disk must not change (`sprint/02-plan.md:329-330`); one mirror per landing PR — this assignment is vault only, the rest stay queued (see §4).
```
You are MIRRORS-40 (Refactor Surgeon). Build /Users/yaeger/Desktop/winkit/apps/winkit/sprint/40-mirrors-vault.md + prototype /Users/yaeger/Desktop/winkit/apps/winkit/sprint/40-vault-format.mjs: single vault on-disk format implementation for shared/ imported by daemon, src/lib/server/vault.ts and scripts, with byte-identical fixture parity (encrypt/decrypt/tamper round-trips) proven BEFORE any landing. The other Phase-1.1 mirrors (router cleaners, CONTEXT_PLANES, compute presets, gradient/sculptor/autonomous) are inventoried with blast radius but NOT touched.
Verify: parity fixtures byte-identical old vs new on disk format, tests/providers-router.test.mjs + tests/secrets.test.mjs + full npm test green, grep shows vault duplication removed in prototype wiring plan; rollback note included.
```

### Item 15 — SECCOMP-41: replace allow-by-default seccomp denylist with Docker default [Lane B]
- **Evidence:** current profile `defaultAction: "SCMP_ACT_ALLOW"` + blocked list (`public/winkit.mjs:466-487`, read live today), wired at `:490-495`; proven weaker than Docker default (`WHY.md:42`); spec `sprint/02-plan.md:246-250` (Phase 1.6); live checklist to re-run `WHY.md:112-121`.
- **Impact:** security · **Effort:** M · **Dep:** 1 (live gate needs 9's probe discipline; do not bundle).
```
You are SECCOMP-41 (Container Hardening). Build /Users/yaeger/Desktop/winkit/apps/winkit/sprint/41-seccomp.md + candidate profile /Users/yaeger/Desktop/winkit/apps/winkit/sprint/41-seccomp-profile.json: swap seccompProfile() (public/winkit.mjs:466-487) from SCMP_ACT_ALLOW denylist to Docker's default allowlist profile, preserving the extra clone/namespace blocks, with a one-line rollback (restore prior profile file). Assess XFCE/Chromium/daemon breakage risk per syscall delta. No source edits.
Verify: plan a live boot + full agent run re-running the WHY.md:112-121 checklist (record run/not-run honestly if Docker unavailable), docker inspect shows new profile, tests/security.test.mjs green; state exactly which syscalls your new profile denies that the old allowed.
```

### Item 16 — RADAR-42: Wink Radar + global run pill into the product (hero, after its foundations) [Lane D]
- **Evidence:** hero spec (`sprint/03-design.md:349-449` §6, builder plan `:416-431`, acceptance `:435-443`); P0-3 run pill (`sprint/03-design.md:329`); demos exist unmerged (`sprint/18-radar.html`, `sprint/18-statusview.mjs`); competing prototype `sprint/06-dashboard.html` — **radar wins, dashboard is folded in or retired** (see §4), one status story only.
- **Impact:** premium-feel/frontier-quality · **Effort:** L · **Dep:** 12, 13 (tokens land with status work, `sprint/03-design.md:343-345`).
```
You are RADAR-42 (Creative Frontend). Build /Users/yaeger/Desktop/winkit/apps/winkit/sprint/42-radar-land.md: land sprint/18-radar as src/components/StatusRadar.tsx (variant stage in VmScreen off-state, variant strip replacing Telemetry in Full view, Simple view strip-only) fed solely by statusView (Item 38) + useHitlStatus/useDaemon/useAgent with no new polling and no new endpoints; every node a real labelled button, aria-live summary max 1/5s, mobile chip-list fallback. Ship the P0-3 global run pill first as the vertical slice.
Verify: acceptance list sprint/03-design.md:435-443 item by item (offline never flashes running, approval/HITL-live states, keyboard-only, 360px, reduced-motion), mapper tests green, no tokens/URLs in node labels.
```

### Item 17 — SOAK-43: execute the real 24h soak (the Phase-0 exit gate) [Lane A]
- **Evidence:** runner exists, proof doesn't: `sprint/17-soak.mjs` + reports are demo/chaos/minimal/sigint only — no 24h report; acceptance numbers `sprint/02-plan.md:153-163` (0 phantom running, journal seq 0 gaps, ≥95% kills resume ≤2 cycles, 0 idle-sweeper kills of autonomous, 0 secrets in journal); foundations ready: drills 14 PASS (`sprint/13-drills.md`), fleet-sim invariants (`sprint/14-fleet-sim.md`).
- **Impact:** 24/7-runtime · **Effort:** M (mostly unattended wall-clock) · **Dep:** 7, 8, 10 — health/watchdog/provider must land first or soak failures are undiagnosable.
```
You are SOAK-43 (Endurance Runner). Execute the real soak from /Users/yaeger/Desktop/winkit/apps/winkit: node sprint/17-soak.mjs --minutes 1440 --interval-sec 30 --kill-every-min 360 (run under nohup/tmux, scratch workspace, executable scoreboard), then build /Users/yaeger/Desktop/winkit/apps/winkit/sprint/43-soak24-report.md with NUMBERS against every sprint/02-plan.md:158-161 criterion plus gauntlet after. If the 24h window is impossible this session, run the longest honest window, report partial coverage as partial — never round up.
Verify: seq-gap scan of every run journal, secrets-grep of journals = 0 hits, RSS/ping p50-p95-max table, restart recovery list; any criterion missed names the follow-up item number from sprint/26-backlog.md.
```

### Item 18 — PGCI-44: Postgres suite runs non-skip in CI + browser-refresh proof [Lane C]
- **Evidence:** only remaining persistence gap (`WHY.md:60`: route handlers invoked directly, browser-driven refresh against real PG never done); skip site `tests/persistence-live.test.mjs:20,23` (`sprint/07-qa.md:61-65`); spec `sprint/02-plan.md:236-244` (Phase 1.5: CI PG service, must be 6/6 not skip); TODO claims route-level proof (`TODO.md:83`).
- **Impact:** bug-risk · DX · **Effort:** M · **Dep:** 1, 2 (loader invocation must be stable first).
```
You are PGCI-44 (CI Engineer). Build /Users/yaeger/Desktop/winkit/apps/winkit/sprint/44-pgci.md: CI job spec (PG service + TEST_DATABASE_URL=... node --import ./tests/register-ts-loader.mjs --test tests/persistence-live.test.mjs) proven 6/6 non-skip locally against a disposable Postgres, PLUS the missing browser-driven refresh test against real PG (refresh mid-run, replay continues, IndexedDB/PG bundle parity). No production schema changes.
Verify: paste the 6/6 TAP summary + browser-refresh result, timeout 120 npm test exits clean (no post-suite hang), files fallback (no DATABASE_URL) still 503-offline correct.
```

**Lane map for the orchestrator:** A runtime = 1→7→8→9→17 (+10 parallel after 1). B security =
3, 4, 11, 14, 15 (all parallel after 1; 14 & 15 are single-owner daemon touches — serialize them).
C DX = 2, 5, 6, 18 (parallel after 1). D premium = 12→13→16 (strict chain). If an agent frees and
its lane head is blocked, take the next lane's head — never idle, never jump a Dep.

---

## 2) HARDENING TRACK — sequenced path to "unbreakable"

Each stage has a **gate**; a stage is not done until its gate output is pasted into its sprint report.
Stages map to queue items (numbers in brackets).

**H0 — Freeze the tree [1].** Split-commit the stranded bundle; one daemon owner, one root-config
owner (`sprint/10-integrator.md:63-69`); stage by explicit path, never `git add -A`
(`sprint/10-integrator.md:209`).
*Gate:* `git status` clean except `sprint/`; `git ls-files | grep winkit.mjs` = exactly
`public/winkit.mjs` (`sprint/02-plan.md:92`); master gate green
(`sprint/02-plan.md:67-76`: `npm ci`, per-file `node --check`, typecheck, lint, test, gauntlet,
both builds). Note: `node --check a b c` checks only `a` (`sprint/07-qa.md:85-87`) — always loop.

**H1 — Observability: see failures, leak nothing [3, 11].** Silent-catch strategy, in order:
(1) generate the authoritative inventory with QA's regex (`sprint/07-qa.md:145`), embedded-VM line
excluded; (2) bucket A/B/C/D per Item 3 — **A** intentional best-effort (optional JSON/state files,
`process.kill(pid,0)` liveness) gets a reason comment and *no code change*; **B** gets
log-at-debug naming the operation (never values/secrets); **C** (fallback alters security posture —
`auth.ts` secret-cookie, vault load, secret-proxy auth) gets context-rich errors; **D** removed.
(3) Files first by blast radius, not by count: `src/lib/server/*` → daemon secret-proxy/session/
pairing → `storage/agent/daemon.ts` (user-visible state loss) → the mechanical tail.
(4) ESLint `no-empty` with commented exceptions so new silent catches fail review.
*Gate:* wave-1 files have zero unclassified sites; `npm test` pass count identical before/after
(logging must not change behaviour); SECRETLOG-37 canary grep = 0 in all captured logs; pairing
link (boot print, 2-min TTL) treated as secret surface — 0600 logs, redacted in aggregators
(`sprint/01-scout-runner.md:171-173`).

**H2 — Contracts that cannot silently drift [4, 2, 5, 6].** Env contract (auditor exits 1 on any
undocumented `WINKIT_*`; `.env.example` ⊇ source set, reviewed diff per
`sprint/10-integrator.md:189-199`); loader off DEP0205 (Item 2); artifact hygiene (tracked export
files = 0, both builds green, `src/app/api` restored); `sync:vm` wired + drift preflight (Item 6);
`engines` honoured (gate parses it, `sprint/15-preflight.md:9`).
*Gate:* clean-clone `npm ci` → preflight GO (`sprint/15-preflight.mjs`, lands as
`scripts/preflight.mjs` per `sprint/10-integrator.md:80,216`) → `npm test` with **0 DEP0205** →
both builds → `git status` clean after build.

**H3 — Runtime proof: supervision outside the process [7, 8, 9, 10].** Land ONE supervision story:
OS units (`sprint/08-service.md` generator → `scripts/service/` templates) **or** the Node
supervisor (`scripts/supervisor.mjs`) calling preflight as `ExecStartPre` — decide at H0, never
both competing (`sprint/15-preflight.md:30-46`, `sprint/01-scout-runner.md:181-183`: no in-process
watchdog as primary mechanism). Then: `/health` readiness (7), external run-silence watchdog wired
to escalation (8), read-only VM health probe (9), provider probe-and-exclude at boot (10).
Restart policy: backoff 10s→5min, max-restarts window then stop-and-page
(`sprint/01-scout-runner.md:164-167`, `sprint/08-service.md:90-94` StartLimitBurst).
*Gate:* drill suite green — `kill -9` daemon mid-run restarts unaided with session+schedule
survived (`sprint/13-drills.mjs` pattern), induced CC hang escalates within one watchdog window,
`docker kill` idle workspace restores, kill-during-run never recycles under lock.

**H4 — Security closure [15, 14, probes].** Seccomp allowlist swap with live checklist (15); vault
mirror into `shared/` behind parity, disk bytes unchanged (14); re-run attack probes
(`sprint/12-probes.mjs`, 65/65) after any daemon-surface change and re-adjudicate the three
documented exceptions (`sprint/12-probes.mjs:53-57`: top-level navigate, `no-cors` subresources,
absent-Referer iframe) — **any new state-changing GET or `no-cors` endpoint inherits a bypass and
fails review**; `npm audit` moderate chain fixed by targeted drizzle-kit/esbuild upgrade, never
`audit fix --force` (`sprint/07-qa.md:222-227`).
*Gate:* `docker inspect` shows new seccomp; probes 65/65 with exceptions re-signed; audit chain
named-package-only fix recorded.

**H5 — Endurance proof [17, 18, fuzz/flake hygiene].** 24h soak numbers (Item 17) = the Phase-0 exit
gate (`sprint/02-plan.md:153-174`: no features/refactors beyond 0.0 until green — Items 12–16 are
premium work that must not starve H3/H5); PG suite 6/6 non-skip in CI (18); seeded fuzz sweep
(`sprint/19-fuzz.mjs`, fixed seeds in CI, repro JSON on failure); flake baseline via
`sprint/20-testwatch.mjs --runs 3` (flaky = warn, hard FAIL = exit 1).
*Gate:* soak report meets every `sprint/02-plan.md:158-161` number; gauntlet 100/100 after soak;
cold-boot drill <10 min to first tool call (`sprint/02-plan.md:165-171`).

**H6 — Phase gate, decided with evidence [post-soak].** Finish-or-delete hosted VPS and pick
krunkit-vs-fleet-view **only** at the soak exit (`sprint/02-plan.md:267-291`): VPS passes shortened
4h soak or the toggle is deleted — no third state. Record rejections with the evidence that
rejected them. *Gate:* decision packet exists; unchosen options closed, not lingering.

---

## 3) CREATIVE FRONTIER BETS (3 swings, smallest first slice each)

**Bet A — Wink Radar as mission control (one status story, drawn).** The cockpit already polls
everything needed; it just tells the story three ways (`sprint/03-design.md:227-247`). The Radar
(`sprint/03-design.md:349-449`) turns the canonical status view-model into the brand's own wink
constellation — centre VM node, subsystem ring, fleet outer ring, sweep only while transitioning —
in the VmScreen off-state and as a compact strip when running. This is frontier-feel with zero new
data: honest, keyboard/screen-reader correct, mobile chip-list fallback. *Smallest runnable slice:*
Item 12's statusView + Item 16's P0-3 global run pill in TopBar (`● Running · turn 0:42` /
`Waiting for your approval` / `24/7 · cycle 3`) — one pill, no radar art yet. *Kill criterion:* if
the pill doesn't make status glanceable in a 5-second test, the full radar won't either — stop at
the pill.

**Bet B — Run Replay Filmstrip: watch your agent's week like film.** Every run already leaves a
durable, monotonic-`seq` journal (`~/.winkit/runs/<id>.ndjson` + checkpoints,
`sprint/05-vm-doctor.md:62-85`) and `sprint/22-journal.mjs` already parses it — but a user can only
experience a run live. A scrubbable filmstrip (reuse `CheckpointTimeline`/`TimeTravelBar` +
`/runs/:id/stream?after=<seq>`, `sprint/02-plan.md:301-304`) makes 24/7 autonomy *reviewable*:
scrub to any seq, see checkpoint markers, diffs, HITL moments, and one-click "resume from here"
using the journal's captured `sessionId` (`sprint/08-service.md:296-301`). *Smallest runnable
slice:* a standalone `sprint/45-filmstrip.html`+`sprint/45-filmstrip.js` reading one real
`~/.winkit/runs/*.ndjson` via the sprint/22 parser — timeline scrubber, checkpoint ticks, copyable
`--resume` command. Read-only, zero daemon surface. *Kill criterion:* if real journals don't render
readably at seq granularity, fix the 22-journal parser first; don't build UI on sand.

**Bet C — Shareable Runtime Profiles (take the TopographicField public).** The 12-attribute
compiler already fingerprints a whole agent personality (`compileAgentConfig()` FNV-1a +
`inspectorSummary`, `WHY.md:50`), but the surface that shows it (`TopographicField` via
`AgentAttributesPanel`) is **unmounted** (`sprint/03-design.md:88,114`) — the creepiest dead asset
in the tree. Export/import a profile as portable data and winkit gains a shareable unit of agent
identity: "here's my paranoid 3am-deployer profile" as a link/file anyone can import and re-derive
identically (`sprint/02-plan.md:297-300`). *Smallest runnable slice:* `sprint/46-profile.mjs` CLI —
export a profile JSON from current settings, import into a scratch config, prove identical
fingerprint + plan round-trip. Then Item 12's status work decides mounting TopographicField
(P2-3, `sprint/03-design.md:339`). *Kill criterion:* fingerprint mismatch on round-trip = the
compiler, not the sharing, is the product to fix first.

---

## 4) WHAT TO STOP DOING (evidence says done, stale, or low-value — plainly)

1. **Stop staffing TODO §4 as open work.** `TODO.md:60-63` (Computer-Use Action Server, SoM/AT-SPI,
   Claude Code + browser-use in VM) is **built and live-verified** (`WHY.md:82-107`, Mac Docker live
   test 2026-12-13; `sprint/02-plan.md:14-17`). Rewrite §4 as hardening pointers; the only genuinely
   open item is pluggable app adapters → Phase-2 fallback (`sprint/02-plan.md:287-288`).
2. **Stop building a second 24/7 loop.** AutonomousSupervisor, sculptor/gradient, schedulerBoot,
   idle sweeper already exist inside the daemon (`sprint/02-plan.md:28-33`); supervision belongs
   *outside* the process (`sprint/01-scout-runner.md:181-183`). Harden, don't duplicate.
3. **Stop splitting the 13,647-line daemon this sprint.** Explicit non-goal
   (`sprint/02-plan.md:257-260`); extractions go to `shared/` behind parity tests only (Item 14).
   The 98,879-char embedded line (`public/winkit.mjs:9024`) is a sync-process problem (Item 6),
   not a refactor invitation.
4. **Stop blanket-rewriting silent catches.** 315 sites are mostly intentional best-effort
   (`sprint/07-qa.md:146-150`); triage-wave-1 only (Item 3). A mass edit would void soak evidence
   and break liveness probes that *should* swallow.
5. **Stop telling the status story three times — and stop prototyping a fourth.** TopBar/Telemetry/
   VmScreen vocabularies + `sprint/06-dashboard.html` + `sprint/18-radar.html` must converge on ONE
   mapper (Items 12/16). Radar wins; fold dashboard panels into the status popover or retire the
   file. Its default simulated data must never ship as if live (`sprint/06-dashboard.html` head).
6. **Stop promoting `scripts/dev.mjs` to production supervisor.** It runs `next dev`, forces
   loopback+autopair, and *exits* instead of restarting (`sprint/01-scout-runner.md:48,182`).
   Dev launcher stays dev-only.
7. **Stop running `scripts/sync-embedded-vm.mjs` blindly or hand-editing the embedded literal.**
   Run the *test*; sync deliberately, same commit as the `vm/` change
   (`sprint/01-scout-runner.md:71`, `sprint/10-integrator.md:103-108`).
8. **Stop using multi-arg `node --check`.** It silently checks only the first file
   (`sprint/07-qa.md:85-88`). Loop per file, always.
9. **Stop `npm audit fix --force`.** It downgrades drizzle-kit to a breaking version
   (`sprint/07-qa.md:226-227`). Targeted upgrade only.
10. **Stop trusting stale WHY/TODO claims.** Superseded and to be corrected in place
    (`sprint/02-plan.md:216-218`): "Docker not available in build environment" (`WHY.md:41` —
    disproven by the 2026-12-13 Colima live test, `WHY.md:98-110`); "`npm test` 754/754" at HEAD
    (false at HEAD, QA C1); advisory approval (`WHY.md:54` — replaced by PreToolUse holds,
    `WHY.md:87`); note-06 budget matrix (the tested formula is truth, `sprint/02-plan.md:252-255`).
11. **Stop extending stub tooling as if real.** `scripts/tournament.mjs` prints `{"bets":5}` and
    exits (`sprint/01-scout-runner.md:74`); `TournamentPanel.tsx` is a 22-line light-theme stub
    (`sprint/03-design.md:113`). Decide mount-or-delete with the other orphans (P2-3:
    `CampaignStudio` 781 lines + `SkillPackRunner` 544 lines unreachable,
    `sprint/03-design.md:107-118`) — invisible surface area helps nobody.
12. **Stop spawning new `sprint/` prototypes for problems already prototyped.** Landed-in-sprint
    inventory awaiting *integration*, not companions: 04 supervisor (→scripts/, Item 1), 05 doctor,
    08 service generator (→`scripts/service/`), 13 drills, 14 fleet-sim, 15 preflight
    (→`scripts/preflight.mjs`), 16 update train, 17 soak runner, 18 statusView/radar, 19 fuzz,
    20 testwatch, 21 release packer, 22 journal parser, 23 watchdog, 24 envaudit (superseded by
    Item 4), 25 dormancy v1. Next value is landing the top of this list via the queue above.
13. **Stop rewriting the README manifesto.** Leave it; add `docs/RUNBOOK.md` beside it
    (`sprint/02-plan.md:219-220,342`). Same for Next/React: no upgrade this sprint, never remove
    the generated `AGENTS.md` block (`sprint/02-plan.md:339,324`).

## Guardrails (do-not-touch, binding on every assignment above)

From `sprint/02-plan.md:326-342`: daemon security architecture (Host/Origin allowlist, pairing,
VNC tickets, secret-proxy/token design) and vault *disk bytes*; journal format + monotonic `seq` +
`/runs/:id/stream?after=`; shadow-checkpoint semantics (`preTurnSha`/`postTurnSha`); `vm.sock`
NDJSON + 0..1000 grid; HITL lock semantics; provider adapter parity contract; existing engines
(autonomous/sculptor/gradient/scheduler/LoopGuard/pool) — harden, never replace; `build-pages.mjs`
api-aside mechanics + Pages basePath + `cacheComponents`; secrets never printed/logged (fingerprints
only, `import:keys`/`seed:admin` patterns as-is).

---

*FINDER-26 — decisive queue for the orchestrator. 18 items, 4 lanes, every item gated. First freed
agent takes Item 1; nobody idles because lane heads are_dep-free after the freeze.*

---

## 5) FITNESS SCORECARD — genetic-evolution selection across the 10 lineages (FITNESS JUDGE, addition)

**Method (no scores from memory):** listed `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/` with
`ls -l` + `wc -l` (21,192 total lines across the tree at judging time), read each lineage's report
headers, and **re-ran the proof commands on this machine today**: `12-probes` 65/65 PASS ·
`13-drills` 14 PASS/0 FAIL/1 SKIP · `28-shutdown` 4/4 PASS · `14-fleet-sim` 50,466 checks/0 violations ·
`15-preflight` GO (0 blockers, 3 warnings) · `05-vm-doctor doctor` 12 pass/2 warn/0 fail ·
`24-envaudit` 110 vars/81 undocumented · `27-catchaudit` reconciles QA's daemon subset exactly (157) ·
`29-gitdoctor` live repo audit runs · plus `node --test`: 04-supervisor 4/4, 16-update 12/12,
18-statusview 16/16, 22-journal 17/17, 23-watchdog 10/10, 25-dormancy 4/4, 30-errors 17/17,
33-regression 1/1. All `sprint/*.mjs` pass `node --check`.

**Rubric (100/lineage):** Ships on disk, complete generations **25** · Tests/results verified
(judge-rerun or machine-quoted) **25** · Real-machine evidence (real daemon/home/docker/git, not
fixtures only) **20** · Bugs found in own work + self-correction **15** · Reporting honesty
(SKIP reasons, limitations stated, no silent rounds) **15**.

> ⚠ Numbering collision warning: concurrent builders landed `sprint/27-catchaudit` … `33-regression`
> *during* judging, while §1 prompts pre-assign `sprint/27…44` filenames. On dispatch, renumber
> each prompt to the next free sprint number (34+) — content and gates unchanged.

| Rank | Lineage | Ships /25 | Tests /25 | Real /20 | Self-corr /15 | Honesty /15 | **Total** | Tier |
|---|---|---:|---:|---:|---:|---:|---:|---|
| 1 | **Supervisor→Watchdog** | 25 | 24 | 18 | 13 | 14 | **94** | **PROMOTE** |
| 2 | **Scout→Preflight→EnvAudit** | 24 | 22 | 19 | 14 | 14 | **93** | **PROMOTE** |
| 3 | **VMDoctor→Fleet→Dormancy** | 23 | 23 | 19 | 12 | 14 | **91** | **PROMOTE** |
| 4 | **QA→TestWatch→CatchHunter** | 24 | 20 | 19 | 13 | 15 | **91** | **PROMOTE** |
| 5 | **Planner→Drills→Soak→Shutdown** | 21 | 23 | 18 | 13 | 14 | **89** | **PROMOTE** |
| 6 | Security→Probes→Fuzz | 20 | 21 | 18 | 9 | 14 | **82** | KEEP |
| 7 | Service→Update | 22 | 20 | 15 | 11 | 13 | **81** | KEEP |
| 8 | Designer→Radar→ErrorBanner | 23 | 21 | 12 | 10 | 13 | **79** | KEEP |
| 9 | Integrator→Release→GitDoctor | 19 | 15 | 16 | 13 | 12 | **75** | KEEP |
| 10 | Dashboard→Journal | 22 | 18 | 10 | 8 | 11 | **69** | **PROBATION / CULL-RECOMMENDED** |

(Tie at 91 broken by Tests subscore: VMDoctor 23 > QA 20.)

### One-line evidence per judgment

- **#1 Supervisor→Watchdog — 94 PROMOTE:** the only lineage whose sprint code *landed* outside
  `sprint/` (`scripts/supervisor.mjs` + `package.json:11-12` `supervise` scripts, untracked);
  04 (1,146 lines + 312-line test, judge-rerun 4/4) and 23 (720 + 345-line test, rerun 10/10,
  208-line report) are complete, tested generations — gets the highest-value assignments first.
- **#2 Scout→Preflight→EnvAudit — 93 PROMOTE:** three complete generations (01:217 lines read-only
  audit that caught the mid-audit rename; 15:322-line gate, judge-rerun GO; 24 expanded from a
  30-line v1 to a 324-line auditor + generated 128-line env reference, judge-rerun 110 vars/197 files)
  with exemplary secret-name-only discipline.
- **#3 VMDoctor→Fleet→Dormancy — 91 PROMOTE:** real-host doctor run (12/2/0, judge-rerun), fleet-sim
  importing the daemon's *real* policy (50,466 checks, 0 violations, judge-rerun), dormancy
  copy-never-delete safety contract with 4/4 tests (judge-rerun); docked for emergent gen-4
  `32-restore.mjs` (326 lines) shipping with no report/test.
- **#4 QA→TestWatch→CatchHunter — 91 PROMOTE:** best honesty in the tree (07's Run1-vs-Run2
  state-change disclosure, 754/0/1 machine run); CatchHunter (27) reconciles its 349 vs QA's 315
  like-for-like and admits its no-AST limits — docked only because the judge did not re-run the
  full 755-test suite today.
- **#5 Planner→Drills→Soak→Shutdown — 89 PROMOTE:** drills (judge-rerun 14/0/1 with bold SKIP
  reason) and shutdown (judge-rerun 4×PASS, sha256 state hashes, false-orphan investigated and
  re-instrumented honestly) are gold-standard proof work; docked 4 ship points because the 24h
  soak generation is still demo-only (reports on disk: 12.5s chaos, 60.1s minimal, 0 anomalies).
- **#6 Security→Probes→Fuzz — 82 KEEP:** probes 65/65 (judge-rerun) with the three intentional
  exceptions documented, not hidden (`12-probes.md:53-57`); fuzzer is rigorous (1,238,931 checks,
  2 seeds cross-verified) BUT it found 931 failures in the *target* and its follow-up generation
  `33-regression.mjs` is a 9-line, 1-test stub with no report — poor closure, hence Self-corr 9.
- **#7 Service→Update — 81 KEEP:** 08 generator validates every emitted unit and plainly never
  installs; 16 update train is dry-run-default with 12/12 tests (judge-rerun); docked because
  nothing was ever installed/run for real and gen-3 `31-backupdrill.mjs` (450 lines) references a
  `sprint/31-backupdrill.md` that does not exist.
- **#8 Designer→Radar→ErrorBanner — 79 KEEP:** deepest audit in the tree (03:466 lines, counted
  evidence) and two tested prototypes (18:16/16, 30-errors:17/17, judge-rerun) — but Real=12:
  nothing has landed in `src/` (statusView, radar, error taxonomy are all still sprint-only,
  radar demo runs a labelled mock poller). KEEP means: next round = *landing* Items 12/13/16,
  no new prototypes.
- **#9 Integrator→Release→GitDoctor — 75 KEEP:** integrator gen is plan-only by honest design
  (10: 248+159+369 lines of specs); Release genuinely pack/tamper-tested a temp bundle, found and
  fixed its own porcelain-trim bug, and honestly did *not* run `--apply-bump`; docked because
  GitDoctor gen-3 ships `29-gitdoctor.mjs` (386 lines, live audit works — judge-rerun) whose
  referenced `sprint/29-gitdoctor.md` is missing and which has no test file.
- **#10 Dashboard→Journal — 69 PROBATION/CULL-RECOMMENDED:** Journal code is strong (22:393 lines,
  player parity-tested, judge-rerun 17/17) but the lineage has **no report .md in either
  generation**, Dashboard gen-1 defaults to a simulated feed with zero tests and zero real-feed
  proof, and `22-player.js` is a hand-mirrored copy of the parser (drift risk its own header
  admits) — weakest real-machine evidence of any lineage.

### 🚩 Silent / no-output rounds flagged (named plainly)

1. **`sprint/33-regression.mjs` — 9 lines, 1 test, no report.** A minimal stub covering 1 of the
   fuzzer's finding classes (`planGpu` strict-nvidia) out of 931 failures. Silent incomplete round;
   belongs to Security→Probes→Fuzz gen-3 and is its worst gap.
2. **Missing reports referenced by shipped code:** `sprint/29-gitdoctor.md` (referenced at
   `29-gitdoctor.mjs:5`), `sprint/31-backupdrill.md` (referenced in `31-backupdrill.mjs` header),
   `sprint/22-journal.md`, `sprint/32-restore.md` — all absent on `ls`. Code without its report =
   unverifiable round.
3. **Numbering holes:** no `09-*` or `11-*` exists at all (sequence gaps, unclaimed).
4. **Soak 24h round never fired:** `17-soak-report*.json` cover 12.5s and 60.1s only. Honestly
   labelled demo/minimal — not dishonesty, but the generation is unshipped (Item 17 exists for this).
5. **Dashboard gen-1 (`06-*`):** 358+1,166 lines, no .md, no test, simulated-by-default. Output
   exists; *evidence* does not.

### Exact next-role assignment for the #1 lineage (Supervisor→Watchdog, 94)

```
You are SUPERVISOR-LEAD (promoted lineage Supervisor->Watchdog, fitness 94 in sprint/26-backlog.md §5). Lead backlog Items 7+8: build the /health readiness spec (sprint/33-health.md) and wire sprint/23-watchdog.mjs into scripts/supervisor.mjs escalation (sprint/34-watchdog-wiring.md) — external-first, report-only watchdog, /ping byte-compatible, zero secrets in health payloads. Renumber sprint filenames to the next free numbers on dispatch if 33/34 are taken.
Verify: induced-hang drill (alive->silent->stalled transitions + webhook payload) and /health probe matrix (200 loopback / 421 foreign Host) executed and quoted; 04-supervisor + 23-watchdog tests still green (judge baseline 4/4 and 10/10); no source edits outside sprint/ in your round.
```

### Cull criteria for the bottom lineage (Dashboard→Journal, 69 — PROBATION)

Probation terms, all measurable next round: **(a)** ship `sprint/22-journal.md` (or its renumbered
successor) documenting format, parity contract, and limits; **(b)** real-machine proof — parse a
real `~/.winkit/runs/*.ndjson` of ≥1,000 frames end-to-end with quoted output (seq-monotonic check
included), not fixtures; **(c)** Dashboard is either wired to real endpoints with a quoted live run
or formally retired in writing (which §4-stop-5 already recommends). **Cull trigger:** if the next
round produces another simulated-only or report-less artifact, cull the lineage — fold the
22-journal parser into Planner→Drills→Soak→Shutdown (the journal owners) and reassign its agents
to Items 16/17. One strong test suite (17/17) does not save a lineage that cannot show real-world
evidence or write its own report.
