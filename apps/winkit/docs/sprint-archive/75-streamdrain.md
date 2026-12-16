# 75 — Stream drain residuals: provider SSE + WebSocket upgrades (STREAM DRAIN BUILDER-75)

Closes the two residuals inventoried by 63-sse: provider-translation streaming
responses and WebSocket upgrades still burned the 5 s force cap at daemon
shutdown because nothing registered or ended them. This build delivers an
executable inventory (`75-streaminventory.mjs`), a drain harness with real-route
reachability attempts plus in-process mechanism fixtures
(`75-streamdrain.mjs`), and a mechanically generated, temp-verified patch
(`75-streamdrain.patch`, **not applied** — orchestrator merges).

Headline verification (temp trees, pristine-current vs patched, identical
harness): patched daemon boots, `node --check` passes, `/events` control still
drains clean-end in 12 ms, real-route gate behaviour unchanged (provider 401s,
WS 401s), and the in-process fixtures prove the two new mechanisms end held
streams promptly (reader-cancel → protocol-end frames + clean `res.end`;
tracked `socket.end()` → clean FIN, upstream destroyed by pre-existing close
handlers). What is **not** claimed: an end-to-end held provider stream or held
WS socket draining on the real daemon — both are unreachable from a temp home
without a VM (evidence below), so those hunks are verified by code + fixture,
labelled as such, and each hunk is independently droppable.

## Inventory (`node sprint/75-streaminventory.mjs`, current daemon, 13,769 lines)

The inventory script scans the live source (no hardcoded line numbers) for
`text/event-stream` sites, `res.write(` loops, and upgrade routes:

| Stream type | Route / handler | Site | Lifetime bound | Covered by 63? |
|---|---|---|---|---|
| SSE | `/runs/:id/stream` [`streamRun`] | `public/winkit.mjs:10568` | unbounded (+15 s keepalive) | **yes** (register+dispose) |
| SSE | `/events` [(router)] | `public/winkit.mjs:13685` | unbounded (+20 s keepalive) | **yes** (register+dispose) |
| SSE | provider gateway [`gatewayMessages`] | `public/winkit.mjs:12301` reader loop; passthrough twin at 12291 | upstream (`reader.read()` / `for await` over fetch body) | no → **this patch** |
| SSE | provider translation [`streamTranslate`] | `public/winkit.mjs:12439` | upstream (`reader.read()` loop) | no → **this patch** (dead code today, see below) |
| WS upgrade | `/workspaces/:id/vnc` websockify relay [`handleUpgrade`] | `public/winkit.mjs:12873` | unbounded byte pipe | no → **this patch** (socket tracking) |
| WS upgrade | preview HMR `/workspaces/:id/preview/ws/:port/…` [`createPreviewUpgradeHandler`] | `public/winkit.mjs:13199` | unbounded byte pipe | no → **this patch** (socket tracking) |
| WS upgrade | all other paths | `public/winkit.mjs:13712` | — | n/a (`rejectUpgrade` destroys socket) |

`res.write(` loops outside the `json` helper group under: `streamRun` (3),
`gatewayMessages` (3: passthrough + translated + error frame), router/`/events`
(2), `createSecretProxyHandler` (1 — ordinary proxied request/response, not a
held stream), `startRun` (1 — ndjson run output to the attached HTTP client,
bounded by `stopRun`/process close at shutdown), `sseWrite` (1, streamRun's
writer), `streamTranslate` (1), `writeLocalPairSecret` (1 — in fact the shutdown
handler's own log line region), `ndjsonStart` (1 — attached-run ndjson, bounded
like `startRun`). Only the first four rows above are indefinite/upstream-held
streams; the rest are in-flight-request writes that Patch B drain already
handles by waiting.

Two reachability facts the harness established empirically (temp home, paired
via stdout code):

- **Provider gateway is unreachable without a VM.** `gatewayMessages` is only
  entered via `handleTranslatorRequest` with `w.secrets.translator` configured,
  and that config is built inside `startRun` from the `/run` body
  (lines ~4645–4690) — `startRun` itself needs a live VM. The legacy
  `/anthropic/v1/messages` entry additionally requires the per-workspace
  `proxyToken` (`randomToken(24)` at `ws()` creation, line 1695; in-memory
  only, never exposed by an API). Attempts from a paired temp session:
  bearer pairing-token → **401**, `x-api-key` pairing-token → **401**,
  no-auth → **401**; `GET /providers` (paired) → 200 (read-only listing shape
  confirmed, no streaming possible through it).
