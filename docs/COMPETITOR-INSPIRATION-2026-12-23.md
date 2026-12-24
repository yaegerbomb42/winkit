# Competitor inspiration — 2026-12-23

James direction (19:35 CST): research/clone what other agent sites do for
inspiration; screenshot/replicate patterns. James live-test feedback outranks
this document whenever it arrives.

**Legal boundary:** behavior and interaction patterns only. No copied code,
copy, assets, logos, or trade dress from proprietary products. Open-source
projects may be adopted only under their licenses with attribution (noted
per row). Screenshots: not committed (proprietary UI captures would bloat the
repo and raise trade-dress risk); patterns are described with source links.

Method note: public product/docs pages and reputable write-ups read
2026-12-23; no logged-in competitor accounts were used. Claims below are
pattern observations, not measured benchmarks, unless a source states a
number (attributed).

## The pattern everyone converged on

Every serious agent product is the same skeleton with different emphasis:

1. **Left: work list** (tasks/sessions/projects) with status at a glance.
2. **Center: trajectory** — plan checklist, grouped tool actions, narration,
   approvals inline, composer pinned bottom.
3. **Right: the agent's world** — computer/browser/files/build/preview,
   one lens at a time, live.
4. **Takeover is a first-class verb** — pause, grab the browser/desktop,
   hand back; sensitive input happens under user control, uncaptured.
5. **Evidence over logs** — artifacts, diffs, recordings, receipts; the
   user reviews outcomes, not raw tool spam.
6. **Async by default** — close the tab, get notified, replay later.

Winkit's "one stage, many lenses" (CEO2 S2–S5) is this skeleton. Our
differentiators stay: BYOK/BYOC, many models → one formless agent,
self-managed contexts/tools/MCP/skills (Mind drawer), durable trajectory
with checkpoints/replay, honest UNCERTAIN states.

## Per-site patterns

### Manus
- Two panes: task log left, "Manus's Computer" right; right pane morphs
  browser → editor → document as phase changes, with a status line naming
  the current verb ("Viewing browser", "Validating").
- Editable todo checklist before/during execution; replay with timeline
  scrubber; pause/takeover for login/CAPTCHA; deliverables as file cards.
- Async cloud sandbox; notify on finish; browser-operator mode uses the
  user's own logged-in Chrome.
- **Adopt:** verb status line, morphing right pane, replay scrubber,
  deliverable cards. **Adapt:** checklist = our Plan phase rail.
  **Reject:** credit metering UI, invite scarcity.

### Devin (Cognition)
- Session tools: Progress (unified activity, repeated actions grouped with
  counts), Shell (command history + output preview + time navigation),
  IDE (real VS Code, watch edits live, take over), Browser.
- Workspace tabs share width dynamically; side chats ask questions without
  interrupting the run; plan approval before execution.
- **Adopt:** grouped repeated actions, command history with jump-to-time,
  side chat ("ask without interrupting"), dynamic tab widths.
  **Adapt:** IDE lens = Files lens with live diffs (full VS Code embed is
  heavy; revisit). **Reject:** per-seat enterprise chrome.

### Claude Code (web/desktop)
- Permission modes as a composer-adjacent selector: Ask / Code (auto-accept
  edits) / Plan. Diff view with per-change Accept/Reject; files untouched
  until accepted. Sessions sidebar: rename/resume/archive; parallel
  sessions isolated by context.
- **Adopt:** mode selector next to composer (maps to our approval policy),
  per-file diff accept/reject in Files lens, session archive/resume.
  **Adapt:** Plan mode = checkpointed plan artifact.
  **Reject:** single-vendor model lock-in (we are BYOK).

### Google Antigravity
- Two surfaces: Agent Manager (mission control: inbox of agents across
  workspaces, pending approvals, artifacts) and Editor; Cmd+E toggles.
- Artifacts as the trust unit: implementation plan, task list, walkthrough,
  browser recordings/screenshots, diffs — comment on artifact, agent revises.
- Knowledge base: patterns/decisions remembered across tasks.
- **Adopt:** artifacts-with-comments, inbox/needs-you queue, plan+walkthrough
  pair per run. **Adapt:** Manager = left rail + Mind drawer, not a second
  window. **Reject:** full IDE fork.

### OpenCode (MIT)
- Provider-neutral: /connect adds provider, /models switches mid-session,
  per-agent model choice; Build/Plan agents toggled with Tab; /undo /redo;
  session share links, export with sanitize; same sessions across TUI,
  desktop, web, IDE; AGENTS.md project memory; MCP/skills/plugins.
- **Adopt:** slash-command provider/model UX in composer, undo/redo of
  agent changes, sanitized session export/share, per-role model assignment.
  **License:** MIT — code adoption allowed with attribution; prefer
  behavior parity first. **Reject:** terminal-only density on web.

### Browser Use (MIT core; cloud proprietary)
- Live view embeddable (read-only or interactive), takeover to sign in then
  agent continues in same browser; profiles persist cookies/logins;
  recording MP4 optional; run events ordered for debugging; deterministic
  script steps and AI steps share one browser via CDP; replay successful
  runs without model calls.
- **Adopt:** read-only vs interactive live view modes, profile persistence
  UX, event-ordered debug view, script+AI hybrid steps, model-free replay
  of proven flows. **Reject:** stealth/CAPTCHA-solving positioning (we hand
  to human, honestly).

### ChatGPT agent / Dots / Skydive (OpenAI)
- Agent mode from composer tools menu; on-screen narration; permission
  before consequential actions; takeover browser for login (screenshots
  paused during takeover); cookies persist; watch mode on sensitive sites.
- Dots: persistent agents, own cloud computer/browser, progress updates,
  open-the-computer to inspect/take over. Skydive: live desktop overlay,
  annotations drawn on screen, user mouse always wins, Esc-Esc stop,
  continuous video feed instead of screenshot loop (speed claim: vendor).
