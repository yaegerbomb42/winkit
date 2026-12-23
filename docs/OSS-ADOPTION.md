# OSS adoption audit — permissive code only, RunnerAdapter seam

Audit date: 2026-12-23. Scope: AutoGPT, OpenCode, Pi, Codex CLI, Aider, Cline, Goose, OpenHands, Browser Use, Cua Driver, models.dev. Proprietary systems (Manus, Devin, Dot, Muse, Grok Bot) are covered in §6 as clean-room specs, no code.

## 0. Rules used

- License evidence = the repo's own LICENSE file or the GitHub API `license.spdx_id`, read 2026-12-23. "File read" means the LICENSE text itself was read; "API" means only the SPDX id was read.
- MIT / Apache-2.0 / BSD / ISC → code may be adopted with attribution. GPL / AGPL / Polyform / FSL / "NOASSERTION" → inspiration only.
- Evidence level per row: **verified** = path (and line, where given) was opened in a clone at the pinned SHA this session. **candidate** = known to exist or plausible, path/lines NOT opened this session; must be verified at pin time in the adoption PR before any copy.
- Pins below are the `main`/`dev` HEAD SHAs cloned this session unless a release tag is shown. Production adoption should re-pin to the latest release tag and re-run this check.
- Winkit is Node `.mjs`. Verbatim TypeScript can be vendored; Rust/Python is a **port** (derivative work, attribution still required) or an **adapter** (spawn the tool as compute, no code copied).

## 1. Architecture: RunnerAdapter (competitors become compute)

Winkit owns deadline, budget, approvals, checkpoints, verification, replay. A runner only executes steps.

Existing seam: `server/winkit/daemon/runs/claude-engine-adapters.mjs` already defines a frozen adapter with `id` and `buildInvocation({prompt, sessionId, extraArgs, env}) → {command, args, env}` (`createClaudeCodeAdapter`, top of file). Runs spawn that process from `daemon/runs/claude-code.mjs`. `docs/PRODUCT-GAPS.md` #2 already names OpenCode/Pi/Codex adapters as the way to remove the single-engine dependency. No `RunnerAdapter` identifier exists in the repo (grep: zero hits), so this is the first definition.

Proposed contract (one file, `daemon/runs/runner-adapter.mjs`, ~80 lines):

```
RunnerAdapter {
  id, license, pinnedVersion,
  detect(env)            -> { available, version, installHint }   // preflight BEFORE reserving budget
  buildInvocation(task)  -> { command, args, env, cwd }
  parseStream(line)      -> RunEvent | null    // normalised: step, tool_call, usage, final, error
  capabilities           -> { resume, mcp, edit, browser, computer }
  gates                  -> "wrapped"          // Winkit approvals/ledger sit outside the runner
}
```

Rules: Winkit never trusts a runner's own "done"; the verification phase decides verified/unverified/UNCERTAIN (`daemon/runs/pillar1.mjs:68-93`). Runner tool calls that are consequential are flagged and notified today, not pre-gated (`docs/walkaway.md` honest limits) — adapters must route through the pretool hook (`server/winkit/vm/pretool-hook.cjs`) or run with the runner's own approval mode set to "ask" and bridged to `daemon/platform/approvals.mjs:95`.

## 2. License and pin table

