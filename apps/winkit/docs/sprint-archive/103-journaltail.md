# Journal tail — live SSE journal streaming (BUILDER-103)

The live companion to the Journal Player (22), the CLI tailer (47), and the portal
(99): `sprint/103-journalserver.mjs` serves a tail page that streams real journal
frames over Server-Sent Events, backed by a reusable `JournalTailer` core
(`sprint/103-journaltail.mjs`) built on the shared `sprint/22-journal.mjs`
parser/renderer. The 47 CLI tailer is a single-consumer string loop; SSE needs
structured frames for many independent subscribers with per-subscriber replay
cursors, so the core is fresh code reusing 47's proven mechanics (partial-line
buffering, truncation/rotation reopen, malformed skip+count, gap-once) — 47
itself is untouched.

```sh
node sprint/103-journalserver.mjs [--port 7813] [--host 127.0.0.1]
                                  [--runs-dir ~/.winkit/runs]
                                  [--poll-ms 250] [--heartbeat-ms 15000]
# open http://127.0.0.1:7813/
```

Loopback-only (non-loopback `--host` refused, exit 2), policy parity with 92/99:
Host loopback+port else **421**, Origin absent/same-origin else **403**, GET/HEAD
only (**405**), exact-match static allowlist (`103-journaltail.html/.js`,
`03-design.css`) with traversal guards. Read-only: nothing is written to the runs dir
(tailer state is memory-only); SIGTERM/SIGINT shut down cleanly — including with
live SSE clients attached (connections are force-closed; see the shutdown note below).

## Routes

| Route | Behaviour |
|---|---|
| `GET /`, `/103-journaltail.html`, `/103-journaltail.js`, `/03-design.css` | Tail page + script + tokens |
| `GET /api/runs` | fs-only listing (92 semantics: runId/shortId/workspaceId/status/sizes/mtimes — no journal parsing, meta prompts never read out) |
| `GET /api/runs/:id/tail?fromSeq=N` | SSE `text/event-stream`: `: hello` comment, replay then live `event: frame` with `data: {seq,type,human,raw,lineNo}`, `event: meta` for gap/duplicate/malformed/reset diagnostics, `: heartbeat` comment every `--heartbeat-ms`. `id` may be `latest` (newest by mtime). Unknown run → 404 JSON; bad id/fromSeq → 400 JSON |
| `GET /api/health` | `{ok, uptimeMs, runsDir, subscribers, watchers}` — leak observability for disconnect cleanup |

## Tailer core (`JournalTailer`)

`subscribe(runIdOrLatest, {fromSeq, onFrame, onMeta})` → async
`{runId, filePath, unsubscribe()}`. Each subscription owns an independent reader
(own byte offset, partial-line buffer, seq tracking), so replay and live delivery
are race-free per subscriber; a shared poll timer (default 250 ms, `--poll-ms`)
plus per-run `fs.watch` prompt the drains. Mechanics inherited from 47 and
test-covered here: partial lines buffered until newline; truncation (size < offset)
or inode rotation reopens from 0 with a `reset` meta event; malformed completed
lines are skipped, counted (`getState().malformed`), and reported once per line;
seq gaps reported **once per gap**, duplicates once per seq. `subscriberCount()` /
`watcherCount()` expose lifecycle: the watcher for a run is released when its last
subscriber leaves, and the poll timer stops when no subscribers remain.

### Resume semantics

`fromSeq` is an **exclusive** cursor: frames with `seq > fromSeq` are emitted
(seq-less frames always emit). The page tracks `lastSeq`, reconnects with
`?fromSeq=<lastSeq>` after pauses/drops, and **dedupes by seq** client-side —
EventSource's automatic reconnect replays from the connect-time URL, so dedupe is
what guarantees neither loss nor repetition in the rendered view. Pause on the page
closes the EventSource deliberately; Resume reconnects at the cursor.

## Page (`103-journaltail.html/.js`)

Run picker populated from `/api/runs` (plus a "Latest run (auto)" option), Connect/
Disconnect, Pause/Resume, client-side type-substring filter, raw-NDJSON toggle,
connection pill (LIVE / RECONNECTING / PAUSED / DISCONNECTED). Auto-scroll sticks to
the bottom until hover or manual up-scroll (then a "↓ Jump to latest" button appears);
rendering is `textContent`-only with a 500-frame DOM/buffer cap. Dark-mint tokens via
`./03-design.css`. Live data is never faked: the pill only reads LIVE after the
EventSource actually opens.

## Real proof (temp shadow copy — real runs untouched)

The newest real journal (`036baf73…`, 20 frames) was copied to a temp runs dir;
the server ran against the copy (`--poll-ms 100 --heartbeat-ms 1000`):

```
HTTP/1.1 200 OK
content-type: text/event-stream
cache-control: no-cache
connection: keep-alive

: hello

event: frame
data: {"seq":20,"type":"winkit","human":"checkpoint c09c029 · 1 files +1/−0 · turn turn-mxmjudsz-6",…}
  (fromSeq=19 resume: only seq 20 replayed)

: heartbeat
…
event: frame
data: {"seq":21,"type":"log","human":"synthetic-live-proof",…}
  (synthetic frame appended to the TEMP copy only)
```

After curl disconnect: `GET /api/health` → `subscribers:0, watchers:0`.
Headless Chrome against the live server rendered **21 frame rows** (20 real + the
synthetic append) with the pill cycling through CONNECTING/RECONNECTING under
virtual time. Real `~/.winkit/runs` mtimes verified unchanged afterwards.

**Shutdown bug found by this proof and fixed:** the first server version hung on
SIGTERM whenever an SSE client was still connected (`server.close()` waits
indefinitely on live event streams). Shutdown now force-closes connections
(`closeAllConnections()`) after closing the tailer; verified: SIGTERM with a live
curl SSE client attached → exit 0 immediately, no orphan processes.

## Tests

`sprint/103-journaltail.test.mjs` — **10/10 pass**: tailer replay→live staging
(partial completion, malformed skip+count, gap-once, truncation reopen, watcher/
subscriber cleanup to zero), `fromSeq` resume skipping, `latest` resolution +
missing/invalid run rejection; server policy matrix (421/403/405), `/api/runs`
shape with secret-prompt absence, SSE end-to-end (headers + hello + replay +
appended live frame + heartbeat, disconnect → subscribers/watchers 0 via
`/api/health`), `fromSeq` resume over SSE, unknown-run 404 and encoded-traversal
guards, `parseArgs` loopback refusal, page route wiring. `node --check` clean on
all 103 files plus untouched 99/92/47/22 files; downstream suites re-run green
(99-portal 13, 92-journalserver 9, 82-statsview 7, 74-journalstats 5,
22-journal 17, 59-humanline 9, 36-journalaudit 10, 47-journal-tail 8,
69-journalgrep 10).

## Limits

- `fs.watch` is a promptness hint only — the size poll is authoritative (editors,
  VM mounts, and atomic-save rotations can delay or drop watch events; polls bound
  the delay to `--poll-ms`). A delete+recreate rotation is picked up via inode change.
- Memory is bounded per subscriber (partial-line buffer + a 64 KiB read chunk;
  replay streams, never loads the journal whole), but N subscribers each re-read
  the file — fine at loopback-tool scale, not a fan-out service.
- No auth/TLS by design (loopback trust = local-user trust, same posture as 80/92/99);
  payloads are the frames' own rendered lines, so anyone who can connect can read
  the journals the server points at — choose `--runs-dir` accordingly.
- The page requires an http origin (ES modules + EventSource); over `file://` it
  cannot load — use the server (that is the point of this build) or the 82/47 tools.
