# OSS adoption register (clean-room)

Status: audit/spec only; **no new third-party code is adopted by this document**. Checked 2026-12-23. Before an adoption PR, re-fetch the exact pinned tag/commit's LICENSE and notices, inspect the actual files and transitive dependencies, run security review, and update `THIRD_PARTY_NOTICES.md` in that same PR. License names below are candidate signals, not a substitute for exact-version verification. This is not legal advice.

## Legal boundary and handling rules

Permissive MIT/Apache-2.0/BSD/ISC code can be adopted only with license conditions met, required notices preserved, and a pinned version. GPL/AGPL and source-available/restrictive licenses are inspiration-only unless Winkit explicitly accepts the obligations after counsel review. Do not copy proprietary code, prompts, text, icons, logos, or assets. Competitor products (Manus, Devin, Dot/Dots, Muse, Grok Bot, Skydive) are behavior-only references. AutoGPT's PolyForm Shield platform is not permissive for a competing product; treat as inspiration-only. No code adoption is authorized merely because a project appears in a list.

## Candidate register

| Project | Candidate license (verify exact revision) | Candidate scope / path to inspect | Integration seam | Decision |
|---|---|---|---|---|
| AutoGPT | AutoGPT Classic reported MIT; platform reported PolyForm Shield | Classic repository `autogpt/`; exclude `autogpt_platform/` from copying | Adapter or isolated reference only | Classic eligible for audit; platform inspiration only; verify subdirectory boundaries at pinned revision |
| OpenCode | MIT | `packages/opencode/src/` (inspect tool execution, session and permission modules at pinned revision) | RunnerAdapter first; dependency only if protocol/API is stable | Candidate for task execution compatibility; do not wholesale vendor |
| Pi | MIT | `packages/agent/src/` / relevant repository agent runtime paths (confirm names at pinned revision) | RunnerAdapter | Compare minimal agent loop and streaming semantics; no adoption selected |
| OpenAI Codex CLI | Apache-2.0 | `codex-rs/` (inspect sandbox/approval and exec paths at pinned revision) | RunnerAdapter or subprocess protocol | Strong candidate for coding runner; sandbox security review mandatory |
| Aider | Apache-2.0 | `aider/` (inspect repo map, edit and git integration modules at pinned revision) | RunnerAdapter | Candidate for repository editing; avoid mixing its UI/copy into Winkit |
| Cline | Apache-2.0 | `src/` (inspect tool/approval and browser interfaces at pinned revision) | Adapter; no direct UI reuse | Candidate for approval patterns and tool protocol; review extension permissions |
| Goose | Apache-2.0 | `crates/` and `extensions/` (inspect execution, MCP and extension isolation) | RunnerAdapter + MCP boundary | Candidate for MCP/tool execution; extension sandbox review first |
| OpenHands | MIT | `openhands/` or current runtime package paths (verify repository layout) | RunnerAdapter / isolated runtime | Candidate for workspace execution and checkpoint research; dependency footprint/security review |
| Browser Use | MIT | `browser_use/` (inspect browser/session/control and extraction modules) | BrowserDriver adapter behind Winkit approvals | Highest-value browser candidate; user-session isolation, auth, prompt injection, and action verification required |
| Cua Driver | MIT | repository driver packages (verify current layout and exact LICENSE) | ComputerControl adapter | Candidate only after capability probing and explicit user takeover/consent tests |
| models.dev | MIT | catalog/source modules at pinned revision | Existing catalog data/dependency seam | Already used per repository records; audit notice/version in package lock and `THIRD_PARTY_NOTICES.md` before modifying |

