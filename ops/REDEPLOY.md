# Redeploy verification — one-operator checklist

Live lag is the top blocker: merged ≠ deployed ≠ live-proven. This page is
the single path from "main moved" to "live proven", plus the exact prompt to
hand the Mac/VPS operator. Canonical rules stay in `ops/AGENTS.md`.

State at writing (2026-12-21, verified read-only from the Muse VM):
`main` `515b5976`, live daemon `eb1ba90` `vmAttach:false`, site root 200 but
OLD UI, `llms.txt` 200, `og.png` 404, mission-workspace 404 at both paths,
VM/Claude routes 401 (mounted). `make verify-live` = FAIL 4 · PASS 3 · SKIP 1.

## What "redeployed" must prove (`node ops/scripts/vps.mjs verify`)

| Check | PASS means | Known trap |
|---|---|---|
| `daemon:health` | `/health` commit == expected `origin/main` | health 200 at an old commit hid an 83-commit lag |
| `daemon:vm-attach` | reported always; PASS only if `vmAttach:true` | `false` = computer flag off; SKIP by default, FAIL with `--expect-vm-attach`. Health PASS never proves a live VM screen |
| `site:root` | 200 **with current VM-UI markers** (`Start the work. Walk away.` + `computer-screen`) | old root already has `computer-screen`; 200 alone is the old UI |
| `site:llms` / `site:og` | `llms.txt` and `og.png` both 200 (og = `image/png`) | og 404 hid behind a green root |
| `site:mission-workspace` | 200 + workspace marker at `/mission-workspace/` **or** `/apps/winkit/mission-workspace/` | source exists (`apps/winkit/src/app/mission-workspace`) but the static export was never rebuilt, so no redeploy of a stale export can surface it — rebuild + merge the export first |
| `daemon:vm-route` / `daemon:claude-route` | `/computer/state`, `/claude/state` 200 or 401/403 (mounted) | 404 = route missing; 401 proves mounting, not a working session |

`make doctor` (or `vps.mjs doctor --public`) grades the same content plus
TLS/exposure/containers. Doctor FAILs on deploy lag, old-UI root, og and
mission 404s. A blocked direct-TLS probe with working HTTPS is WARN
(expiry unknown from that network), not a cert FAIL.

Exit codes: verify/release `0` PASS · `1` FAIL · `2` UNCERTAIN/SKIP.
Never report a release from a dry-run, a 200, or a merge.

## One-operator rules

1. **One operator at a time** on the Mac checkout and the VPS. `release`
   takes an atomic lock dir `~/winkit-release/deploy.lock.d` on the VPS and
   refuses if it exists. If it is stale (crashed deploy), confirm no deploy
   is running before removing it — the error message prints the exact check.
2. Deploy only through `ops/scripts/vps.mjs` (`release` / `deploy`), never
   hand-copied files, never the NPM UI. **Never touch/recreate `55.conf`**
   (hand-written sslip host) or the file-managed `60/61.conf`.
3. Clean checkout, `HEAD` == `origin/main` at deploy start; record that SHA
   and verify against it. If main moves mid-deploy, finish verifying the
   recorded SHA, then re-run for the new main — do not chase it mid-flight.
4. No secrets printed or committed; VPS `.env` stays on the VPS. Enabling
   `WINKIT_RUNNER_VM_ATTACH=1` is a deliberate operator decision, not a
   redeploy side effect.
5. **Do not re-run `release` after a failed verify without rolling back
   first** — the snapshot step would record the broken site as "previous".
6. Rollback: `vps.mjs rollback --dry-run`, then `vps.mjs rollback`. It
   restores the site snapshot + previous daemon commit and verifies with
   `--profile rollback` (new-surface checks SKIP: the old state may predate
   og/mission/new UI). `--auto-rollback` on release does this on FAIL.

## Checklist (operator, in order)

