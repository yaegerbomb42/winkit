# Portal tail patch — live journal tail inside the unified portal (BUILDER-114)

**Deliverable is a patch, not in-place edits:** `sprint/114-portaltail.patch`
mechanically generated with `git diff` from temp edited copies of the 99 files
(originals in `sprint/99-*` and `sprint/103-*` were never edited). Apply from the
repo root (`/Users/yaeger/Desktop/winkit`):

```sh
git apply apps/winkit/sprint/114-portaltail.patch
```

## Design decision: (a) inline the tail reader — chosen over (b) proxying

| Criterion | (a) Inline reader in portal | (b) Proxy to a 7813 tail server |
|---|---|---|
| New processes/ports | **None** — one server owns runsDir config | Second long-lived process + port to supervise |
| Failure modes | Tail dies only if portal dies | 7813 down breaks portal tail even though portal already reads the same runsDir |
| Code size | ~170-line reader + ~80-line route/handler | ~90-line proxy… but still needs flush/buffer/heartbeat plumbing and its own disconnect handling |
| Resume semantics | Native `fromSeq` (same reader the page already speaks) | Pass-through must preserve/rewrite cursors across two hops |
| Graduation | Reader travels with the portal; zero `sprint/103` dependency | Permanent coupling to a sprint sibling's port/config |

(b) is only clearly superior if the 103 server were a long-lived production
service with its own auth/rate concerns — it is a loopback dev tool like the
portal. **Chosen: (a).** The inline reader imports frame parsing/rendering from
`./22-journal.mjs` (the shared kernel every surface already depends on — the
"no sprint import" constraint targets `sprint/103`, which the patched portal
never imports); on graduation (below) that final import inlines too.

## Patch hunks map

`114-portaltail.patch` — 3 files, +562/−7:

- **`99-portal.mjs` (+306):** imports (`StringDecoder`, `./22-journal.mjs` parse/human/seq/type);
  `InlineJournalTailer` + `TailReader` (copy-adapted from the 103 core: per-subscription
  readers, shared poll timer + per-run `fs.watch`, partial-line buffering,
  truncation/inode-rotation reopen, malformed skip+count, gap/duplicate-once meta);
  `handleTail` SSE route (headers buffered until sent — the 103 race fix — `: hello`,
  `event: frame`, `event: meta`, heartbeat, disconnect cleanup); `/api/health` gains
  `tail:{subscribers,watchers}`; `--tail-poll-ms`/`--heartbeat-ms` flags;
  **SIGTERM force-close fix carried over** (`tailer.close()` + `closeAllConnections()`
  before `server.close()` — the 99 original hangs on shutdown with an attached SSE
  client exactly as 103 did; covered by the spawned-CLI test below).
- **`99-portal.html` (+46):** fourth `Live Tail` tab + `#panel-tail` (run picker,
  Connect/Pause, type filter, raw toggle, pill, stream viewport, jump-to-latest) and
  the stream CSS (frame rows, type pills, jump button).
- **`99-portal.js` (+217/−7):** tail controller factory (`createTailController`,
  exported as `globalThis.WinkitPortalTail` test seam: owns the EventSource, seq
  dedupe, resume cursor), tail rendering (500-frame cap, hover/up-scroll autoscroll
  pause), per-tab fetch wiring. **Leaving the Tail tab always disconnects**;
  returning reconnects at the cursor unless the user paused deliberately.

New route: `GET /api/journals/tail?run=<id|latest>&fromSeq=<n>` — exclusive
resume cursor, same SSE semantics as 103 (`: hello`, frame/meta events,
`: heartbeat` every `--heartbeat-ms`, 400/404 JSON guards before headers).

## Verification (temp tree, patch applied to pristine copies)

- `git apply --check` clean; after applying to pristine 99 copies: portal suite
  **13/13 green** and new tail suite **7/7 green**.
