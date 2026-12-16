# humanLine shape audit & fix — BUILDER-59

`humanLine()` (in `sprint/22-journal.mjs`, mirrored byte-identically in
`sprint/22-player.js`) is the one-line renderer behind the Player UI, the tail CLI,
and journal text search. Census first, fix second: every real frame shape in
`~/.winkit/runs/*.ndjson` (24 journals, 325 frames, read-only scan) was enumerated
with counts and rendered through the pre-fix code before anything changed.

## Census — every real shape, before → verdict

| # | Shape (`type[:subtype] [blocks]`) | Frames | Before (sample render) | Verdict |
|---|---|---|---|---|
| 1 | `assistant [text]` | 39 | `OK` (sample content was literally "OK") | OK |
| 2 | `assistant [tool_use]` | 36 | `⚙ ToolSearch` | OK |
| 3 | `user [tool_result]` | 35 | `user: [object Object]` | **POOR — the wart** |
| 4 | `system:api_retry` | 30 | `system` | **POOR — error/status/attempt dropped** |
| 5 | `winkit:run:started` | 24 | `run started <id> · turn <t> · detached` | OK |
| 6 | `winkit:run:contexts` | 24 | `winkit:run:contexts` | **POOR — bare label** |
| 7 | `winkit:exit` | 24 | `exit code 0` | OK |
| 8 | `winkit:checkpoint` | 24 | `checkpoint 24b3b46 · 0 files +0/−0 · turn …` | OK |
| 9 | `system:init` | 22 | `system` | **POOR — tools/cwd/model dropped** |
| 10 | `result:success` | 21 | `result` | **POOR — result text/cost dropped** |
| 11 | `winkit:approval:flagged` | 14 | `winkit:approval:flagged` | **POOR — bare label** |
| 12 | `winkit:run:policy_applied` | 11 | `winkit:run:policy_applied` | **POOR — bare label** |
| 13 | `winkit:stderr` | 4 | `stderr: [claude-code:unrecognized_model] …` | OK |
| 14 | `winkit:run:jit` | 4 | `winkit:run:jit` | **POOR — bare label** |
| 15 | `winkit:run:brain_context` | 4 | `winkit:run:brain_context` | **POOR — bare label** |
| 16 | `winkit:routing_health` | 4 | `winkit:routing_health` | **POOR — bare label** |
| 17 | `system:task_started` | 2 | `system` | **POOR** |
| 18 | `system:task_notification` | 2 | `system` | **POOR** |
| 19 | `winkit:loopguard` | 1 | `winkit:loopguard` | **POOR — bare label** |

**174 of 325 real frames (53%) rendered poorly** — lossy bare labels, plus 35 frames
printing the literal `[object Object]`. Latent bugs found while auditing (not yet
triggered by fleet data but reachable): `shortSha` returned non-strings verbatim
(`postSha` as an object → `[object Object]`), and any object-valued `message/text/code`
field flowed through `String()` concatenation in several branches.

## Fix (both copies, identical logic)

- **`user` frames** now render block-by-block: text blocks joined, `tool_result` blocks
  as `tool result: <preview>` (+ `FAILED` when `is_error`/`isError`), `image` → `[image]`,
  `tool_reference` → `[tool_reference <name>]`, `thinking` → `💭 <preview>`, other blocks
  by type name. Tool-result previews fall back to referenced tool names when content has
  no text (a real fleet variant).
- **`assistant`**: thinking blocks surface as `💭 <preview>` segments alongside text and
  the existing `⚙ tool, …` suffix (existing renders without thinking are unchanged).
- **`system`**: subtype-aware — `api_retry` keeps error/status/attempt/retry-delay,
  `init` keeps tool count/cwd/model, task frames keep type/description/status/summary.
- **`result`**: subtype + result-text preview + duration + cost when present.
- **`winkit:*`**: salient-field renderers for `run:contexts`, `run:policy_applied`,
  `run:jit`, `run:brain_context`, `routing_health`, `approval:flagged/pending`,
  `loopguard`; the default branch now only appends scalar text fields.
- **Guards**: `asText()` (only strings/numbers/booleans coerce — `[object Object]` is
  structurally impossible), `scalarOr()` for numeric/string fields (`filesChanged`,
  `exit code`, shas via fixed `shortSha`), depth-capped block collection (≤8) so
  nested/cyclic shapes terminate, and a top-level try/catch fallback. Still pure,
  synchronous, dependency-free.
