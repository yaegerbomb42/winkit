# WINKIT journal tail — live NDJSON tailer (BUILDER-47)

The terminal companion to the Journal Player UI (`sprint/22-player.html/.js`), and the
CLI side of the WIRE verdict from Integrity-36: the same frame format, the same shared
logic. `sprint/47-journal-tail.mjs` **imports** `parseJournal` / `humanLine` / `eventSeq`
from `sprint/22-journal.mjs` — nothing about the journal format is reimplemented here.
Pure Node builtins, no dependencies, no state files: byte-offset state lives only in
memory and the runs dir is never written (verified below).

```sh
node sprint/47-journal-tail.mjs --file ~/.winkit/runs/<runId>.ndjson          # follow (from EOF)
node sprint/47-journal-tail.mjs --latest                                      # follow newest by mtime
node sprint/47-journal-tail.mjs --latest --replay --speed 4                   # replay existing at 4 fps, then follow
node sprint/47-journal-tail.mjs --file F.ndjson --replay --no-follow          # bounded dump, exit 0
node sprint/47-journal-tail.mjs --file F.ndjson --replay --no-follow --raw --filter checkpoint
```

## Modes & semantics

| Flag | Meaning |
|---|---|
| `--file <path>` | Tail one journal (mutually exclusive with `--latest`) |
| `--latest` | Newest `.ndjson` by mtime in `--runs-dir` (default `~/.winkit/runs`) |
| `--follow` / `--no-follow` | Follow appends (**default on**) / print existing and exit |
| `--replay` | Print existing frames first, then follow. Without it, follow starts at EOF (existing frames are *not* printed) |
| `--speed <n>` | Replay pacing in frames/sec (implies `--replay`); unset/0 = instant-all |
| `--poll-ms <n>` | Size-poll interval while following (default 500, min 25); `fs.watch` gives promptness, polling is the authority — for editors/VM mounts where watch is unreliable |
| `--filter <substr>` | Repeatable, case-insensitive substring against `type` / `winkit:<event>` / `subtype` (e.g. `tool`, `checkpoint`, `api_retry`). Only *shown* frames are filtered; malformed/seq accounting always sees every frame |
| `--raw` | Print NDJSON lines verbatim instead of `humanLine()` |

When following begins, the tailer prints `— following <path> from offset <n>` on
**stderr** — a readiness line so scripts/tests can sync on the offset being pinned
instead of racing startup (appends before that line are reflected in the offset;
appends after are guaranteed pickup). Diagnostics (warnings, banners, summary) go to
stderr; stdout carries only frames, so the tail pipes cleanly into `grep`/`less`.

Exit codes: `0` graceful (SIGINT/SIGTERM, or bounded `--no-follow` completion),
`2` usage error / missing file / missing or empty runs dir.

## Robustness (each behavior covered by a spawned-CLI test)

- **Partial last line** (no `\n` yet): buffered across reads until completed — including
  a partial line already sitting at EOF when follow starts (its prefix is retained, and
  warning line numbers are absolute file lines via a one-time newline-count scan).
- **Truncation / rotation**: size shrinking below the offset, or an inode change,
  reopens from offset 0 with a stderr banner (`↺ journal truncated/rotated — reopening
  from offset 0`); seq/line tracking resets for the new generation. A momentarily
  missing file (mid-rotation) is waited out, not fatal.
- **Malformed completed line**: stderr `⚠ malformed line <n>: <reason>`, counted in the
  summary, stream continues. Seq-less/type-less objects are warnings and still display.
- **Seq gaps**: reported on stderr **once per gap** (`⚠ seq gap: missing seq 6–7 (seq 5 -> 8)`);
  duplicate/out-of-order seqs likewise once per seq value.
- **SIGINT/SIGTERM**: summary on stderr, exit 0, e.g.
  `— tail summary: 5 frames shown (5 seen), 1 malformed lines skipped, 0 warnings, 1 seq gaps (2 missing seqs)`.
  The same summary prints when a bounded run completes.