| Project | License evidence | Evidence level | Pin used | Notes |
|---|---|---|---|---|
| OpenAI Codex CLI (`openai/codex`) | Apache-2.0; LICENSE read; NOTICE read (only mentions Ratatui, irrelevant to the file we adopted) | file read | `254fb6369c0ee81c68cdcf0c996116e7156410a4` (main; latest release `rust-v0.180.0`) | Rust. First adoption (§4) |
| OpenCode (`anomalyco/opencode`, formerly `sst/opencode`, redirect) | MIT; LICENSE read ("Copyright (c) 2025 opencode") | file read | `176e95d3a6f4ac78d9f1e2102abb65219419c7e9` (dev; latest release `v2.6.7`) | TypeScript monorepo; edit tool is Effect-coupled (§3) |
| Pi (`earendil-works/pi`, formerly `badlogic/pi-mono`, redirect) | MIT; LICENSE read ("Copyright (c) 2026 Earendil Inc.") | file read | not cloned this session | TS; modules **candidate** |
| Cline (`cline/cline`) | Apache-2.0; LICENSE read | file read | `9989d14323e87ca176c90916100e9437751b9129` (main; latest `v4.1.30`) | Mostly VS Code-bound code |
| Goose (`aaif-goose/goose`, formerly `block/goose`, redirect) | Apache-2.0; LICENSE read | file read | `2c15ebd09365436b0e81a1d482f0e9bfef1708f8` (main; latest `v1.64.0`) | Rust |
| Aider (`Aider-AI/aider`) | Apache-2.0; `LICENSE.txt` read | file read | `5dc9490bb35f9729ef2c95d00a19ccd30c26339c` (main; latest `v0.86.0`, last push 2026-05) | Python; slow-moving |
| OpenHands (`OpenHands/OpenHands`, formerly `All-Hands-AI`) | MIT; root LICENSE read ("Copyright © 2025 OpenHands contributors") | file read | not cloned; latest `v1.58.0` | **Check subtree licenses at pin** — some subdirectories in this project family carry separate terms; adopt only files under the MIT root and re-confirm per directory |
| Browser Use (`browser-use/browser-use`) | MIT; LICENSE read ("Copyright (c) 2024 Gregor Zunic") | file read | `68dd14f0b5203a086dac0f50acee6b3322e4bd7f` (main; latest `1.0.12`) | Python library; cloud product is separate and paid |
| Cua Driver (`trycua/cua`) | MIT by API SPDX; root LICENSE path 404 on raw `LICENSE` (file name differs) | API only | not cloned; latest tag seen `cua-spaces-v0.44.1` | **Sub-products differ**: `docs/computer-control.md:2` records Spaces = FSL-1.1-MIT and cua-som = AGPL → excluded. Only the driver subtree may be used, after reading its own license file |
| models.dev (`anomalyco/models.dev`, formerly `sst/models.dev`) | MIT by API SPDX | API only | not cloned | Winkit already bundles a catalog derived from it (`docs/adapter-conformance.md`: 330 providers / 10,714 models). **Gap:** `THIRD_PARTY_NOTICES.md` has no models.dev entry — add it as adopted *data* (follow-up #1) |
| AutoGPT (`Significant-Gravitas/AutoGPT`) | Root LICENSE read: `autogpt_platform/` = **Polyform Shield**, everything else MIT; GitHub API reports `NOASSERTION` | file read | latest `autogpt-platform-beta-v0.12.8` | Platform = inspiration only. MIT-licensed non-platform code (classic agent/Forge) is adoptable but low value for our loop |

## 3. Modules worth adopting (verified paths only)

| # | Source module (path:lines @ pin) | What it does | Seam | Verdict |
|---|---|---|---|---|
| A | `openai/codex` `codex-rs/apply-patch/src/seek_sequence.rs:1-115` (+ tests `:117-164`) | Finds a block of lines in a file by trying exact, trailing-space-insensitive, trim, then Unicode-punctuation-normalised matching | **Port** to JS (vendored derivative) | **Adopted in this PR** (§4) |
| B | `Aider-AI/aider` `aider/coders/editblock_coder.py:146` `perfect_replace`, `:157` `replace_most_similar_chunk`, `:243` `replace_part_with_missing_leading_whitespace` | Search/replace edit blocks with fuzzy fallbacks incl. missing leading whitespace | Port idea only; overlaps A | Defer. Useful follow-up: re-indent the replacement by the indentation delta, which A does not do (§4 risk) |
| C | `Aider-AI/aider` `aider/repomap.py:42` `RepoMap`, `:103` `get_repo_map`, `:365` `get_ranked_tags`, `:525` `nx.pagerank` | Repo map: tags → graph → PageRank → token-budgeted map | None | **Do not port.** Winkit already has its own implementation `daemon/runs/repo-map.mjs:178` (`pageRank`), `:281` (`buildRepoMap`); the gap is that it is unwired in the main run path (`docs/PRODUCT-GAPS.md` #7). Wiring beats adopting |
| D | `aaif-goose/goose` `crates/goose/src/permission/{permission_inspector,permission_judge,permission_store}.rs`; `crates/goose/src/security/{security_inspector,adversary_inspector,egress_inspector,scanner,patterns}.rs` | Tool-call permission levels with a remembered store; prompt-injection pattern scanner; egress inspection | Port patterns/data + architecture to JS; line ranges to be pinned in the PR | Best next for **tool sandboxing** (§5 #3). Files verified to exist; contents not read this session |
| E | `browser-use/browser-use` `browser_use/browser/{browser.py,local.py}` | Browser session management (library) | **Adapter**: run as an MCP server, consume through `daemon/computer/adapters.mjs:88` `createMcpAdapter`; never vendor | Value: browser control for runs. Winkit's adapter already refuses unadvertised tools (`docs/computer-control.md`) |
| F | `trycua/cua` driver subtree | macOS desktop control via MCP (`cua-driver mcp`) | **Adapter** over MCP (same seam as E) | Computer control; macOS-only; requires subtree-license read at pin |
| G | `openai/codex`, `anomalyco/opencode`, Pi, Cline CLI, Goose CLI as **runners** | Non-interactive agent CLIs | **RunnerAdapter** (§1): spawn, parse stream, no code copied | Removes the Claude-binary dependency (`docs/PRODUCT-GAPS.md` #2). Flags/streams for each CLI are **candidate**, verify at pin |
| H | `OpenHands/OpenHands` runtime / event-stream | Sandboxed action execution with an event log | RunnerAdapter or reference only | Large, Python/Docker; defer. Verify subtree licenses first |
| I | `anomalyco/opencode` `packages/core/src/tool/plugin/edit.ts` (393 lines), test `packages/core/test/tool-edit.test.ts` (974 lines) | Edit tool | None | **Rejected for verbatim copy**: opened and found it Effect-ecosystem-coupled (`import { Effect, Schema } from "effect"`, `Permission`, `FileMutation` internals) and it contains no fuzzy-replacer ladder. Porting cost > rewrite |
| J | `cline/cline` apps/vscode prompts and diff code | VS Code-bound | None | Searched for `levenshtein` / `BlockAnchor` / `constructNewFileContent`: no hits at this pin. Nothing adopted |
| K | `anomalyco/models.dev` data | Provider/model catalog | Already vendored data | Keep; add notice (follow-up #1); refresh by script, not by hand |

Checkpointing: nothing adopted. Winkit's own checkpoint layer is stricter (exclusive publish, terminal-absorbing, symlink refusal: `daemon/runs/checkpoints.mjs:76,163,210`) than anything we found worth porting.

## 4. First adoption (in this PR): Codex `seek_sequence` → `daemon/tools/seek-sequence.mjs`

- **What it fixes:** `applyPatch` was exact-substring only (`daemon/tools/coding.mjs:79` before the PR). Models routinely drift on indentation, trailing spaces and typographic quotes; one miss fails a step in an overnight run.
- **Change:** new `server/winkit/daemon/tools/seek-sequence.mjs` (JS port, attribution header with SHA + license + modifications). `applyPatchDetailed` in `coding.mjs` tries exact first (unchanged), then the ladder. `applyPatchesAtomic` now returns `match: "exact" | "fuzzy:<level>"` per file, so receipts never present drift as exact.
- **Differences from upstream:** returns the matched level; port follows the upstream *code* where its doc comment disagrees (upstream docs say "fall back to searching from start" for `eof`, the code does not; the port does not either, and a test pins that).
- **Safety additions that are ours:** a second match at any level → "not unique" (refuse, never guess); whitespace-only anchors never fuzzy-match; whitespace-significant files (`.py .yaml .yml Makefile Dockerfile` …) stay exact-only (`WHITESPACE_SIGNIFICANT` in `coding.mjs`), because the replacement is inserted as written and a re-indented block could change meaning; all-or-nothing atomic write unchanged.
- **Attribution/NOTICE:** Apache-2.0 §4 satisfied by (a) the header in the ported file, (b) a copy of the license at `legal/third-party/openai-codex-LICENSE-Apache-2.0.txt`, (c) new "Adopted source" section in `THIRD_PARTY_NOTICES.md`, generated from `ADOPTED_SOURCES` in `ops/scripts/lib/oss-attribution.mjs`, so the existing CI freshness check (`oss-notices.mjs --check`) now enforces it. Upstream NOTICE only concerns Ratatui, which this file does not use.
- **Security review:** pure function over strings; no I/O, no regex built from input, no eval. Cost O(lines x pattern lines x 4 levels), bounded by the tool input size limits (`TOOL_RUNTIME_LIMITS`, `daemon/tools/registry.mjs:33`). Paths are still jailed by `jailPath` (`coding.mjs:14`) before any read/write. Residual risk: `fuzzy:trim` on a whitespace-insensitive language can re-indent a block; accepted and labelled. Follow-up: indent-delta re-indent (idea B).
- **Tests ported/added:** `server/winkit/tests/seek-sequence.test.mjs` — the four upstream tests (exact, rstrip, trim, pattern-longer-than-input) + empty-pattern/eof/unicode-level, exact path unchanged, indentation drift applies and says so, ambiguity refused (two cases), whitespace-only refused, `fuzzy:false`, atomic no-write on failure, whitespace-significant files exact-only. `tests/oss-attribution.test.mjs` gained a check that every adopted entry has a full-SHA pin, a permissive license, an existing license text and file headers.
- **Results (local):** seek-sequence + code-loop + custom-tools + search-browser + coding-grep suites pass; `oss-notices.mjs --check` passes (542 packages, 0 violations).

## 5. Ranking for overnight autonomous runs (value / effort)

| Rank | Adoption | Area | Value | Effort | Acceptance test |
|---|---|---|---|---|---|
| 1 | Codex `seek_sequence` port | repo editing | High | S — **done** | tests in §4 |
| 2 | RunnerAdapter contract + Codex CLI adapter | repo editing / compute | High (removes single-engine dependency, adds a second model family runner) | M, 2-3 d | Fake-binary conformance test: `detect()` missing → install hint before budget reserve; stream fixture → normalised events; runner "done" with failing verification → not verified |
| 3 | Goose permission + injection scanner patterns (port) | tool sandboxing | High (untrusted web content during unattended browsing) | M, 3 d | Fixture corpus of injection strings is flagged; benign pages are not; flagged tool result is quarantined and the run records UNCERTAIN for any dependent external action |
| 4 | Browser Use as MCP adapter | browser control | Medium-High | M, 2-3 d | `createMcpAdapter` probe passes; unadvertised tool refused; run through approval gate for send/pay kinds |
| 5 | Cua Driver as MCP adapter (after subtree license read) | computer control | Medium (macOS only) | M, 2-3 d | Same probe test; takeover mid-action returns `HUMAN_CONTROL` with no verify claim (`docs/computer-control.md`) |
| 6 | OpenCode / Pi / Cline / Goose CLIs as additional RunnerAdapters | compute | Medium | S each once #2 exists | Same conformance suite |
| 7 | Wire existing repo-map into the main run path | token economy | Medium | S-M | Measured before/after tokens on a code task (pillar 2) |
| 8 | OpenHands runtime | sandboxing | Medium-Low | L | Defer |

Checkpointing: no adoption (Winkit ahead). Browser control #4, computer control #5, repo editing #1/#2, tool sandboxing #3.

## 6. Proprietary systems: patterns only, clean-room spec (no code)

Each spec is a behavior Winkit implements in its own words and code. Sources in `docs/COMPETITOR-PARITY.md` §2.

| Source system | Observed pattern | Winkit clean-room spec |
|---|---|---|
| Devin | Sessions boot from a frozen environment snapshot; idle sessions sleep and wake on a message; child sessions have their own budget and wake the parent | Per-run workspace created from a named template (repo + install steps) recorded in the journal; idle run suspends (no budget burn) and resumes from checkpoint on any inbound message; sub-runs take a slice of the parent ledger |
| Manus | Editable plan before run; test-run for automations; failed-on-vendor tasks refunded | Plan preview (COMPETITOR-PARITY #6); `test` flag on triggered runs that is metered but never performs external sends; ledger entries for provider-side failures marked non-chargeable |
| Dot (OpenAI) | Four rule levels per action class; advance approval scoped to channel/kind/time; sensitive steps handed to the user | Per-tool policy `auto / when-asked / ask / handoff` stored with the admin profile; approvals carry `{scope: once|run|window, expiresAt}`; password/money kinds hard-coded to `handoff` |
| Muse | Policy/monitor process separate from the agent's runtime; secrets held outside the agent's reach | Approval/secrets service in a separate process from the runner; runner receives short-lived scoped handles, never raw provider keys (matches vault design `docs/browser-vault.md`) |
| Grok Bot | Event-triggered routines with rate caps; approval cards that expire | Trigger runs honour per-trigger hourly caps; unanswered approvals expire into a paused run, not a silent skip |

## 7. Follow-ups (not done here)

1. Add models.dev catalog data (MIT) to `ADOPTED_SOURCES` and ship its license text.
2. Open the RunnerAdapter PR (#2 above) with the Codex CLI adapter; verify `codex exec` flags and JSON stream schema at the pinned release first (not verified this session).
3. Read Goose `permission/` and `security/` sources and pin line ranges before porting.
4. Re-confirm Cua Driver and OpenHands subtree licenses by reading each directory's own license file.
5. Indent-delta re-indent for fuzzy edits (idea B), then consider enabling fuzzy in whitespace-significant files.

## 8. PR status

Code, tests, notices and docs are committed on local branch `docs/competitor-parity-oss-adoption` of a clone of `yaegerbomb42/winkit`; a patch is provided. **A GitHub PR was not opened and CI was not run from this environment** (no push credentials). `DONE WHEN` items "PR opened" and "CI green" are therefore open; everything else is evidenced above.

## Adopted: Codex seek_sequence port (2026-12-23)

Apache-2.0 port in server/winkit/daemon/tools/seek-sequence.mjs, license at legal/third-party/openai-codex-LICENSE-Apache-2.0.txt, listed in THIRD_PARTY_NOTICES.md. Fuzzy applyPatch refuses ambiguity; whitespace-significant files exact-only.

## Shipped: OpenCode second RunnerAdapter (#670)

Merged on main before this extraction; see git history for the union doc version.
