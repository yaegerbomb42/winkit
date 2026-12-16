# WINKIT journal audit — runs/

- Tool: `sprint/36-journalaudit.mjs` (imports `parseJournal`/`summarize` from `sprint/22-journal.mjs`; journals streamed line-by-line in bounded batches, never read whole)
- Runs dir: `/Users/yaeger/.winkit/runs`
- Generated: 2026-12-16T03:01:30.541Z
- Score (worst-first ordering): `malformed + gapMissing + errors`

## Fleet totals

| Metric | Value |
|---|---|
| Runs scanned | 24 |
| Journals (.ndjson) | 24 |
| Metas (.meta.json) | 24 |
| Total events | 325 |
| Malformed lines | 0 |
| Parser warnings (missing seq/type — events kept) | 0 |
| Gap-missing seqs | 0 |
| Duplicate seqs | 0 |
| Error events | 52 |
| Checkpoints | 24 |
| Tool calls | 36 |
| Zombie candidates (meta=running, silent >24h) | 0 |
| Orphan journals (no meta) | 0 |
| Orphan metas (no journal) | 0 |
| Oldest run | `0ea1fc52-dafc-4a2e-a7c4-d69d18c51dc7` @ 2026-12-12T18:25:34.215Z |
| Newest run | `036baf73-4215-450c-82e2-818597bcc6f3` @ 2026-12-14T00:43:33.347Z |

## Per-workspace rollup

| Workspace | Runs | Events | Malformed | Gap-missing | Errors | Checkpoints | Tool calls |
|---|---|---|---|---|---|---|---|
| default | 24 | 325 | 0 | 0 | 52 | 24 | 36 |

## Worst runs (worst-first by malformed + gap-missing + errors)

| # | Run | Ws | Events | Seq | Malformed | Gap-missing | Dup | Errors | Ckpts | Tools | Duration | Meta lastSeq | Status check | Flags |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `bb230df1-387…` | default | 18 | 1–18 | 0 | 0 | 0 | 12 | 1 | 0 | 3m 04s | 18 (match) | agree |  |
| 2 | `e3c928f6-11a…` | default | 18 | 1–18 | 0 | 0 | 0 | 12 | 1 | 0 | 3m 00s | 18 (match) | agree |  |
| 3 | `c09cfa62-eb0…` | default | 17 | 1–17 | 0 | 0 | 0 | 12 | 1 | 0 | 2m 59s | 17 (match) | agree |  |
| 4 | `0ea1fc52-daf…` | default | 8 | 1–8 | 0 | 0 | 0 | 2 | 1 | 0 | 0s | 8 (match) | agree |  |
| 5 | `acc0f378-a14…` | default | 30 | 1–30 | 0 | 0 | 0 | 2 | 1 | 5 | 18s | 30 (match) | agree |  |
| 6 | `30e641fb-1bb…` | default | 7 | 1–7 | 0 | 0 | 0 | 2 | 1 | 0 | 2s | 7 (match) | agree |  |
| 7 | `f8b6d4d9-683…` | default | 7 | 1–7 | 0 | 0 | 0 | 2 | 1 | 0 | 1s | 7 (match) | agree |  |
| 8 | `f1ddbc62-065…` | default | 7 | 1–7 | 0 | 0 | 0 | 2 | 1 | 0 | 1s | 7 (match) | agree |  |
| 9 | `051dba7f-db2…` | default | 7 | 1–7 | 0 | 0 | 0 | 2 | 1 | 0 | 1s | 7 (match) | agree |  |
| 10 | `e7b2b720-375…` | default | 7 | 1–7 | 0 | 0 | 0 | 2 | 1 | 0 | 1s | 7 (match) | agree |  |

## Zombie candidates

None. No run claims `status=running` with >24h of silence.

## Orphans & cross-check disagreements

- Orphan journals (no sibling meta): none
- Orphan metas (no journal): none
- Meta disagreements: 0
- Time-sanity flags (startedAt/endedAt vs journal timestamps, 2s tolerance): 0

## Method & caveats

- Parsing/summary reuse `sprint/22-journal.mjs`; `stderr` frames count separately and are **not** errors (see 22-journal docs).
- `meta.lastSeq` behind journal max is expected while a run is live (`RunJournal.append` updates `meta.lastSeq` in memory and persists meta at `finish()`), classified `lag-live`, not a mismatch.
- Status agreement uses any `winkit` exit event in the journal (the post-turn checkpoint may be appended after `exit`) plus `meta.exitCode` when present.
- Zombie = `meta.status=running` and last activity (journal last `t`, else `meta.startedAt`) >24h before audit time. Detection only.

---

## Assessment — INTEGRITY BUILDER-36 (hand-written, appended after the tool-generated report above)

### Real fleet (evidence, read-only audit of `~/.winkit/runs`, 2026-12-16)

- **24 runs scanned — 24 journals + 24 metas, perfectly paired (0 orphans either way), 325 frames total**, all in workspace `default`, spanning 2026-12-12T18:25Z → 2026-12-14T00:43Z. Meta statuses: `completed` ×10, `error` ×11, `stopped` ×3, `running` ×0.
- **Journal integrity is intact on every run**: 0 malformed lines, 0 parser warnings, **0 missing seqs, 0 duplicate seqs** — every journal's seqs are a contiguous 1..max range (per-run frames 5–70).
- **Meta cross-checks agree 24/24**: `meta.lastSeq` equals the journal's max seq on every run; status agreement (journal `winkit exit` + `meta.exitCode` vs `meta.status`) is `agree` on every run; **zero time-sanity flags** (`startedAt` ≤ first frame `t`, `endedAt` ≥ last frame `t`, 2s tolerance).
- **Every run ends with exactly one checkpoint frame** (24 runs, 24 checkpoints, min=max=1 per run) — the post-turn `winkit checkpoint` (`preSha`/`postSha`/files/+ins/−del) is present even on error/stopped runs, consistent with the daemon's "always capture the post-turn checkpoint" code path.
- **0 zombie candidates**: no run claims `status=running` at audit time, so the >24h-silence rule has nothing to list. (Caveat below: this also means the zombie/lag-live paths are exercised only by fixtures, not by this snapshot.)