- **No state files**: verified by test — after a full follow/SIGINT cycle the fixture
  directory contains only the journal itself.

## Real-data proof (read-only, `--latest --replay --no-follow`)

```
$ node sprint/47-journal-tail.mjs --latest --replay --no-follow
run started 036baf73-4215-450c-82e2-818597bcc6f3 · turn turn-mxmjudsz-6 · detached
winkit:run:contexts
system
The user wants me to run a live-test checklist: 1. call computer_observe …
⚙ ToolSearch
…
result
exit code 0
checkpoint c09c029 · 1 files +1/−0 · turn turn-mxmjudsz-6
— tail summary: 20 frames shown (20 seen), 0 malformed lines skipped, 0 warnings, 0 seq gaps (0 missing seqs)
```

- Newest journal by mtime: `~/.winkit/runs/036baf73-4215-450c-82e2-818597bcc6f3.ndjson`
- **First human line:** `run started 036baf73-4215-450c-82e2-818597bcc6f3 · turn turn-mxmjudsz-6 · detached`
- **Last human line:** `checkpoint c09c029 · 1 files +1/−0 · turn turn-mxmjudsz-6`
- **Frame count: 20 shown / 20 seen** — exactly matching that run's `meta.lastSeq=20`
  (cross-checked by Integrity-36), 0 malformed, 0 seq gaps.
- Runs-dir listing (names+mtimes) diffed before/after the run: **unchanged — no writes**.

Known rendering wart (inherited, not tailer-specific): `humanLine()` from
`22-journal.mjs` renders `user` frames tersely (`user: [object Object]`) and bare
`system` frames as just `system`. Frames are still counted, filtered, and shown in
order; use `--raw` for exact NDJSON. Fixing the shared line renderer belongs in
`22-journal.mjs` + its parity-tested player mirror, out of scope for this assignment.

## WIRE path (CLI now, Player UI later)

This tailer is the CLI implementation of Integrity-36's WIRE verdict: **CLI now** —
`47-journal-tail.mjs` consumes real on-disk journals today through the shared
`22-journal` logic. **Player UI later** via `/runs/:id/stream?after=<seq>`: the Player
already loads NDJSON through the parity-tested mirror of the same logic, so wiring it
to the daemon stream (serve it from the CORS-allowlisted `:3000` origin, list runs via
`GET /runs`, feed stream frames into its existing load path) remains a small follow-up
that reuses — not replaces — what was proven here against real files.

## Bugs found by smoke-testing before the suite (fixed)

1. **Event-loop exit**: with a non-persistent `fs.watch` and an `unref()`'d poll timer,
   Node's loop drained and the follow process exited instantly and silently. The poll
   timer is now intentionally ref'd (cleared on stop).
2. **Startup race**: appends landing before the initial EOF scan finished were skipped
   as "pre-existing". Fixed by retaining the trailing partial line + absolute line
   counting in the startup scan, and by emitting the `— following … from offset N`
   readiness line that tests/scripts synchronize on.

## Verification

- `node --check sprint/47-journal-tail.mjs` — OK.
- `node --test sprint/47-journal-tail.test.mjs` — **8/8 pass** (run twice consecutively,
  both green): staged appends (complete → partial → completion → malformed → gap →
  duplicate, exact stdout order, SIGINT summary counts, no-state-files assertion);
  truncation/rewrite reopen; inode rotation reopen; `--replay --filter tool` and
  `--filter checkpoint`; `--raw` verbatim order; `--speed` pacing lower-bound;
  `--latest` mtime selection; quiet SIGINT summary. Tests poll captured output with
  deadlines (20 ms ticks) — no fixed sleeps beyond a 350 ms negative-assertion window.
- Real-fleet proof above: `--latest --replay --no-follow` over `~/.winkit/runs`,
  exit 0, 20/20 frames, runs dir unchanged.