- **`streamTranslate` is dead code today.** Its only caller path is
  `proxyMessages` (line 12503), which has **zero** call sites in the current
  daemon (inventory counts 1 occurrence incl. the definition). The live
  translated-stream path is `gatewayMessages`' reader loop (12301). The patch
  still registers `streamTranslate` identically (3 lines, future-proofing if
  `proxyMessages` is revived) — labelled dead-code in the inventory, and the
  hunk is the most droppable one if the merger prefers dead code untouched.
- **WS upgrades are ticket+VM gated, gate first.** Bogus-ticket handshakes:
  `/workspaces/default/vnc?ticket=bogus` → **401**,
  `/workspaces/default/vnc` → **401**,
  `/workspaces/default/preview/ws/3000/?ticket=bogus` → **401** — all rejected
  at `tickets.consume`/`tickets.check` before any VM contact
  (`handleUpgrade` lines 12882/13204). A *held* upgraded socket therefore
  cannot be established in a temp home without a running workspace VM.

## Harness results (`node sprint/75-streamdrain.mjs`, temp-tree runs)

| Scenario | Unpatched75 (current daemon) | Patched75 | Reading |
|---|---|---|---|
| CTRL `/events` SIGTERM | exit 3 ms, clean-end, shutdownFrame | exit 12 ms, clean-end, shutdownFrame | 63 coverage intact, no regression |
| P-ATTEMPT real provider routes | 401 / 401 / 401, providers-list 200, exit 2 ms | identical | Reachability verdict above; patch changes no gate behaviour |
| P-FIXTURE reader-cancel replica | patched-shape: clean-end + `message_stop`, upstream closed; control (no cancel): still open after 1600 ms | same fixture (mechanism is daemon-independent) | **Cancel → `done` → loop's own protocol-end frames + `res.end()`**; upstream stub sees disconnect immediately |
| W-ATTEMPT real WS upgrades | 401 / 401 / 401, exit 2 ms | identical | Ticket gate precedes VM; no held socket to drain |
| W-FIXTURE tracked pipe replica | tracked: client `close` hadError=**false** at drain instant, upstream destroyed by existing close handler; control: still open | same fixture | **`socket.end()` → clean FIN (no RST), existing `socket.on("close") → upstream.destroy()` reaps the far side** |

Fixture fidelity notes (why these replicas prove the patch mechanisms):
P-FIXTURE copies the daemon loops' exact shape — `reader.read()` loop, line
split, translated frames, and the tail secuencia `close()` → `message_stop` →
`res.end()` (daemon lines 12493–12500 / 12342–12347) — with the patch's dispose
(`reader.cancel()` only, no frame, no direct `res.end()`). W-FIXTURE copies
`handleUpgrade`'s pipe topology including its pre-existing
`socket.on("close", () => upstream.destroy())` (line 12914) and the preview
handler's `socket.on("close", () => child.kill("SIGKILL"))` (line 13238)
pattern, with the patch's tracking + `socket.end()` added.

## Patch (`sprint/75-streamdrain.patch`, 7 hunks, mechanically generated)

Generated by unique-anchor edits on a temp copy → `git diff` (root-relative
`a/apps/winkit/public/winkit.mjs`); re-verified in a fresh temp tree:
`git apply --check` clean, applies, `node --check` passes, full harness runs
above against both trees (`VERIFY_PASS`). Hunks in file order, each
independently optional:

1. **Passthrough nap** (`gatewayMessages` anthropic passthrough, ~12291):
   register `{frame:false, endResponse:false, dispose: cancel r.body}` before
   the `for await` loop; unregister on `res` finish. Cancelling the web stream
   ends the iteration; the existing `return res.end()` then runs untouched.
2. **Gateway reader** (~12315): same record shape around `reader`; dispose
   `reader.cancel()`. The loop breaks on `done` and emits its own protocol-end
   frames (`enc.push(parser.end())`, `enc.end()`) before `res.end()` — no
   foreign `event: shutdown` frame is injected into the provider protocol
   stream (that would corrupt Anthropic/OpenAI SSE framing).