### Worst-5 runs (by the tool's score = malformed + gap-missing + errors)

| # | Run | Events | Malformed | Gap | Errors | Meta | Verdict |
|---|---|---|---|---|---|---|---|
| 1 | `bb230df1-387…` | 18 | 0 | 0 | 12 | match/agree | Provider failure, journal intact |
| 2 | `e3c928f6-11a…` | 18 | 0 | 0 | 12 | match/agree | Provider failure, journal intact |
| 3 | `c09cfa62-eb0…` | 17 | 0 | 0 | 12 | match/agree | Provider failure, journal intact |
| 4 | `0ea1fc52-daf…` | 8 | 0 | 0 | 2 | match/agree | Provider failure, journal intact |
| 5 | `acc0f378-a14…` | 30 | 0 | 0 | 2 | match/agree | Provider failure, journal intact |

The 52 fleet "error events" are **upstream provider failures faithfully journaled**, not integrity defects: Claude stream `system` frames (`subtype:"api_retry"`, `error_status:502`, `error:"server_error"` / `"authentication_failed"`, retries 1..N with backoff), assistant frames carrying a top-level `error` (e.g. `model_not_found`), and the terminal `winkit exit` frames with code 1. The auditor's oldest run (`0ea1fc52…`) shows the pattern directly: seq 4 `model_not_found`, seq 7 `exit 1`, meta `status=error, exitCode=1, lastSeq=8` — journal and meta tell the same story. "Worst by score" here means "suffered the most provider failures", not "journal is corrupt".

### Synthetic scale proof (clearly NOT real fleet data)

Real fleet proof totals **325 frames (< 1,000)**, so per the probation criterion this is augmented with synthetic runs pushed through the *same* scanner:

- **Synthetic scale run** (generated temp dir, 2.7 MB): 19,998 frames, seq 1–20000 with seq 7777–7778 deliberately omitted, 3 malformed lines injected, 5 `tool_result` failures, 4 checkpoints, meta `completed/lastSeq=20000`. Scanner found exactly that ground truth — events 19,998, malformed 3, gap-missing 2, errors 5, checkpoints 4, meta `match`/`agree` — in **0.07s**.
- **Test-suite scale run** (`36-journalaudit.test.mjs`): a generated **110,000-frame, >10 MB** journal scanned via streaming readline in bounded 2,000-line `parseJournal` batches with exact counts asserted (events, checkpoints, tool calls, duration). The scanner also caught a bug in the first synthetic generator (checkpoint branch shadowing exit/failure frames → spurious `disagree`), which it reported correctly before the generator was fixed — the cross-checks bite in both directions.

### What this proves for 24/7 operation

With evidence from the real fleet: the guarantees the journal is supposed to provide for unattended multi-day running **held in every observed run** — monotonic gap-free seqs (no lost/duplicated frames), checkpoint-after-every-turn (24/24 runs), and meta↔journal agreement on lastSeq, terminal status, exit code, and timestamps (24/24). Failures that did occur (auth/502 provider errors) were recorded rather than swallowed, which is exactly what a 24/7 supervisor needs to react to. Honest limits of this snapshot: it is small (325 frames), single-workspace (`default`), from a 2026-12-12→14 test window, and contains **no live `running` run** — so `lag-live` meta behavior (expected unchanged: `RunJournal.append` updates `meta.lastSeq` in memory and only persists meta at `finish()`, meaning a crash mid-run leaves on-disk meta stale while the append-only `.ndjson` remains the truth) and zombie detection are proven by fixtures, not yet by a real stale run. Running this auditor on a cron (with `--fail-on-problems`) against a live fleet would close that gap; the disk journal, not meta, should be treated as the source of truth for recovery.

### Wire-or-retire: Journal Player — **WIRE** (decision)

The Journal Player (`22-player.html/.js`) is **wired forward, not retired**. Reason: this audit just proved the same `22-journal` parse/summarize logic the player embeds (parity-tested in `22-journal.test.mjs`) parses the real fleet's journals with zero malformed lines and full meta agreement — the frame format is stable in the wild, so the player's parser is not speculative. Concrete wiring path (small follow-up, not done here): serve the player from the daemon-allowlisted web origin (`localhost:3000`, per the daemon CORS policy seen in the 06-dashboard real-mode work), list runs via `GET /runs`, and feed the player from `GET /runs/:id/stream?after=0` (accumulate frames into the existing `loadText` path, then append live). Retiring was rejected because replay/scrub/filter/checkpoint-jump is precisely the UI a 24/7 operator needs when this auditor flags a run — retire only if the stream endpoint's frame shape diverges from `RunJournal.append` output, which this audit found no evidence of.

### Reproduce

```sh
node sprint/36-journalaudit.mjs                      # table for ~/.winkit/runs
node sprint/36-journalaudit.mjs --json                # machine report
node sprint/36-journalaudit.mjs --out-md sprint/36-journalaudit.md
node sprint/36-journalaudit.mjs --fail-on-problems    # exit 1 on malformed/gap/zombie
node --test sprint/36-journalaudit.test.mjs           # 10 tests (incl. >10MB journal)
```