- **Adopt:** narration line, takeover-with-capture-paused, watch mode,
  user-input-always-wins, instant stop gesture, overlay annotations on
  computer lens. **Adapt:** continuous-frame grounding for computer loop
  where bandwidth allows; DOM/AX first, vision fallback.
  **Reject:** opaque model choice, subscription metering.

### Grok Bot (xAI)
- Named persistent Bots sharing one user-scoped cloud computer (browser,
  filesystem, terminal; separate screen per Bot); message like a teammate;
  routines (schedule/event), teach-a-task records browser workflow into a
  draft skill; approval cards for irreversible acts (send/post/buy/delete),
  drafts before sending; PR cards in chat; memory: preferences, rules,
  dated work log.
- **Adopt:** teach-a-task → skill, routine cards, draft-before-send cards,
  dated work log in Mind drawer, shared-computer/separate-screen model
  (matches our single persistent computer). **Reject:** multi-bot swarm as
  default (one formless agent is our thesis; roles inside one trajectory).

### Replit Agent
- One tab: chat + editor + preview + database + hosting; Plan vs Build
  modes; checkpoints with rollback dialog showing exactly what restores
  (files, agent memory, tasks, optional DB); app testing drives a real
  browser and self-repairs; publish one click; cost per checkpoint.
- **Adopt:** checkpoint rollback dialog with explicit restore scope,
  preview lens with device widths, self-test loop surfaced as evidence,
  publish/deploy as a trajectory verb. **Reject:** credit burn anxiety UI.

### v0 / Lovable
- Chat left, live preview right, code/diff one toggle away; design mode /
  visual editor for direct manipulation; Git panel: branch per chat, PR to
  publish, preview deployments per branch; ordered message parts (text,
  thinking, reads, edits, commands) stream as structured UI, not prose.
- **Adopt:** structured message parts rendering, preview/code toggle,
  branch-per-run + PR publish flow, visual-edit affordance on preview.
  **Reject:** framework lock-in, generated-app-only scope.

### Dot
- Insufficient public interface detail verified this pass; treat as
  personal-agent/memory inspiration only, no pattern adopted on assumption.
  Revisit with primary sources before building anything Dot-shaped.

## Density, typography, motion (cross-site)

- Dense but calm: 13–14px UI text, hairline borders, one accent, status
  color reserved for state (running/needs-you/failed/done).
- Trajectory rows: icon + verb + target, grouped repeats with counts,
  expand for payload/output; completed turns fold to one-line summaries.
- Motion is functional: pane morphs, cursor + click ripple on computer
  lens, progress shimmer only while truly working; no decorative loops.
- Composer is the control center: mode, model/provider, attachments,
  stop — all within thumb reach; Cmd+K everywhere; Esc stops.
- Empty states teach one action; first paint shows work or one input,
  never a settings wall.

## Prioritized adoption list (feeds CEO2 S2–S5)

P0 — visible difference, small:
1. Verb status line + grouped trajectory rows with counts (Manus/Devin).
2. Mode selector by composer: Ask / Auto-edit / Plan (Claude Code).
3. Needs-you inbox: approvals + questions across runs (Antigravity).
4. Takeover banner + capture-paused honesty on computer/browser lens
   (ChatGPT agent/Browser Use).
5. Checkpoint rollback dialog with restore scope (Replit).

P1 — depth:
6. Artifacts with comments: plan, walkthrough, recordings (Antigravity).
7. Side chat: ask without interrupting (Devin).
8. Structured message parts + preview/code toggle (v0).
9. Teach-a-task → draft skill; routine cards (Grok Bot).
10. Slash /connect /models in composer; per-role models (OpenCode).

P2 — later:
11. Replay scrubber over trajectory + computer recording (Manus).
12. Model-free replay of proven browser flows (Browser Use).
13. Overlay annotations on computer lens; user-input-wins (Skydive).
14. Sanitized session share/export (OpenCode).

Backend contracts implied (CEO1 lanes, additive): grouped-action counts in
replay payload, needs-you aggregation endpoint, artifact comment threads,
side-chat channel per run, teach-a-task recording format. Existing
contracts (docs/workspace-contracts.md, CEO-COMMS) cover approvals,
computer, browser, deliverables, skills, PR loop already.

## Sources

- Manus: https://workos.com/blog/introducing-manus-the-general-ai-agent ,
  https://manus.im/solutions/creators
- Devin: https://docs.devin.ai/work-with-devin/devin-session-tools
- Claude Code: https://github.com/lespaceman/athena-flow-cli/blob/HEAD/docs/claude_code/desktop.md
- Antigravity: https://codelabs.developers.google.com/getting-started-agy-ide ,
  https://codelabs.developers.google.com/next26/kcc-ops-skill-antigravity
- OpenCode: https://opencode.ai/v1/docs/cli/
- Browser Use: https://browser-use.com/features/observability ,
  https://browser-use.com/developers?utm_source=rallyround&utm_medium=referral
- ChatGPT agent: https://openai.com/index/introducing-chatgpt-agent/
- Skydive/Dots: https://openai.com/index/meet-skydive/ ,
  https://www.computeruseagents.ai/blog/openai-skydive-vs-dots-vs-computer-use.html
- Grok Bot: https://agentrace.org/agents/grok-bot/ ,
  https://venturebeat.com/orchestration/spacexais-grok-bot-turns-agents-into-persistent-digital-coworkers-that-can-operate-your-apps-for-120-per-month
- Replit: https://replit.com/build/ai-web-app-builder
- v0/Lovable: https://vercel.com/i/v0-vs-lovable ,
  https://vercel.com/blog/introducing-the-new-v0-api
