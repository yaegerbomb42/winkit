# 112 — Service install: launchd supervision of the winkit supervisor

Installs the production supervisor (`scripts/supervisor.mjs --mode prod`,
which itself runs daemon+web children) as a per-user launchd LaunchAgent —
wrapping BUILDER-08's generator rather than forking it. **This builder ran
`plan` only against the real machine; no service was installed or loaded**
(proof: `~/Library/LaunchAgents/com.winkit.supervisor.plist` absent and
`launchctl print gui/501/com.winkit.supervisor` → “Could not find service”).

```bash
node sprint/112-serviceinstall.mjs plan                        # zero-write preview + preflight
node sprint/112-serviceinstall.mjs apply --confirm-install     # install + bootstrap (starts it!)
node sprint/112-serviceinstall.mjs apply --confirm-install --start   # + one explicit kickstart
node sprint/112-serviceinstall.mjs uninstall --confirm
node sprint/112-serviceinstall.mjs plan --direct               # 08's daemon-direct unit instead
```

Reuse: `buildConfig`/`buildLaunchdPlist`/`validatePlist`/`xmlEscape` are
**imported from `./08-service.mjs`** (its exports). The supervisor plist is
generated around 08's config machinery (node path resolution incl. the
Homebrew-stable symlink fix, env allowlist passthrough, log paths) with
`ProgramArguments = [node, scripts/supervisor.mjs, --mode, prod]`; `--direct`
emits 08's daemon plist verbatim. Rejected alternatives considered:
subprocessing the 08 CLI and string-rewriting its plist XML (fragile, loses
validation), or forking plist generation (drift from 08).

## Real plan run (quoted, read-only)

```
SERVICE INSTALL PLAN 112 — label=com.winkit.supervisor direct=false verdict=GO-WITH-NOTES
target: ~/Library/LaunchAgents/com.winkit.supervisor.plist
program: /opt/homebrew/bin/node …/apps/winkit/scripts/supervisor.mjs --mode prod
  GO             entry-file       scripts/supervisor.mjs (node --check ok)
  GO             node-binary      /opt/homebrew/bin/node (v26.12.0)
  NOTE           port-7777        daemon 7777: /ping winkit:true version=0.2.0 — will conflict …
  GO             port-3000        web 3000: free
  GO             port-7799        supervisor-status 7799: free
  GO             disk-space       ~139 GB free
  NOTE           generator-warning  ~/.winkit/logs does not exist yet; create it before installing
```

Honest probe semantics (15-preflight pattern): 7777 is **owned-by-winkit**
today (your live standalone daemon answers `/ping`), reported as a NOTE, not
“free”. Installing is still safe (files only), but the moment bootstrap
starts the supervisor, its daemon child will fail to bind 7777 and
restart-loop until you stop the standalone daemon. Ports 3000/7799 are free.

## Why this layering is correct (supervisor-of-children under launchd)

launchd supervises **one** process well: respawn on crash, start at login,
log capture. Child *coordination* — health checks with `/health`→`/ping`
fallback, exponential-backoff restarts under a max-restarts window, sized log
rotation, single-instance lockfile, graceful group shutdown — is the
supervisor's job (`scripts/supervisor.mjs`). Putting two launchd units
(daemon + web, 08-style) instead would duplicate that logic in launchd
plists, lose the supervisor's health/log/restart policy, and let the two
units race on ports/order at boot. The recursion risk is bounded:
launchd `KeepAlive{Crashed}` + `ThrottleInterval=10` respawns a dead
supervisor → it starts fresh children under its own restart budget; a
supervisor that crash-loops shows up in `supervisor.err.log` and launchd's
10s throttle makes the loop slow and visible rather than silent. If that
ever bites, `--direct` mode (08's daemon-only unit) is the documented escape
hatch, at the cost of supervisor health/rotation features.

**Install = go-live:** the plist has `RunAtLoad=true`, so `launchctl
bootstrap` *starts* the supervisor immediately (Plan output and apply output
both say this). `--start` adds exactly one `kickstart -k` afterwards —
redundant-but-explicit, never a loop. There is deliberately no
loaded-but-stopped middle state in this tool.

## Apply / uninstall safety

- `plan`: zero writes (asserted in tests: no plist, no `launchctl`/`plutil`
  invocations), secret-shaped env values masked in display (`<redacted:present>`)
  and — because env comes from 08's non-secret allowlist — planted secrets
  (`WINKIT_VPS_TOKEN`, `MY_SECRET_TOKEN`) never appear in plan text *or* the
  generated plist (test-asserted byte absence).
- `apply` requires `--confirm-install`; runs preflight (NO-GO refuses before
  any write); validates the plist with 08's checker; refuses a differing
  existing target (identical existing = **SKIP**, idempotent, no re-bootstrap);
  writes atomically (tmp+rename, 0644) after `mkdir -p` of target + log dirs;
  `plutil -lint` (real parser; structural-only label if `plutil` is absent);
  `launchctl bootstrap` — on failure it attempts `bootout`, unlinks the plist,
  prints the exact rollback commands, exits 1.
- `uninstall --confirm`: only touches a plist carrying our
  `winkit-serviceinstall:1` marker (or, in `--direct` mode, byte-identical to
  the regenerated 08 plist); bootouts if loaded, unlinks, then verifies
  (print fails + file gone). Foreign plists are refused untouched.

## Operator runbook

```bash
# 0. Preview (zero writes):
node sprint/112-serviceinstall.mjs plan

# 1. Stop any standalone daemon/web you started by hand (port conflicts above):
#    (quit your dev daemon on 7777 / web on 3000 first)

# 2. Install (this STARTS the supervisor via RunAtLoad):
node sprint/112-serviceinstall.mjs apply --confirm-install

# 3. Verify:
launchctl print gui/$(id -u)/com.winkit.supervisor | head -20
curl -fsS http://127.0.0.1:7799/health     # supervisor status: children up
curl -fsS http://127.0.0.1:7777/ping       # daemon child
tail -f ~/.winkit/logs/supervisor.out.log ~/.winkit/logs/supervisor.err.log

# 4. Reboot-survival check: reboot, log back in, repeat step 3 without
#    touching anything; also confirm logs/ children files are rotating
#    (supervisor owns <workdir>/logs rotation).

# Rollback / uninstall:
node sprint/112-serviceinstall.mjs uninstall --confirm
```

## Limits

- **macOS single-user launchd only.** Systemd remains the 08 generator's
  domain (generate units there, install manually); a systemd mode for this
  installer is a follow-up, not forked here.
- `--target-dir`/`--home` overrides exist for testing/staging; production
  defaults are the real `~/Library/LaunchAgents` and `~/.winkit`.
- Preflight port identity is heuristic (ping/health response shapes), read-only
  probes with short timeouts — a foreign process mimicking those shapes
  would read as owned; the apply's confirm flag is the human gate.
- Supervisor health itself is `scripts/supervisor.mjs`'s contract (its own
  tests); this installer only guarantees the unit that launches it.

## Tests

`node --test sprint/112-serviceinstall.test.mjs` — **7/7 pass** against fake
`launchctl`/`plutil` executables on a temp PATH (state-recording stubs):
plan zero-writes + secret absence, apply writes/lints/bootstraps once with
0644 + marker + no secrets, idempotent re-apply SKIP (bootstrap count stays
1), `--start` = exactly one kickstart, confirm-flag refusals, differing-plist
refusal (content untouched), uninstall-ours verified-absent, foreign-plist
refusal (file and loaded state untouched). Real launchd was never invoked.
