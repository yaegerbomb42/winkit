# UI catch review — classifying the 33 new catchgate fingerprints from 135 (BUILDER-140)

135 is **held unapplied** pending this review (orchestrator choreography, same as
104+111). Nothing here modifies the real tree: all work happened in a temp tree
(`sprint140-tree/`: pristine `apps/winkit` subset + 135 applied + committed),
real `scripts/catch-allowlist.json` and all `sprint/99-*`/`103-*` files untouched.

Deliverables:

- `sprint/140-uicatchreview.patch` — logging-only diffs, applies **after** 135
  (3 files, +35/−9: `portal.mjs`, `journaltail.mjs`, `uismoke.mjs` under `scripts/ui/`).
- `sprint/140-allowlist.json` — candidate allowlist (fpVersion 2) regenerated via the
  gate's own `update --force-new` flow in the temp tree with 135+140 applied.
  **Not copied into `scripts/` by this builder** — the Review lane applies it (below).

## Classification of all 33 new fingerprints

Re-derived in the temp tree (135 applied): `check --json` reports exactly the 33
fingerprints flagged by 135 (all MEDIUM, 0 HIGH). Verdicts after reading every site
in context:

**LOG-IT (9)** — errors a silent catch actually hides; fixed in the 140 patch with
the file's own idiom (prefixed `console.error`; return semantics untouched):

| Site | Why it logs now |
|---|---|
| `journaltail.mjs:62` meta cb, `:113` frame cb | Subscriber callback throws were invisible; now logged, capped at 3 per reader (`_logSubscriberError`) |
| `journaltail.mjs:151` drain | Transient read errors retry, but a *persistent* failure (permissions, vanishing file) stalled silently forever; now logged once per distinct message |
| `journaltail.mjs:208` watcher | `fs.watch` creation failure fell back to poll silently; now one notice line |
| `portal.mjs:277` meta cb, `:319` frame cb, `:354` drain, `:394` watcher | Same four, in the inlined portal tailer (`[portal-tail]` prefix) |
| `uismoke.mjs:614` temp `rm` | Cleanup failure left temp dirs behind invisibly; now warns (harness output only) |

**JUSTIFIED-SILENT (24)** — one-line reason each (conversion to a handled
outcome, cleanup, or probe polling — the catch *is* the handling):

- `journalserver.mjs:125`, `journaltail-server.mjs:103`, `portal.mjs:164` listRuns stat —
  raced deletion → entry kept with null size/mtime, visible in payload.
- `journaltail-server.mjs:141` decodeURIComponent — fallback raw id, then validated → 400 below.
- `portal.mjs:186` probeDaemon JSON.parse — malformed upstream converted to `{ok:false,error:"daemon health malformed JSON"}`.
- Subscriber-callback guards are LOG-IT above; the remaining `meta`/`processLine` sites in journaltail/portal are the same code paths post-fix (now logging).
- Watcher close (`journaltail.mjs:265,303`, `portal.mjs:426,441`) — cleanup on unsubscribe/close; nothing to act on.
- Shutdown (`journaltail-server.mjs:313,314`, `portal.mjs:703,704`) — `close().catch(noop)` + `closeAllConnections` in `finally`: shutdown proceeds regardless by design.
- `uismoke.mjs:58` chrome probe, `:155-156` health-poll fetch, `:297` CDP-endpoint poll — polling/probing loops; failure is the loop condition, surfaced by timeouts.
- `uismoke.mjs:172,173,274,301,604,607,609` kill/close/exitPromise — teardown best-effort; outcomes are asserted by the harness's own exit checks.

**Pattern-smell callout:** by the gate's definition every flagged catch is silent
(100% of flagged sites in each ui file), so the meaningful metric is catch density:
`journaltail.mjs` 6/308 lines ≈1.9% (highest), `uismoke.mjs` 12/702 ≈1.7%,
`portal.mjs` 10/710 ≈1.4%, `journaltail-server.mjs` 4/320 ≈1.3%,
`journalserver.mjs` 1/301 ≈0.3%, `reportserver.mjs` 0 new hits. No file crosses
any reasonable smell threshold; the pre-fix LOG-IT sites were the substance, not the count.

## Temp-tree verification (135+140 applied)

- Gate `check` with the **candidate** allowlist: **PASS** — `hits=185 tiers={"HIGH":12,"MEDIUM":165,"LOW":8} duplicates=0`, exit 0.
- Candidate delta vs current landed allowlist (fpVersion 2 → 2): **added 24** (exactly the justified set, fingerprints unchanged by the logging edits), **removed 0**, **duplicates 0**, **HIGH 12 → 12 (no new HIGH)**. The 9 logged sites produce no hit at all post-patch (their catches now log).
- Planted drill: temp `scripts/ui/zz-drill.mjs` with an empty catch → gate FAIL exit 1 naming exactly that file; removed → PASS again. (Drill deleted; not in any patch.)
- Adapted landed suites (copies retargeted to `scripts/ui/` names, scaffolding only):
  portal **13/13**, portaltail **7/7**, uismoke units **8/8** — all green against the
  patched landed servers. (The remaining 20%-of-tests early failures were adaptation
  misses in my temp copies — static route names and spawn paths — fixed in the
  copies, not in landed code; one real catch: the stub-EventSource test proved the
  page factory builds the portal tail route, not the 103 route.)
- `node --check` clean on all 12 landed ui code files.
- Patch re-application proof: temp `scripts/ui` reverted to post-135 state →
  `git apply` 140 patch clean → gate PASS + suites green again. `git apply --check`
  for 135 against the real tree was already proven in 135; 140 applies only after 135.

## Merge choreography (one step at a time)

```sh
# from repo root /Users/yaeger/Desktop/winkit
git apply apps/winkit/sprint/135-cismoke.patch
git apply apps/winkit/sprint/140-uicatchreview.patch
cp apps/winkit/sprint/140-allowlist.json apps/winkit/scripts/catch-allowlist.json
cd apps/winkit && npm run catchgate            # expect PASS (hits=185, HIGH=12)
# generator/regen equality re-check (135's atomicity rule, unaffected by 140):
node sprint/101-ci.mjs generate --out /tmp/regen.yml && diff /tmp/regen.yml ../.github/workflows/winkit-ci.yml
```

Rollback: `git apply -R` in reverse order (allowlist restore from git, then 140
reverse, then 135 reverse); no data migrations exist in either patch.

## Limits

- Temp tree mirrors the gate's scan scope exactly (`public/winkit.mjs` + `scripts/**`
  + `shared/**` + `src/**` copied; candidate `daemonMd5` matches the real daemon file
  because it was copied in — regenerating in the real tree will refresh only
  `generatedAt`). Stale-entry accounting was 0 in both trees, so the candidate is
  byte-faithful apart from its timestamp.
- Logging edits are deliberately minimal (first-3 cap for subscriber errors,
  once-per-distinct-message for drain errors) — no new subsystems, no behaviour
  change beyond stderr visibility; secrets are never logged (error messages only).
- 135 remains held until this review's candidate allowlist lands with it; applying
  135 alone (without 140 + candidate) leaves the verify job's catchgate step red
  on the 24 justified fingerprints — that is the intended forcing function.