- **Truncation (documented):** every rendered line is capped at **180 characters**
  (`HUMANLINE_LIMIT`), cut with `…`; inner segments use smaller caps (text 140,
  thinking 60, tool preview 90).

### Before → after (real samples)

| Shape | Before | After |
|---|---|---|
| `user [tool_result]` | `user: [object Object]` | `tool result: (Bash completed with no output)` |
| `user [tool_result]` (refs) | `user: [object Object]` | `tool result: mcp__computer__computer_observe, mcp__playwright__browser_snapshot, …` |
| `system:api_retry` | `system` | `system:api_retry server_error (502) attempt 1/10 · retry in 511ms` |
| `system:init` | `system` | `system:init · 70 tools · /workspace · claude-sonnet-4-5` |
| `result:success` | `result` | `result:success · OK · 3800ms · $0.14` |
| `winkit:run:contexts` | `winkit:run:contexts` | `winkit:run:contexts · 48260 tok ctx · 0 contexts · toolSearch auto:5` |
| `winkit:approval:flagged` | `winkit:approval:flagged` | `winkit:approval:flagged · Bash · risk=execute · mode=guarded` |
| `winkit:loopguard` | `winkit:loopguard` | `winkit:loopguard · Bash · strikes 1 · -> steer · action repeated 3x in last 6 steps` |
| `winkit:routing_health` | `winkit:routing_health` | `winkit:routing_health · 35 providers · 30 error` |

Unchanged shapes keep byte-identical renders (assistant text/tools, checkpoint, exit,
stderr, run:started, log, ready), which is what keeps the 22/36/47 suites green unmodified.

## Tests

- **Failing-first proof:** new `sprint/59-humanline.test.mjs` failed 8/9 against the old
  code (parity passed trivially — both copies shared the wart).
- **After fix: `59-humanline` 9/9 pass** — every census shape, both `is_error`/`isError`
  variants via standalone and nested tool results, thinking mixes, all bare-label winkit
  sub-events, 24 adversarial fixtures (null/string/numeric/nested/circular content,
  object shas, object error fields) asserting *never throws, always string, never
  `[object Object]`*, 180-char truncation with ellipsis, and mirror parity.
- **Downstream suites, all green unmodified:** `22-journal.test.mjs` **17/17** (including
  the player-mirror parity test, mechanism untouched), `36-journalaudit.test.mjs` **10/10**,
  `47-journal-tail.test.mjs` **8/8**.
- `node --check` clean on `22-journal.mjs`, `22-player.js`, `47-journal-tail.mjs`.

## Real-fleet proof

Tailer `--replay --no-follow` (bounded) over the real journals, which import the fixed
`humanLine` from `22-journal.mjs`:

- **Newest journal** (`036baf73…`, 20 frames): previously-broken lines now render e.g.
  `tool result: mcp__computer__computer_observe, mcp__playwright__browser_snapshot, mcp__winkit-plugins__…`,
  `tool result: File created successfully at: /workspace/livetest-result.txt …`,
  `system:init · 70 tools · /workspace · claude-sonnet-4-5`,
  `result:success · Done. Brief reply.Live test complete: … · 48461ms · $0.28`. Exit 0, 20/20 shown.
- **All 24 journals**: **325 frames rendered, 0 non-zero exits, and
  `grep -c '\[object Object\]'` over the combined output = 0.** Per-journal frame counts
  (tailer summaries, in filename order): 0189044d:8, 036baf73:20, 051dba7f:7, 0597472b:7,
  0b7dfda9:8, 0ea1fc52:8, 30e641fb:7, 45d5804e:8, 47743127:11, 54f949f0:15, a2a1c76b:8,
  acc0f378:30, bb230df1:18, c09cfa62:17, db78c392:11, e144ddab:8, e3c928f6:18, e465d61b:15,
  e7b2b720:7, e7fb7b31:5, efd85443:70, f1ddbc62:7, f5cf4981:5, f8b6d4d9:7 — total **325**,
  matching the census and Integrity-36 exactly.

## Player UI note

`22-player` needs **no further change beyond the mirror** already applied: it consumes
`humanLine` for its event list/detail rendering, so user/system/result/winkit lines
improve automatically wherever the player displays real journals (its built-in sample
uses assistant/tool shapes whose renders are unchanged). The parity tests in both
`22-journal.test.mjs` and `59-humanline.test.mjs` (vm-loaded mirror comparison) guard
against future drift between the two copies.
