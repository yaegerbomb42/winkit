# 102 — Image GC: plan stale `winkit-vm:*` tags, apply only behind re-inventory

Read-only planner (plus a stub-tested applier) for reclaiming the stale VM
image tags that accumulate every time the daemon's build-context hash changes.
**This builder ran no `docker rmi` against real Docker** — apply is exercised
only against a fake `docker` stub in tests.

```bash
node sprint/102-imagegc.mjs                    # plan (default, read-only)
node sprint/102-imagegc.mjs inventory          # classification table only
node sprint/102-imagegc.mjs plan --out plan.json
node sprint/102-imagegc.mjs apply --plan plan.json [--max-plan-age-min 60]
```

Expected tag is computed the 77/89/98 way — the daemon's own
`exportVmContext()` into a temp dir (post-98 merge: `winkit-vm:c6262c9d33`).
Predecessor `winkit-vm:99cf85c6b0` is tracked and currently absent (as expected).

## Real inventory + plan (this machine, quoted)

| Tag | ID | Created | Size | Class |
|---|---|---|---|---|
| `winkit-vm:69c20ed165` | `5de8fd78…` | Dec 13 18:37 | 3.36GB | **IN-USE** by `winkit-vm-default` (exited — still kept) |
| `winkit-vm:346cf623d8` | `b0f8dd21…` | Dec 13 18:29 | 3.36GB | STALE-SAFE |
| `winkit-vm:e6b7655e3d` | `134e63ad…` | Dec 12 14:18 | 3.36GB | STALE-SAFE |
| `ghcr.io/yaegerbomb42/winkit-desktop:e6b7655e3d` | `134e63ad…` (same image) | Dec 12 14:18 | 3.36GB | STALE-SAFE (twin tag) |
| `winkit-vm:5984349363` | `84ccbfb6…` | Dec 12 12:44 | 3.36GB | STALE-SAFE |
| `winkit-vm:85073bb89c` | `1632cc46…` | Dec 12 12:11 | 3.36GB | STALE-SAFE |
| `winkit-vm:3691f16236` | `f422212c…` | Dec 11 22:49 | 3.36GB | STALE-SAFE |
| `winkit-vm:62796ab4f9` | `6f6b12d3…` | Dec 11 22:05 | 3.29GB | STALE-SAFE |

Expected `winkit-vm:c6262c9d33`: **absent** (correct — until the next normal
VM start pull/builds it; see 77/89 unblock path). Plan totals:
**7 stale-safe tags, virtual sum 23,450,000,000 bytes, estimated reclaim
8,568,300,000 bytes** (docker `system df` unique-size sum, deduped by image
id — the ghcr twin shares ID `134e63ad…` and is counted once; its unique size
is 3,256,000,000 of the estimate).

### Layer-sharing caveat (why reclaim ≠ 23.45GB)

Image `Size` is virtual (whole filesystem incl. shared layers). Per-image
unique sizes here: four tags carry only ~966MB unique each against 2,398MB
shared; `e6b7655e3d` is mostly unique (3,256MB unique / 107.8MB shared);
`62796ab4f9` carries 1,447MB unique. The 8.57GB estimate sums uniques
deduped by image ID — but layers shared *only among the stale set* appear in
no per-image unique size, so true reclaim can differ around the estimate in
either direction and is bounded above by the virtual sum. `docker system df`
after an apply is the ground truth.

## Apply safety (implemented, stub-proven, never run here)

`apply --plan` re-inventories live first and refuses the **entire** apply
(zero `rmi` calls) when: the plan is older than `--max-plan-age-min`
(default 60), the expected tag changed since planning, any planned tag is
gone or no longer STALE-SAFE (e.g. became IN-USE), or the plan shape/refs
fail validation (foreign refs refused at load). Successful applies run
`docker rmi <tag>` **without `-f`**, one by one, halting at the first failure
with completed/remaining reported. No `docker prune` command exists anywhere
in this tool; containers are never touched.

Risks to know before applying for real:

- **`winkit-vm:69c20ed165` stays IN-USE forever while the exited
  `winkit-vm-default` container exists** — classification counts exited
  containers as in-use on purpose. Removing that container (daemon
  `POST /workspaces/default/vm/reset`, or manual `docker rm winkit-vm-default`)
  is a separate operator decision; this tool never deletes containers.
- An image can become in-use between plan and apply (a VM start races you) —
  that's exactly what the re-inventory refusal is for; re-plan afterwards.
- Deleting the GHCR twin tag only untags locally; the remote image is
  unaffected and re-pullable.

## Operator sequence (after the next VM start builds `winkit-vm:c6262c9d33`)

```bash
# 1. Confirm the expected image now exists and 77 goes GO:
node sprint/89-claudeready.mjs --fail-on-blocked
node sprint/77-vmboot.mjs --preflight-only

# 2. Fresh plan (classification is time-sensitive), saved 0600:
node sprint/102-imagegc.mjs plan --out /path/plan.json

# 3. Review the plan JSON (tags, totals, warnings), then apply promptly (<60 min):
node sprint/102-imagegc.mjs apply --plan /path/plan.json

# 4. Verify ground truth:
docker images winkit-vm --format '{{.Repository}}:{{.Tag}} {{.Size}}'
docker system df
docker ps -a        # winkit-vm-default unchanged unless you separately decided otherwise
```

## Tests

`node --test sprint/102-imagegc.test.mjs` — **11/11 pass**, real docker never
touched: human-size/docker-JSON/system-df parsers (incl. short-vs-full ID
normalization that bit the first real plan), classification matrix
(expected/prebuilt/in-use-exited/stale/unknown/foreign), plan byte totals
deduped by image ID with plain-`rmi` commands, and the full apply path
against a fake `docker` stub script on a temp PATH — happy path removes
exactly the planned tags, stale-plan and became-in-use refusals make **zero**
calls, expected-tag-change refusal, first-failure halt with
completed/remaining split, docker-absent clean rejection.