```bash
cd ~/Desktop/Winkit            # Mac checkout; confirm no other operator
git fetch origin main && git checkout main && git pull --ff-only
git status --porcelain         # must be empty
SHA=$(git rev-parse origin/main); echo "$SHA"
test -f apps/winkit/mission-workspace/index.html && echo export-ok || echo STOP-export-stale
ssh yaeger-vps hostname        # must answer; else STOP (see ops/AGENTS.md)
node ops/scripts/vps.mjs verify --expect-commit "$SHA"   # before-state, save output
node ops/scripts/vps.mjs release --dry-run               # read the plan
node ops/scripts/vps.mjs release --mode repo --auto-rollback
node ops/scripts/vps.mjs verify --expect-commit "$SHA"   # must be PASS
node ops/scripts/vps.mjs doctor --public
```

Then screenshot `https://winkit.live/` (VM panel visible beside the bar) and
open the mission-workspace URL that verify passed. Report: deployed SHA,
verify + doctor output verbatim, screenshot, `vmAttach` value, and whether
rollback material (`~/winkit-release/last.json`, `~/winkit-site-prev`)
exists. Anything short of verify PASS is reported as NOT DEPLOYED / NOT
LIVE-PROVEN with the failing checks named.

If `STOP-export-stale`: stop. The export rebuild is its own PR (rebuild
`apps/winkit`, confirm `apps/winkit/mission-workspace/index.html` exists and
drift/smoke gates pass, merge), then restart this checklist from the new
main. Deploying anyway ships everything except mission-workspace and verify
stays FAIL — that partial state must never be called done.

## Exact Mac prompt (copy-paste, forward as-is)

```text
REPO: https://github.com/yaegerbomb42/winkit — Mac checkout ~/Desktop/Winkit.
You are the ONE operator for this deploy. Read ops/AGENTS.md and
ops/REDEPLOY.md first; they outrank this prompt if they conflict.

WHAT WE'RE BUILDING: Winkit is merged far ahead of what is live. Live daemon
is an old commit with vmAttach:false, the root still serves the old UI,
og.png and mission-workspace 404. Your job is one clean redeploy of current
main to the Oracle VPS and proof it landed — not new features.

BUILD (exactly this, in order):
1. Confirm no other operator is deploying (ask if unsure). Never touch the
   Nginx Proxy Manager UI and never edit/recreate 55.conf, 60.conf or
   61.conf. Never print or commit secrets; the VPS .env stays on the VPS.
2. cd ~/Desktop/Winkit && git fetch origin main && git checkout main &&
   git pull --ff-only && git status --porcelain   (must print nothing;
   if dirty, STOP and report — do not stash someone else's work)
3. SHA=$(git rev-parse origin/main); echo $SHA
   test -f apps/winkit/mission-workspace/index.html && echo export-ok || echo STOP-export-stale
   If STOP-export-stale: STOP and report exactly that. Do not deploy a stale
   export and do not rebuild the export inside this deploy.
4. ssh yaeger-vps hostname   (must answer; if SSH fails, STOP and report)
5. node ops/scripts/vps.mjs verify --expect-commit $SHA   (save full output)
6. node ops/scripts/vps.mjs release --dry-run   (read the plan)
7. node ops/scripts/vps.mjs release --mode repo --auto-rollback
   If it refuses over ~/winkit-release/deploy.lock.d, STOP and report;
   do not delete the lock unless you have confirmed no deploy is running.
   If verify inside release FAILs, auto-rollback restores the previous
   site+daemon; do NOT re-run release — report the failing checks.
8. node ops/scripts/vps.mjs verify --expect-commit $SHA
   node ops/scripts/vps.mjs doctor --public
9. Screenshot https://winkit.live/ showing the task bar and the VM/computer
   panel, and open the mission-workspace URL verify passed.

DONE WHEN: verify prints PASS with health commit = $SHA, root VM-UI markers,
llms.txt + og.png 200, mission-workspace 200, VM/Claude routes mounted;
doctor has no FAIL; screenshot attached. Report back: $SHA, the before/after
verify output verbatim, doctor output, vmAttach value, screenshot, and
whether rollback ran. If anything FAILs, report NOT LIVE-PROVEN with the
exact failing checks — never call a 200, a merge, or a dry-run "deployed".
Do not enable WINKIT_RUNNER_VM_ATTACH, post anything, spend anything, or
merge PRs #360/#365 (held) as part of this task.
```
