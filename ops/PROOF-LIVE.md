# Live proof checklist (deploy + stranger)

One page for "is it actually live and usable?" Every line is evidence, not
vibes. Commands are safe to re-run; nothing here deploys without the explicit
operator command in §3.

```
make verify-live        # commit=main, root VM markers, llms/og, mission, VM/Claude (read-only)
make release-proof      # deploy site+daemon and verify            (operator only)
make rollback-release   # restore the recorded previous release
make stranger-live      # fresh-browser walk (visit only by default)
make funnel             # visit -> connect -> first -> second
make dead-buttons       # interactive elements with no handler
```

## 1. Proof run 2026-12-20 (this session)

> **Update:** after this table was first written, the operator explicitly
> authorized a deploy. It ran from a clean worktree at `origin/main`
> (`ca21264b`) with `make deploy-site` + `vps.mjs deploy winkit --mode repo`.
> Re-verification: **PASS 5/5** (`health commit ca21264b`, site root, llms.txt,
> VM route 401, Claude route 401). The "Daemon commit == main" row below is
> therefore resolved; the other UNCERTAIN/SKIP rows still stand.

| Check | Verdict | Evidence |
|---|---|---|
| Daemon commit == `main` | **FAIL** | `vps.mjs verify --expect-commit main`: deployed `41b7907aee26` ≠ expected `936e9ca16810` |
| Site root | PASS | `https://winkit.live/` → 200 `text/html` |
| `llms.txt` | PASS | 200, 1173 chars |
| VM route mounted | PASS | `GET /computer/state` → 401 (auth required, not 404) |
| Claude route mounted | PASS | `GET /claude/state` → 401 (auth required, not 404) |
| One-command release | **UNCERTAIN** | `release --dry-run` printed the plan; no deploy approval in session, nothing executed (exit 2) |
| Rollback | **UNCERTAIN** | `planRollback` unit-tested; no live release record exists to roll back |
| Stranger: fresh browser + landing | PASS | new agent-browser session, title `Winkit — one task, one trajectory, one output`, 1 input, 78 buttons |
| Stranger: `visit` funnel event | PASS | `winkit.events.v1` in fresh storage contains `visit` |
| Stranger: connect / first / second | **SKIP** | `--submit` not run: it would start a real run and needs a paired machine/model |
| Demo recording | PASS | 6 storyboard screenshots; 265,714-byte WebM (`--video`) |
| Dead buttons (`index.html`) | PASS | 69 interactive: 67 handled, 2 honestly disabled, 0 review, 0 suspect |
| Funnel CLI | PASS | fixture → visit 2, connect 1, first 1, second 1; empty store → exit 2 |
| Tests | PASS | `node --test tests/e2e/` → 67/67 |
| Offline repo check | PASS | `node ops/scripts/repo.mjs check` → all green |

Overall: **NOT PROVEN LIVE.** The site and funnel entry work; the deployed
daemon is not on `main`, and no deploy was authorized.

> **Merge update (PR #347 fix):** merged current `main` (simple bar + six
> choices + VM-visible UI) into this proof lane, unioning the composer
> Start-disabled fix onto the new `configSummaryText()` hint. Dead-button
> sweep on the merged `index.html`: 70 interactive, 68 handled, 2 disabled,
> 0 review, 0 suspect. No deploy or live verification was run in the fix
> session, so live state remains **UNCERTAIN** until `make verify-live`.

### Friction fix in this PR

The workspace composer's **Start** button was always enabled and an empty
Enter was a silent no-op (the task bar's Start was already disabled until
text). It is now disabled with `title="Type a task first"`, enables on input,
and resets after submit. Verified in a local browser: disabled → enabled →
disabled.

## 2. What each verdict needs to become PASS

| Blocker | Why it is not PASS | What turns it green |
|---|---|---|
| Live commit | VPS runs `41b7907`, `main` is `936e9ca` | an approved `release` (or `deploy winkit --mode repo` from main) |
| Release proof | not authorized in this session | operator runs `release --mode repo --auto-rollback` |
| Rollback proof | no release record exists yet | first real release writes `~/winkit-release/last.json` |
| Stranger connect/first/second | not attempted | run `stranger-live --submit` on a machine with a paired daemon/model |
| Live funnel read | needs a daemon session token | `funnel --url https://api.winkit.live --token <session>` |

## 3. Operator deploy commands (exact)

Superseded as the operator path by `ops/REDEPLOY.md` (one-operator
checklist + exact Mac prompt + export-stale stop rule). Commands below
remain valid; verify now also grades root UI markers, og.png,
mission-workspace and vmAttach, and rollback verifies with
`--profile rollback`.

Prerequisites: `ssh yaeger-vps` works, the checkout is clean and on `main`.

```bash
git checkout main && git pull --ff-only

# 1. Plan only (safe; prints every command, exits 2)
node ops/scripts/vps.mjs release --dry-run

# 2. Read-only verification of the current deployment
node ops/scripts/vps.mjs verify --expect-commit main

# 3. DEPLOY (only after explicit approval): site + daemon, then verify.
#    On a failed verification it restores the site snapshot and the
#    previously recorded daemon commit.
node ops/scripts/vps.mjs release --mode repo --auto-rollback

# 4. Manual rollback if needed
node ops/scripts/vps.mjs rollback --dry-run
node ops/scripts/vps.mjs rollback
```

`release` refuses to run when local `HEAD` ≠ the expected commit, because
deploying unmerged code while pinning `main` in `/health` would be a lie.
`--allow-mismatch` pins the deployed tree to its real `HEAD` instead.

Branch flow note: `deploy winkit --mode branch` deploys `winkit-source`, so
`/health` reports that branch's SHA, not `main`. For that flow pass the
matching `--expect-commit <winkit-source-sha>` (or use `--mode repo`, which
pins `WINKIT_BUILD_SHA` to the deployed commit).

## 4. Scope and honesty notes

- `stranger-live` and `demo-record` need a browser driver. Default is
  `agent-browser`; override with `WINKIT_BROWSER_CMD`. No driver → exit 2.
- The stranger walk grades stages from the page's own funnel events, never
  from "it looked fine". Without `--submit` the overall verdict is UNCERTAIN.
- `dead-buttons` is a static check for hand-written HTML. Bundled React apps
  (`apps/winkit/`) attach handlers at runtime and cannot be proven this way;
  use the browser walk for those.
- Nothing here stores task text, keys, or PII. Metrics are the existing
  allowlisted anonymous funnel events.
