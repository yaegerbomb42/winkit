# PREFLIGHT BUILDER-15 — Cold-Start GO/NO-GO Gate

**Gate:** `/Users/yaeger/Desktop/winkit/apps/winkit/sprint/15-preflight.mjs` (322 lines, 19,931 bytes; pure Node builtins: `fs/net/os/path/child_process/url` only).
**Implements:** `sprint/01-scout-runner.md` §4.3 preflight recommendations. Scout §2.1/§2.3/§2.6 explain *why* checks 2/3/5 exist.
**Run:** `node sprint/15-preflight.mjs [--json] [--deep] [--root <dir>] [--home <dir>]` — exit `1` iff any FAIL; final line `VERDICT: GO (0 blockers[, n warnings])` / `VERDICT: NO-GO (n blockers)`. Fixed row order, no timestamps (byte-stable for a given machine state).

## Pinned recommendation (check 1)

**Node `>=20` required, 22 LTS recommended.** `package.json` declares no `engines` today, so the gate requires `>=20` and WARNs `node.engines` (unpinned) with the exact fix line. If `package.json` later gains `engines.node`, the gate parses its `>=N` floor and enforces *that* instead. Host today: `node v26.12.0` → PASS.

## The 8 checks (17 rows, deterministic order)

| # | Rows | PASS / WARN / FAIL semantics |
|---|---|---|
| 1 | `node.version`, `node.engines` | FAIL below pinned floor; WARN when unpinned in `package.json`. |
| 2 | `daemon.path`, `daemon.stray-root`, `syntax.node-check` | FAIL if `public/winkit.mjs` missing (scout §2.1) or any `node --check` spawn fails (daemon + all `scripts/*.mjs`, failures named). WARN on stray root `winkit.mjs`. |
| 3 | `daemon.import` | Spawns child `node --input-type=module -e import(<daemon URL>)` with isolated tmp `WINKIT_HOME`, 15 s timeout; PASS prints export count (406 today) proving `../shared/*` + `../vm` resolution and that `IS_MAIN` kept the server off. FAIL reports child exit + `e.code`. WARN-skip (not double-blocker) when daemon missing. |
| 4 | `deps.node_modules`, `build.next` | FAIL with exact fix `npm ci` (from app root) if `node_modules/next/dist/bin/next` absent — gate never installs. WARN-only if `.next/BUILD_ID` absent (prod needs `npm run build`; dev doesn't). |
| 5 | `ports.3000`, `ports.7777` | TCP probe (800 ms, dev.mjs-style) + HTTP: 7777 free→PASS, winkit `/ping` (`winkit:true`)→PASS reuse, else FAIL foreign-owned. 3000: free→PASS, HTTP-answering→PASS (assumed Next web), winkit-ping-on-3000→WARN wrong-port, TCP-only→FAIL. |
| 6 | `state.root`, `state.disk`, `state.backup` | Root = `$WINKIT_HOME`‖`~/.winkit`: exists+writable PASS; missing-but-creatable WARN; file/not-writable FAIL. `fs.statfsSync` free space `<2 GiB`→FAIL with sizes. Recursive size `>50 MiB` + no sibling `winkit*backup*|winkit*bak*` dir→WARN with exact `tar` snapshot command. |
| 7 | `env.contract`, `env.unknown`, `env.required` | Parses `.env.example` (commented keys count as documented; 18 today). Keys in `.env*` but undocumented→WARN (**names only, values never retained/printed** — verified against a planted secret, §Verification). `WINKIT_ADMIN_EMAIL`/`WINKIT_ADMIN_PASSWORD` (the only vars `.env.example:4-6` says to put real values in `.env.local`) missing/empty in files *and* process env→WARN (app still runs; `seed:admin` will fail). Missing `.env.example`→FAIL. |
| 8 | `embedded.sync.presence` (+`embedded.sync.deep` only with `--deep`) | Presence: test file exists and asserts `EMBEDDED_VM_FILES`/`sync-embedded-vm`. Deep: spawns `node --test tests/embedded-vm-sync.test.mjs` (60 s); FAIL fix is the operator-decision `node scripts/sync-embedded-vm.mjs` (mutating — gate never runs it). |

JSON (`--json`): `{gate, verdict, blockers, warnings, meta{root,winkitHome,deep,node,pinnedNode,recommendedNode}, checks:[{name,status,detail,fix}]}` — same order, same semantics.

## How it slots into cold-start (scout §4.1–4.3)

The gate is a **start-time precondition, not a supervisor**: it answers “may the units start on *this* host right now?” then exits. Restart/health remains the unit's job (scout §4.2–4.3).

**systemd (VPS):** run it as `ExecStartPre` on the daemon unit (and web unit if separate). A FAIL (exit 1) prevents start; the unit enters failed state instead of crash-looping the daemon — exactly the scout §4.3 “stop and page” behaviour.

```ini
[Service]
WorkingDirectory=/opt/winkit/apps/winkit
EnvironmentFile=/opt/winkit/apps/winkit/.env.local
ExecStartPre=/usr/bin/node /opt/winkit/apps/winkit/sprint/15-preflight.mjs --json
ExecStart=/usr/bin/node /opt/winkit/apps/winkit/public/winkit.mjs http://127.0.0.1:3000 --no-open
Restart=on-failure
RestartSec=5
StartLimitBurst=5
StartLimitIntervalSec=600
```

**launchd (this macOS host):** a `ProgramArguments` preflight job, or embed via a wrapper `Program` that runs preflight then `exec`s the daemon only on exit 0; `KeepAlive` with `ThrottleInterval` mirrors the restart cap. Log both outputs (rotation per scout §4.4 — note preflight `--json` output contains no secrets by construction).

**Node supervisor (`sprint/04-supervisor.mjs`, already in tree):** spawn preflight once before spawning children; on NO-GO, alert + exit non-zero instead of starting half a stack. Its documented `./winkit.mjs` fallback is precisely what `daemon.stray-root` + `daemon.path` guard. Order per scout §4.1: preflight → daemon → wait `/ping` → web. Re-running preflight on supervisor *restart* is safe: check 5 distinguishes free / winkit-owned (reuse) / foreign (FAIL) instead of false-alarming on a healthy already-running daemon.

**Upgrade path (scout §4.5):** stop units → snapshot `~/.winkit` (gate's `state.backup` WARN is the reminder; it clears once a sibling backup dir exists) → `npm ci` → preflight (shallow) → build → preflight `--deep` → start units.

## Real run output — this machine, today (2026-12-15)

`node --check sprint/15-preflight.mjs` → OK. Default run (daemon from another agent's supervisor was live on 7777; web 3000 free):

```
WINKIT PREFLIGHT  root=/Users/yaeger/Desktop/winkit/apps/winkit
state=/Users/yaeger/.winkit  node=v26.12.0 (pinned >=20)  deep=false
------------------------------------------------------------------------
PASS node.version           node v26.12.0; pinned requirement >=20 (22 LTS recommended); package.json has no engines field  | fix: none required
WARN node.engines           package.json declares no engines.node (unpinned)  | fix: add "engines": { "node": ">=20" } to package.json so every host resolves the same floor
PASS daemon.path            public/winkit.mjs exists (760331 B)  | fix: none required
PASS daemon.stray-root      no stray root winkit.mjs  | fix: none required
PASS syntax.node-check      node --check OK on 12 file(s) (daemon + scripts/*.mjs)  | fix: none required
PASS daemon.import          child import OK (IMPORT_OK exports=406); ../shared + ../vm resolution proven, IS_MAIN prevented server start  | fix: none required
PASS deps.node_modules      node_modules present and node_modules/next/dist/bin/next exists  | fix: none required
WARN build.next             .next/BUILD_ID absent (no production build; dev/.next cache does not count)  | fix: for production run `npm run build` before `next start`; dev mode (npm run dev) does not need it
PASS ports.3000             port 3000 free  | fix: none required
PASS ports.7777             port 7777 already serving winkit /ping (daemon running; reuse, do not double-start)  | fix: manage it via its supervisor unit; a cold start should reuse or cleanly stop it first
PASS state.root             /Users/yaeger/.winkit exists and is writable  | fix: none required
PASS state.disk             130.19 GiB free of 926.35 GiB on the state-root filesystem (need >= 2.00 GiB)  | fix: none required
WARN state.backup           /Users/yaeger/.winkit is 110.2 MiB (> 50.0 MiB) and no sibling backup dir (winkit*backup*/winkit*bak*) found in /Users/yaeger  | fix: snapshot before upgrade/cold-start, e.g.: tar -czf "/Users/yaeger/winkit-backup-$(date +%F).tgz" -C "/Users/yaeger" ".winkit"
PASS env.contract           .env.example documents 18 variable(s) (commented examples included)  | fix: none required
PASS env.unknown            no .env* files present (defaults apply)  | fix: none required
WARN env.required           required-for-admin var(s) missing/empty everywhere: WINKIT_ADMIN_EMAIL, WINKIT_ADMIN_PASSWORD (app still runs; seed:admin will fail)  | fix: set WINKIT_ADMIN_EMAIL and WINKIT_ADMIN_PASSWORD in .env.local (gitignored) per .env.example:4-6, then run: npm run seed:admin
PASS embedded.sync.presence embedded-vm-sync test present and asserts EMBEDDED_VM_FILES vs vm/ sources  | fix: none required
------------------------------------------------------------------------
VERDICT: GO (0 blockers, 4 warnings)     exit=0
```

Verification beyond the default run (all executed):

- `--json` → parses cleanly: `{verdict:"GO", blockers:0, warnings:4, checks:17, meta:{node:"v26.12.0", pinnedNode:">=20", deep:false}}`, exit 0.
- `--deep` → adds `PASS embedded.sync.deep  node --test tests/embedded-vm-sync.test.mjs passed (pass 1)`; still `GO (0 blockers, 4 warnings)`, exit 0.
- **FAIL-path fixture** (disposable tree in tmp: missing daemon, stray root `winkit.mjs`, broken `scripts/bad.mjs`, no `node_modules`, home-is-a-file, undocumented env var, missing sync test): `VERDICT: NO-GO (5 blockers, 5 warnings)`, **exit 1**; engines `>=22` honoured from fixture `package.json`; planted env *value* confirmed absent from `--json` output (`grep -c` → 0) — names-only invariant holds.
- Incremental build as instructed: minimal v1 (checks 1–2) ran `GO (0 blockers)` exit 0 and was read back before expanding in place to the full gate above.

**Today's honest verdict: GO for a dev cold-start; NO-GO-as-prod until the 4 warnings are owned** — pin `engines`, run `npm run build`, snapshot `~/.winkit` (110 MiB, no sibling backup), and set the two admin vars + `seed:admin` if accounts matter. None of those require editing app source outside `sprint/15-*` by this builder.