- `114-portaltail.test.mjs` (ships at `sprint/114-portaltail.test.mjs` for the
  post-merge tree): policy on the new route (421/403/405); SSE append-flow through
  the portal route (hello → replay → live appended frame → heartbeat, disconnect →
  `/api/health` tail counts back to 0/0); `fromSeq` resume skipping; guards
  (400 missing run/bad fromSeq, 404 unknown run); **stub-EventSource tab-switch
  unit** — factory recorded `close()` on disconnect and resume-from-cursor with
  dedupe (this stub caught a real bug during development: the page initially built
  the 103-style URL `/api/runs/:id/tail` instead of the portal route);
  **SIGTERM-with-attached-SSE-client spawned-CLI test exits 0 promptly**;
  `parseArgs` wiring/refusal.
- Downstream suites untouched and previously green this session: 103-journaltail 10,
  82-statsview 7, 74-journalstats 5, 22-journal 17, 59-humanline 9,
  36-journalaudit 10, 47-journal-tail 8, 69-journalgrep 10 (not re-run in the
  temp tree; their files are unmodified by this patch — only 99 files change).

## Real proof (patched portal, temp shadow copy of newest real journal)

```
GET /api/journals/tail?run=036baf73…&fromSeq=19   (curl -N, temp copy)
: hello
event: frame  data: {"seq":20,…,"human":"checkpoint c09c029 · 1 files +1/−0 · turn turn-mxmjudsz-6",…}
: heartbeat
event: frame  data: {"seq":21,…,"human":"portal-tail-proof",…}   (appended to the TEMP copy only)
GET /api/health after disconnect -> tail:{subscribers:0, watchers:0}
```

Headless Chrome via CDP against the patched portal: `#tail` deep-link → pill
**LIVE**, 21 frame rows rendered, meta `last seq 21`; switching to the Stores tab
drops server-side tail counts to **subscribers 0 / watchers 0** (no leaked
EventSource) while Stores renders `skStores=1`; returning to `#tail` reconnects
**LIVE** with still exactly 21 rows (resume dedupe); zero JS exceptions.
SIGTERM → exit 0, no orphan processes; real `~/.winkit/runs` mtimes unchanged.
(Honest note: a `virtual-time-budget` dump-dom against the live EventSource hung
the proof shell — the very class of shutdown/liveness trap the force-close fix
addresses; the CDP run above is the page evidence. The first proof attempt's
server was SIGKILLed by me to unstick it; the fixed shutdown was then verified
both by the spawned-CLI test and the CDP run's clean SIGTERM.)

## Merge instructions & graduation

1. From repo root: `git apply apps/winkit/sprint/114-portaltail.patch`
2. `node --check apps/winkit/sprint/99-portal.mjs apps/winkit/sprint/99-portal.js`
3. `node --test apps/winkit/sprint/99-portal.test.mjs apps/winkit/sprint/114-portaltail.test.mjs`
4. Then delete/retire `sprint/103-journalserver.mjs` standalone use (the 103 page
   remains as the standalone variant; its tailer core now lives inlined in 99).

Graduation note: when the portal graduates out of `sprint/` (e.g. to `scripts/`),
the inlined tail reader travels with it unchanged — it has no `sprint/103`
dependency. The one remaining sprint coupling is the `./22-journal.mjs` import for
frame parsing/rendering (plus the page's 70/82 view-model imports and the 60/74
subprocess scripts, all pre-existing portal dependencies); inlining 22's
`parseJournal`/`humanLine` at graduation time is a mechanical follow-up, not a
design change.

## Limits

- One-way stream: SSE only, no backpressure beyond TCP; slow clients share the
  same per-subscription readers (each re-reads the file — fine at loopback scale).
- `fs.watch` is a promptness hint; the size poll (`--tail-poll-ms`) is authoritative.
- The patch touches only the three 99 files; `sprint/103-*` remains the standalone
  server/page until the orchestrator retires it post-merge.
