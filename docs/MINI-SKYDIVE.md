# Mini-Skydive alternative — AX-first browser control (2026-12-23)

James commissioned a mini-Skydive alternative: real-time computer use without
a screenshot-per-step loop. Winkit already had persistent Chromium profiles,
DOM snapshot diffing and batch steps (#920); this lane adds the missing
pieces and wires them into the agent tool path.

## Research (clean-room; patterns only, no code copied)

| Project | License (verified 2026-12-23 via GitHub API) | Pattern adopted | Not adopted |
|---|---|---|---|
| MiniSkydive (MiG-NJU/MiniSkydive, arXiv:2612.35593) | Apache-2.0 | Decouple perception from execution; fast System-1 actions, slow reasoning on demand; compact rolling context | Full-duplex audio/video streaming, voice loop |
| OpenAI Skydive (proprietary) | — behavior only | Watch-it-work surface, virtual cursor | Video-stream-to-model architecture |
| OpenSkydive (caoxing9/openskydive) | MIT | AX names first, pixels second; password fields never read | macOS-native Swift engine |
| Cua (trycua/cua) | MIT (Driver/Lume/SDK); Spaces FSL-1.1-MIT excluded, cua-som AGPL excluded | AX + screenshot driver split, MCP tool surface | Hosted Spaces, AGPL perception |
| Browser Use (browser-use/browser-use) | MIT | CDP `Accessibility.getFullAXTree` merged observation, indexed refs, batch actions | Python agent loop, cloud stealth/CAPTCHA |
| OSWorld (xlang-ai/OSWorld) | Apache-2.0 | Observation-mode evidence: AX ≈ screenshot+AX ≫ screenshot-only in original paper | VM benchmark harness |

Attribution: no third-party code was copied; CDP protocol usage is our own
implementation. If code is ever adopted from the MIT/Apache projects above,
retain their notices per `THIRD_PARTY_NOTICES.md` process.

## What shipped

- **Persistent CDP session** (`vm/browser-mcp.cjs`): one WebSocket reused
  across agent tool calls (was: connect/handshake per call). In-flight
  commands on a dead socket fail as UNCERTAIN and are never auto-retried
  (exactly-once); only pre-send refusals reconnect.
- **AX snapshot** (`browser_ax_snapshot` MCP tool; `formatAxSnapshot` in
  `vm/browser-fast.cjs`): `Accessibility.getFullAXTree` → interactive
  elements with `@eN` refs carrying `backendDOMNodeId`. Click/type actuate
  via `DOM.scrollIntoViewIfNeeded` + box-model center + real `Input` events,
  `DOM.focus` + `Input.insertText`. Masked (password) values redact.
- **AX diff**: same diff contract as DOM snapshots; `batch_browser_steps`
  gains `diff:true` → one trailing AX diff per batch.
- **Screenshot fallback**: JPEG (q55, 900k-char cap) attaches only when AX
  cannot ground the page — empty tree, canvas with <3 controls, or >60%
  unnamed controls (`screenshot:"auto"|"always"|"never"`).
- **Daemon operator** (`daemon/computer/browser-operator.mjs`): additive
  `action:"ax"` with diff + fallback screenshot; legacy `dom` shape unchanged
  (computer-lens contract for CEO2 UI: render `screenshot` when present).
- **Agent prompt**: runner guidance now prefers `browser_ax_snapshot
  diff:true`, DOM snapshot as fallback.

## Measurements (fixture, `tests/mini-skydive.test.mjs` MEASURE line)

150-element page, one value changed (chars/4 token estimate):

- AX full snapshot: 3,967 chars ≈ 992 tok; format CPU 0.26 ms
- AX diff: 120 chars ≈ 30 tok (97% below full)
- Screenshot path: ~120,000 base64 chars for a representative 1280×800
  JPEG q55 payload (≈30,000 tok if inlined as text; vision-model token cost
  is lower, ~1.1k tok on common grids, plus capture+encode+vision latency
  per step — the diff is the decisive win, full AX is comparable to vision)

Reproduce: `cd server/winkit && node --test tests/mini-skydive.test.mjs`.

## Limits (honest)

- No Chromium in CI: AX/CDP paths are fixture/fake-driver tested; live
  proof on James's admin computer session is still owed.
- AX has no geometry: rects are null until actuation resolves a box model;
  canvas/WebGL/custom-drawn UI still needs the screenshot/computer path.
- Cross-origin iframes: `getFullAXTree` covers the main frame; frame trees
  are not merged yet.
- Diff base is per-process in-memory; daemon/MCP restart = full snapshot.
- Screenshot fallback returns a data URL in tool text; vision routing of
  that payload depends on the model harness, not this lane.
- Not full-duplex: no audio, no video stream, no interruption handling —
  that is the MiniSkydive paper's scope, deliberately deferred.