Projects/repos to verify from upstream, not untrusted mirrors: [AutoGPT](https://github.com/Significant-Gravitas/AutoGPT), [OpenCode](https://github.com/anomalyco/opencode), [Pi](https://github.com/badlogic/pi-mono), [Codex CLI](https://github.com/openai/codex), [Aider](https://github.com/Aider-AI/aider), [Cline](https://github.com/cline/cline), [Goose](https://github.com/block/goose), [OpenHands](https://github.com/All-Hands-AI/OpenHands), [Browser Use](https://github.com/browser-use/browser-use), [Cua](https://github.com/trycua/cua), [models.dev](https://github.com/models-dev/models.dev). URLs identify audit targets only; live license text and exact revision were not fetched in this turn. Thus this table is deliberately **not license evidence**.

## Ranked adoption work for overnight personal runs

Effort is rough engineering sizing for one engineer, including tests but excluding upstream review/approval delays. Selection is conditional on exact-revision audit.

| Rank | Slice | Effort | Acceptance tests |
|---:|---|---:|---|
| 1 | Browser-control adapter (Browser Use as candidate, Winkit-owned browser policy and UI) | 5–8 engineer-days | adapter capability probe fails closed; isolated profile per admin/run; no secret/cookie in model transcript or logs; prompt-injection page cannot authorize external action; consequential click pauses for payload-bound grant; resume does not replay completed side effects; stop/cancel and uncertainty receipt tested |
| 2 | RunnerAdapter conformance + OpenCode/Codex candidate adapters | 4–7 days each | pinned runner version; argv-only launch, cwd constrained to workspace, allowlisted env/key references, deadline/cancel, stdout/stderr redaction; malformed/truncated output classified; timeout and crash become `UNCERTAIN`; terminal event exactly once; no host escape in adversarial fixtures |
| 3 | Checkpoint/replay compatibility research (not wholesale checkpoint import) | 3–5 days | process restart restores journal and workspace identity; expired or unsafe state refuses resume; side-effect boundary marked; exactly-once terminal transition; replay hash/receipt stable |
| 4 | Sandboxed tool execution comparison (Codex/OpenHands/Goose candidates) | 5–10 days | deny-by-default filesystem/network; resource ceilings; mount and symlink escape tests; no privileged host socket; tool allowlist; secrets absent from child environment except scoped references; kill tree on budget/deadline |
| 5 | Repository editing (Aider/Codex/OpenCode candidates) | 3–6 days | diff scoped to workspace; preserve user changes; test command timeout; no implicit commit/push; verify diff and report changed paths; failure leaves recoverable workspace |
| 6 | Cua computer control | 5–9 days | capability negotiation only; takeover signal pauses agent; visible indicator; screen/keyboard permissions tested; sensitive-screen exclusion; resume requires fresh state check; no silent unattended destructive actions |

Do not ship a fork or vendor a large runtime before measuring whether RunnerAdapter can cover the needed behavior. Prefer upstream dependency/subprocess seams; if code is copied, record exact source commit, paths/line ranges, modifications, and notices here and in `THIRD_PARTY_NOTICES.md`.

## Security review checklist

- Pin immutable commit and verify signed release/checksum where available; capture LICENSE, NOTICE, SBOM, and dependency tree.
- Check license of every copied file and vendored/transitive component, including generated assets. Reject incompatible or ambiguous provenance pending legal review.
- Review subprocess construction, shell injection, path traversal/symlinks, archive extraction, network egress/SSRF, browser profile/cookie handling, prompt injection, credential propagation, telemetry, update mechanism, and deserialization.
- Threat-model overnight operation: resource exhaustion, stale approval, duplicate execution after crash, malicious repo/web page, daemon compromise, and false completion claims.
- Run static/dependency scanners plus adversarial tests; document exceptions and rollback procedure. Never treat upstream sandbox labels as proof of Winkit isolation.

## First adoption PR proposal (not opened here)

Start with a **thin browser-driver capability adapter**, not a vendor drop. First PR should either select a specific MIT revision with archived license evidence and tests, or keep the interface/stub only if audit cannot establish the exact license/version. Scope: capability negotiation, browser session ownership, action policy hooks, structured outcomes; no competitor UI or copy. Keep changes isolated under computer-control adapter seam and add notice only if code/dependency is actually added. Block merge on all acceptance tests above, security review, CI green, and explicit manual smoke test. This document does not claim that an adoption PR has been opened.

## Winkit evidence and references

- Existing adapter boundary and fail-closed capability probing: `docs/computer-control.md`.
- Existing worker-adapter notes: `docs/CEO-COMMS.md` step 99; confirm current implementation/tests before reusing.
- Existing notices: `THIRD_PARTY_NOTICES.md`; current app dependency manifests include `apps/winkit/package.json` and lockfile.
- Product/competitor legal boundaries: `docs/COMPETITOR-PARITY.md`.