3. **`streamTranslate` reader** (~12459): identical record (dead code today;
   drop this hunk if preferred — nothing depends on it).
4. **Shutdown loop flags + upgrade sockets** (~12694): the 63 loop now honours
   `frame !== false` / `endResponse !== false`, then ends every tracked
   upgrade socket with `sock.end()` (FIN after queued bytes; deliberately not
   `destroy()`, which would RST) and clears both sets.
5. **VNC socket tracking** (~12907): add the upgraded socket to
   `liveUpgradeSockets` (unregister on its `close`) just before the upstream
   connect. Per-route semantics: this is a raw websockify byte pipe — there is
   no daemon-side WS framing to send a close frame through safely without
   parsing frames, so `socket.end()` (FIN) is the graceful choice; the browser
   WebSocket surfaces it as a disconnect (abnormal-closure class) and noVNC
   reconnects, identical in effect to any daemon restart today, minus the RST.
   The existing close handler destroys the upstream websockify socket.
6. **Preview socket tracking** (~13230): same registration in
   `createPreviewUpgradeHandler`; `socket.end()` triggers the existing
   close handler that `SIGKILL`s the in-VM relay child. (The factory is
   exported for tests; the registration uses only `socket.on`, which existing
   code already requires of the socket.)
7. **Registry** (~13276): `liveUpgradeSockets` Set beside `liveSseResponses`.

## Residual risks (what can still hit the 5 s force cap, and why it's bounded)

- **A peer that stops reading.** `socket.end()`/FIN and `res.end()` queue
  behind unsent kernel buffers; a dead-but-silent client (full receive window)
  can still hold `server.close()` until the force timer. Bounded at 5 s,
  pre-existing class; follow-up would be per-socket `destroySoon()` after a
  short grace — deliberately not in this patch (data-truncation risk).
- **Provider loop stuck outside `read()`.** Cancel resolves a pending `read()`;
  a loop wedged in synchronous line processing (parser/encoder) notices only at
  its next `read()`. In practice chunks are small; worst case is the force cap.
- **Upstream fetch not yet streaming.** Registration happens after upstream
  headers arrive (`reader` exists); a request still in the attempt/failover
  phase at SIGTERM is an ordinary in-flight request under Patch B semantics.
- **`startRun` ndjson output** (attached `/run` HTTP response) is not an SSE
  registration site: shutdown already stops runs (`stopRun` in the handler),
  which closes the proc and ends that response; if a run ignores SIGTERM the
  force cap bounds it, as today.
- **Secret-proxy handler** (`createSecretProxyHandler`, one `res.write` site)
  serves ordinary proxied request/response cycles on its own per-workspace
  server; in-flight exchanges drain under the same close semantics — no held
  stream type was found there by the inventory.

## Merge instructions

From the **repo root** (`/Users/yaeger/Desktop/winkit`), paths root-relative,
no `--directory` needed:

```bash
git apply --check apps/winkit/sprint/75-streamdrain.patch
git apply apps/winkit/sprint/75-streamdrain.patch
node --check apps/winkit/public/winkit.mjs
node apps/winkit/sprint/75-streaminventory.mjs   # expect covered-by-63 column to now also mark provider/WS rows via liveSseResponses/liveUpgradeSockets sites
node apps/winkit/sprint/75-streamdrain.mjs       # CTRL fast+clean; attempts 401; fixtures pass
```

The real daemon was not modified by this build (all edits in temp trees;
every script here only reads/copies it). Provenance for the paranoid:
session-start worktree md5 was `f7a5451af1518d196f2c6d4c5f9e7fd8` (already
containing 63-sse as uncommitted worktree changes over HEAD `2a17bf3`);
mid-session the worktree changed again to `e6191e1ffdaf3f2e6de4738d702a52c9`
(mtime 21:13 — `git diff` vs index shows the 63-sse hunks landing as
uncommitted changes plus unrelated context-compaction hunks at lines
9487–12045 from a concurrent builder). This patch was **re-checked against
those current bytes** after that landing: `git apply --check` clean, applies,
patched copy passes `node --check`. Suggested merge order if splitting: hunks
7+4 (registry + shutdown loop) with 1+2 (gateway) as one unit, 5+6 (sockets)
as a second unit, 3 (dead-code `streamTranslate`) optional.
