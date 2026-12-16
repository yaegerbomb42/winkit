# WINKIT — UI/UX Audit & Design Sprint Brief

**Role:** DESIGNER-03 · **Scope:** `apps/winkit` (Next 16.4.6 / React 19.2.6 / Tailwind CSS 4.1.17,
per `package.json`) · **Inputs read:** `AGENTS.md` (Next 16 rules — this brief proposes no
framework code, so no Next.js API is assumed beyond what already ships), `src/app/`,
all of `src/components/`, `src/lib/daemon.ts`, `src/lib/errorInfo.ts`, `src/lib/machines.ts`,
`src/lib/panes.ts`, `README.md`, `WHY.md`, `TODO.md`.
**Deliverables:** this file + `sprint/03-design.css` (token *proposal*, not imported).
**Constraint honoured:** nothing under `src/` was edited; nothing installed.

> One-line verdict: a calm, genuinely good-looking single-screen cockpit whose **status
> story is told three times in three vocabularies**, whose errors are excellent in one
> component and ad-hoc everywhere else, and whose mobile layout is a stacked desktop
> rather than a designed phone flow. Fix the status model first; the polish is already there.

---

## 1. What the product surface actually is

### 1.1 Routes (`src/app/`)

There is **exactly one page**. Everything else is an API route or a drawer.

| Path | What it is |
|---|---|
| `src/app/layout.tsx` | Root shell. Metadata `Agents with their own computer.`, `themeColor #08090b`, `colorScheme: dark`, black-translucent apple web-app. No font loading, no providers. |
| `src/app/page.tsx` (11 lines) | The whole UI: `<Workspace />` + `<GauntletPanel />`. Route `/`. |
| `src/app/globals.css` (536 lines) | The entire design system: Tailwind import, `@theme`, `:root` tokens, and ~15 component classes (see §2). |
| `src/app/api/*` | 20 route groups, none of them pages: `auth`, `campaigns`, `catalog`, `checkpoints`, `compute`, `connectors`, `daemon`, `gauntlet`, `genomes`, `health`, `mcp`, `memory`, `preview`, `providers`, `sessions`, `skill-packs`, `skills`, `swarm`, `timeline`, `tournament`, `vm`. Each drives a panel/drawer below — e.g. `/api/preview/ports` → PreviewPane port chips; `/api/timeline/[sessionId]` → TimeTravelBar; `/api/catalog` → CatalogBrowser. |

Consequence for design: **navigation does not exist**. "Screens" are regions of one
cockpit plus right-side sheets and ⌘K. Any new feature must earn its place inside that
geometry (which is why the hero feature in §6 lives in the centre column, not a new route).

### 1.2 Anatomy of the one screen (`Workspace.tsx`, 678 lines)

```
┌────────────────────────────────────────────────────────────────────────┐
│ TopBar  winkit · [workspace▾]        ●VM running │ Simple|Full │ 👤 ⌘K ⚙ │
│ ErrorBanner ×2 (link errors, then action errors — deduped in Workspace)│
├──────────────┬───────────────────────────────┬─────────────────────────┤
│ ActivityLog  │ Telemetry (full view only)    │ Inspector (full only)   │
│  Agent       │ ┌ PreviewPane tabs ─────────┐ │ [Context|Attributes|    │
│  + starters  │ │ VM Screen │ Live │ Artifact│ │  Memory]                │
│  + diffs     │ │  VmScreen / iframe / HITL │ │  ContextPanel /         │
│ Checkpoint-  │ └─ TimeTravelBar ───────────┘ │  AttributeStudio(local) │
│  Timeline    │ InputBar (composer)           │  MemoryPanel            │
└──────────────┴───────────────────────────────┴─────────────────────────┘
   ↑ SplitHandle (resizable, persisted)          ↑ SplitHandle
Overlays: SettingsDrawer (right sheet / tools full-page) · AuthModal ·
CommandPalette (⌘K) · SessionHistory drawer · FilesDrawer (from log) ·
Context sheets (from ContextPanel) · GauntletPanel (fixed FAB, bottom-right)
Boot: LoadingScreen (ASCII wink canvas, 2.6 s) covers everything first.
```

Desktop ≥1024px (`wide`): three columns — log (default 360px) | VM stage | inspector
(560px) — with draggable `SplitHandle`s, persisted widths (`src/lib/panes.ts`,
clamped so the centre stage keeps ≥340px), and a collapsible log.
Below 1024px: columns stack (filled order: stage → log `h-[420px]` → inspector
`h-[420px]`), body scrolls. Simple view hides Telemetry + Inspector entirely.

### 1.3 Component map (`src/components/`, 37 files)

**Shell & stage (mounted from `page.tsx` → `Workspace`)**

| Component | Lines | Role today |
|---|---:|---|
| `Workspace.tsx` | 678 | Layout, daemon/agent/settings hooks, boot/stop VM, ⌘K/Alt+N/Alt+1-3, banners, inspector tabs, local `AttributeStudio` |
| `TopBar.tsx` | 146 | Brand mark (teal→indigo gradient), workspace pill, **compute status pill**, Simple/Full toggle, account chip, palette + settings buttons |
| `Telemetry.tsx` | 53 | One-line VM strip: status word, persistence chip, CPU/RAM/Net/Disk, latency |
| `PreviewPane.tsx` | 347 | Tabs **VM Screen / Live Preview / Artifact**; port polling (5 s), path, viewport toggle, console-error capture → "Send to agent"; hosts `TimeTravelBar` |
| `VmScreen.tsx` | 488 | The VM itself: noVNC iframe, start/preset cards, hosted-capacity & BYO states, **HITL takeover/approvals/handover ceremony** |
| `InputBar.tsx` | 597 | Composer: attachments, GitHub-repo chip, `/` slash menu, drag/paste, depth select, 24/7 autonomous toggle + safety limits, send/stop |
| `ActivityLog.tsx` | 939 | Conversation stream: step-group collapsing, diff viewer, two-step Restore/Undo, timeline export, time pill, sculpting/gradient strips, **starter empty state** |
| `CheckpointTimeline.tsx` | 298 | Per-turn checkpoint rail under the log, diff + rollback per turn |
| `LoadingScreen.tsx` | 317 | Canvas ASCII wink (the brand moment; amber face on `#0a0a09`) |
| `ErrorBanner.tsx` | 53 | The single error surface (see §3) |
| `SplitHandle.tsx` | 98 | Keyboard-accessible (`role=separator`, arrows, dbl-click reset) pane divider |
| `CommandPalette.tsx` | 202 | ⌘K palette over Workspace commands; grouped, ranked, focus-restoring |

**Inspector & sheets (mounted)**

| Component | Lines | Role today |
|---|---:|---|
| `ContextPanels.tsx` | 1244 | `ContextPanel` (buckets, Agent Store, daemon planes, context state — **mounted**); also exports `McpPanel`, `ToolsPanel`, `ConnectorsPanel`, `AgentAttributesPanel` (no longer imported by Workspace — see orphan note) |
| `MemoryPanel.tsx` | 504 | Cross-session memory: category pills, search, quick-add, row editor, retired trace |
| `ContextBudgetControl.tsx` | 104 | Per-turn context budget slider inside ContextPanel |
| `TopographicField.tsx` (+ `.module.css`, 414) | 387 | 12-attribute 2D plane + presets + sliders. The old creative hero — currently reachable only via the unmounted `AgentAttributesPanel` |
| `SettingsDrawer.tsx` | 419 | Right sheet, 4 tabs (**Providers / VM / Tools & Skills / Account**), Esc-layered close, tools expand to full-page |
| `ProviderProfilesPanel.tsx` | 635 | Paste-to-add providers, saved profiles, router/fallback/circuit-breaker |
| `GenomePanel.tsx` | 328 | MAP-Elites genome archive grid + blend picker (inside Providers tab) |
| `ComputePanel.tsx` | 343 | Live compute: docker runtime row, CPU/RAM sliders, applied telemetry, OOM banner |
| `ComputeModeToggle.tsx` | 467 | Local vs hosted/VPS, machine fleet list, "Connect your machine" wizard |
| `SchedulerPanel.tsx` | 415 | Scheduled/autonomous runs, queue, retry state (inside VM tab) |
| `CatalogBrowser.tsx` | 375 | Live MCP catalog: search, trust badges, install/approve |
| `ConnectorsManager.tsx` | 525 | Service connectors CRUD (Tools tab) |
| `ConnectorsPanel.tsx` | 374 | Ollama / Slack / MCP-bridge integrations (Tools tab) |
| `LibraryPanes.tsx` | 435 | Unified tools/connectors/skills library content used by the drawer |
| `SkillEditorModal.tsx` | 246 | Create/edit/import skills (from LibraryPanes) |
| `FilesDrawer.tsx` | 257 | `/workspace` deliverables with safe markdown preview (from ActivityLog) |
| `SessionHistory.tsx` | 251 | Session drawer: search, pin, rename, archive, fork, delete |
| `TimeTravelBar.tsx` | 292 | Session scrubber under the stage: play/pause, markers, diff drawer, fork, trace export |
| `AuthModal.tsx` | 99 | Sign-in/register + account button (email split `@`, role/tier chip) |
| `GauntletPanel.tsx` | 240 | Fixed scoreboard FAB + bottom-right sheet; mounted at page level, outside Workspace geometry |
| `ui.tsx` | 150 | Primitives: `Panel`, `Chip`, `Group`, `Spark` (sparkline — currently unused), `Skeleton`, `Kbd`, formatters, `TINT` |

**Orphaned — built, styled, not mounted anywhere in `src/`** (verified by import search)

| Component | Lines | Note |
|---|---:|---|
| `CampaignStudio.tsx` | 781 | Full campaign studio (assets, critique, export). Own input styling; unreachable. |
| `SkillPackRunner.tsx` | 544 | Verified Skill Packs runner with invariant badges. Unreachable. |
| `TournamentPanel.tsx` | 22 | Placeholder: inline styles, **light theme** (`#ddd` borders, system-ui) — would break the dark system if mounted as-is. |
| `AgentAttributesPanel` (in `ContextPanels.tsx`) | — | Readouts + `TopographicField`; superseded in Workspace by local `AttributeStudio`. Also `McpPanel`/`ToolsPanel`/ContextPanels' `ConnectorsPanel` exports are unmounted. |

Design debt, plainly: ~1,350 lines of finished UI a user can never reach, and one
22-line light-theme stub. Sprint decision needed (§5, P2-3): resurrect behind the
palette/drawer or delete — but don't leave them as invisible surface area.

---

## 2. Visual system today

### 2.1 Stack

Tailwind **v4, CSS-first**: `@import "tailwindcss"` in `globals.css`, PostCSS plugin
`@tailwindcss/postcss` (`postcss.config.mjs`), **no `tailwind.config.*` file**.
Theme extension is the `@theme` block — currently only two fonts. Everything else is
hand-rolled CSS variables + component classes in `globals.css` + Tailwind utilities
inline. `next.config.ts` enables `cacheComponents` (Next 16) with a static-export
variant for Pages; per `AGENTS.md` that file's generated rules block should stay.

### 2.2 Tokens as shipped (`globals.css` `:root`)

| Family | Tokens | Values |
|---|---|---|
| Surface | `--bg`, `--surface-1/2/3`, `--line`, `--line-strong` | `#08090b`; white 3/5/8 %; hairlines white 8/14 % |
| Text | `--text`, `--text-2`, `--text-3` | `#f1f3f6`; white 62 %; white 38 % |
| Accent | `--accent` (bare RGB triplet), `--accent-fg`, `--mint`, `--sky` | `94 234 212` mint, `#042f2b`, alias, `125 180 255` |
| Shape | `--radius-sm/md/lg` | 8 / 12 / 18px (components also use 22/24/26px + pills ad hoc) |
| Elevation | `--shadow-1/2/3`, `--ring` | layered soft shadows; mint focus ring |
| Motion | `--ease`, `--dur` | `cubic-bezier(.2,.8,.2,1)`, 150ms; keyframes `rise`, `slide-in`, `spin`, `pulse`, `shimmer` |

Primitives already defined as classes: `.glass` (blurred layered card), `.tint`
(`--c`-driven), `.menu`, `.kbd`, `.neo-btn`, `.icon-btn`, `.go-btn` (mint gradient),
`.stop-btn`, `.label` (10px tracked caps), `.chip[data-s=idle|active|off]`,
`.dot[data-tone=on|warn|off]` + `.dot-live`, `.field`, `.seg`, `.bar` (composer),
`.scroll`, `.skeleton`. This is a real, coherent kit — the audit below is about
*coverage*, not absence.

### 2.3 Fonts

System stacks only: `--font-sans` = `-apple-system, "SF Pro Text", Inter, Segoe UI…`;
`--font-mono` = `"SF Mono", ui-monospace, "JetBrains Mono"…`. No webfont is loaded
anywhere (`layout.tsx` has no `next/font`), so Inter/JetBrains Mono named in the
stacks are aspirations on most machines. `LoadingScreen` calls
`document.fonts.load('500 … "JetBrains Mono"')` with a 1200ms race — on a machine
without that font it silently renders in the fallback, which is fine but means the
"brand" canvas face differs per machine. Base size 14px, `-0.006em`; headings
`-0.02em`. In practice the UI runs at **9.5–12.5px**: `text-[11px]` ×151,
`text-[10.5px]` ×119, `text-[10px]` ×83, `text-[9.5px]` ×56 (counted across `src/`).
Numbers are consistently `font-mono tabular-nums` — good.

### 2.4 Colour

Dark-only (`color-scheme: dark`). The intended palette is restrained: near-black
ground, white-alpha surfaces, one mint accent. In the code, however, three systems
coexist:

1. **Tokenised** — `globals.css` classes above.
2. **Tailwind palette inline** — `white` ×1128 mentions, plus `teal-300` ×71,
   `red-300` ×76, `emerald-300` ×52, `amber-300/200` ×82, `black` ×56. These are
   *close* to tokens (teal-300 ≈ mint, emerald-300 = ok, amber = warn, red = danger)
   but not bound to them, so retinting `--accent` would leave most of the UI behind.
3. **Literal hex/rgb scattered** — `#0a0d13` ×6 (drawers), `#101014` ×5 (preview),
   `#99f6e4/#a5b4fc` brand gradient, `#ffc43d` loader amber, per-panel tints in
   `ui.tsx TINT` and `ActivityLog COLOR` (context emerald, mcp cyan, connectors
   violet, tools amber; entry kinds add sky/red).

Brand accents compete: mint UI, amber loader face, indigo end of the TopBar mark.
Each is defensible; together they read as three brands. §6 of the CSS proposal
names them (`--brand-wink` reserved for the loader only).

### 2.5 Motion & accessibility baseline (already good)

- Global `prefers-reduced-motion` kill-switch in `globals.css`; loader also freezes
  its clock under reduced motion.
- `:focus-visible` mint outline on interactive elements; `SplitHandle` is a real
  keyboard separator; `CommandPalette` manages focus capture/restore and
  `aria-activedescendant`; tabs use `role=tablist/tab` with `aria-selected` in
  Workspace/PreviewPane/SettingsDrawer.
- `ErrorBanner` is `role="alert"`.
- Gaps: no focus trap in drawers/modals (Esc layering exists, initial focus is
  inconsistent), several icon-only controls rely on `title` (invisible on touch),
  and `.dot-live` pulses **mint regardless of tone** (`globals.css` keyframes use
  `--accent` even for warn dots).

---

## 3. Strengths — keep these, build on these

1. **The cockpit fits the job.** One screen: log (what the agent did) · stage (what
   it sees) · inspector (what it knows). Resizable panes are clamped so the stage
   can never be squeezed out (`panes.ts`) — a thoughtful, tested constraint.
2. **`ErrorBanner` + `classifyError` is the best pattern in the app.**
   `src/lib/errorInfo.ts` turns raw strings into title / likely cause / original
   detail / one recovery action; Workspace dedupes link vs action banners so they
   never stack. This should become the *only* error grammar (§5 P0-4).
3. **VmScreen's state choreography.** Agent-lock pill, handover banner with before/
   after frame strip, approval cards, hosted-capacity and BYO-compute cards, VM
   size radio presets — the off state is designed, not a blank box.
4. **ActivityLog respects the reader.** Low-level tool calls collapse into
   "Inspected 4 files · Ran tests"; thinking is a quiet disclosure; restores are
   two-step with Undo; the empty state offers four real starter tasks.
5. **Keyboard-first shell.** ⌘K palette with ranking + focus restore, `/` slash
   menu in the composer, Alt+N / Alt+1-3, Esc layering in SettingsDrawer
   (full-page → drawer → closed).
6. **PreviewPane closes the loop.** Detected dev-server ports, sandboxed iframe,
   and one-click "Send N errors to agent" from captured console errors.
7. **Identity.** The ASCII wink loader and the TopBar mark give winkit a face most
   dev-tools lack — the hero feature (§6) extends exactly this, in-product.

---

## 4. Findings by theme

### 4.1 Daemon / VM status visibility — the #1 problem

Status exists in **three places with three vocabularies**:

- `TopBar.status()` → `VM running / VM paused / Building VM / Starting VM / VM off /
  Connect compute / Re-pair / Offline`, dot tones on/warn/off. Label **hidden below
  `sm`** (`hidden sm:inline`) — on phones the pill is a bare dot.
- `Telemetry` → `Running / Starting / Building / Paused / Stopped / No compute /
  Re-pair / Offline`, inline rgb colours, numbers or `—`.
- `VmScreen` off-state → its own cards/buttons (`Start Local VM`, hosted capacity,
  dockerError as the button label).

All are derived from the same `useDaemon()` poll (1.8s, `src/lib/daemon.ts`) but
none shares a mapper, so wording and colour drift (`.dot-live` mint pulse on the
amber warn dot; Telemetry's stopped = white/.3 vs TopBar's tone system).
Worse, the poll **discards last-known state on failure** (`setState(null)`), so a
1.8s network blip flashes every surface to "offline" with no stale indicator and
no "last seen" time. Rich state that *exists* but is buried in Settings →
`ComputePanel` only: docker runtime provider/status (`colima`, `starting` + log
line), disk quota exceeded/paused, `hosted.full`, OOM telemetry. The docked pill
shows a dot; the truth is three clicks away.

### 4.2 Run states

`agent.running` is visible in: InputBar send↔stop swap, ActivityLog footer text
(`running/idle`, below the fold when scrolled up), a pulsing dot in the time pill,
and VmScreen's agent-lock pill (only while the VM iframe is live). There is **no
global run indicator** in TopBar, no "waiting for approval / human has control /
thinking…" summary at a glance, and no current-tool readout outside the log.
Autonomous 24/7 state lives only inside InputBar. A user watching the VM stage
cannot tell whether the agent is thinking, stuck, waiting on them, or done —
except by opening the log. HITL is the exception: approvals and lock state are
surfaced in-stage, excellently.

### 4.3 Errors

Great in the banner path (above), inconsistent elsewhere. Local/inline errors
bypass `ErrorBanner` with one-off styling: PreviewPane port/artifact errors
(amber/red mono rows), `VmScreen`'s boot error rendered as **truncated red text
under the Start button** (`max-w-[70%] truncate` — the cause is literally cut off),
InputBar drop note, GauntletPanel's rose box, SchedulerPanel's red box, AuthModal
plain red text, and many `title={…}`-only mono details (hover-only = invisible on
touch). `classifyError` contexts (`vm-boot`, `viewer`, `run`…) exist but most
surfaces pass none. Dismissed link banners stay dismissed until `link:dockerError`
changes (`dismissedLink` key) — reasonable, but paired with §4.1's state-nulling
poll, a recovered-then-failed daemon can show no banner at all.

### 4.4 Empty states

Uneven, in three tiers. **Designed:** ActivityLog starters; FilesDrawer ("No
deliverables yet. Files the agent creates in /workspace will appear here.");
MemoryPanel; SessionHistory (distinguishes no-match vs none-yet). **Functional
but inert:** ContextPanel buckets show `0 tok` with no explanation or next action;
PreviewPane's stage says "Waiting for a dev server…" while its toolbar already
explains it (duplicated, static, no CTA like "start: npm run dev" — though the
agent does this the user may not know); Artifact stage says "Pick an artifact"
even when the list above it is empty. **Missing:** Inspector tabs before first
run (Attributes shows pools/"Auto" with only a faint link to configure a provider);
`CheckpointTimeline` renders turns only (quietly correct, but a first-run user
gets an empty rail with no label).

### 4.5 Mobile / responsive

The breakpoints disagree: JS `wide` switches at **1024px**, `globals.css` switches
body overflow at **1100px**, TopBar labels at `sm`, drawer nav at `max-sm`,
InputBar depth select at `max-sm`. Below `lg`, Workspace stacks in fixed
420px blocks (log, inspector) and a `60vw min-h-80` stage; the **composer sits
mid-page** (inside the order-1 main column, before the stacked log) instead of
pinned where thumbs expect it. TopBar keeps all five right-side controls at every
width (brand + workspace pill + status + view toggle + account + palette +
settings = overflow risk at 360px; only the status *label* hides). Touch targets
are desktop-dense throughout: 24–28px (`h-6/h-7`) chips, icon buttons, seg
controls — well under 44px. Gauntlet's fixed FAB (`right-5 bottom-5`) floats over
the composer/stage on phones. No `100dvh` bug (used correctly), no safe-area
insets anywhere.

### 4.6 Visual-system drift

§2.4's three colour systems; text sizes with no scale (9.5px essential text is
common); `--text-3` white/.38 at 10px fails contrast for essential copy; radii
8/12/18 defined, 22/24/26 used; `--shadow-*` defined, arbitrary shadows inline
(`shadow-[0_24px_64px…]` × several). The CSS proposal (§6 file) fixes naming
without changing the look.

### 4.7 Boot

`LoadingScreen` blocks interaction for a fixed **2600ms + 500ms fade** regardless
of readiness, with click/Esc skip that is never hinted. Its canvas does per-pixel
work per frame. As a brand moment it works; as a gate on every reload it taxes
exactly the users who reload often (daemon drops, §4.1).

---

## 5. Recommendations, ranked by impact

Effort: S ≤1d · M 2–4d · L ≥1wk (one builder). "Where" names files so the sprint
can be ticketed directly.

| # | Impact · Effort | Change | Where |
|---|---|---|---|
| **P0-1** | ◆◆◆ · M | **One canonical status view-model.** Pure `statusView(link, state, hitl, run)` → `{tone,label,detail,action}` (extend the `errorInfo.ts` pattern — pure + unit-tested). Render the **same pill** in TopBar, Telemetry, VmScreen off-state and Settings→VM. Never hide the label; hide the *detail* on `<sm`. Pulse colour follows tone (CSS proposal `.dot`). | new `src/lib/statusView.ts`; `TopBar.tsx`, `Telemetry.tsx`, `VmScreen.tsx` |
| **P0-2** | ◆◆◆ · S | **Never lose last-known status.** Keep last good `DaemonState`, stamp `updatedAt`, show "stale · 12s" (dim via token `--stale` filter) instead of flashing offline. Poll failure ≠ instant offline: offline only after 2 missed polls (~4s). | `src/lib/daemon.ts` `useDaemon` |
| **P0-3** | ◆◆◆ · M | **Global run-state pill.** Second segment in the TopBar status cluster (or inside P0-1's pill): `● Running · turn 0:42`, `Thinking…`, `Waiting for your approval`, `You have control`, `24/7 · cycle 3`, `Idle`. Driven by `agent.running/stats`, HITL poll, autonomous status — all already polled. Click → focuses log / approvals. | `TopBar.tsx`, `Workspace.tsx` (pass run state down) |
| **P0-4** | ◆◆◆ · M | **All errors via ErrorBanner grammar.** Add `compact` variant; route PreviewPane, VmScreen boot error (kill the truncation), InputBar notes, Gauntlet, Scheduler, Auth through `classifyError(msg, context)` with `copy detail` affordance. Rule: cause wraps, detail expands — never `truncate` + `title`. Persistent slim status row when offline/unpaired/auth (not dismissible; dismissible only for transient action errors). | `ErrorBanner.tsx`, call sites §4.3 |
| **P0-5** | ◆◆◆ · L | **Real mobile layout (<1024px).** Composer pinned to bottom (sticky, `env(safe-area-inset-bottom)`); stage/log/inspector become a segmented tab bar (Stage · Log · More) with full-height panels instead of fixed 420px blocks; stage uses aspect-ratio 16/10; TopBar collapses to brand + status pill + palette (workspace/view/account into the sheet). Targets ≥44px via `(pointer: coarse)` (proposal included). Unify breakpoint at 1024. | `Workspace.tsx`, `TopBar.tsx`, `globals.css`, `sprint/03-design.css` rules |
| **P0-6** | ◆◆ · S | **Empty-state primitive, four tones.** `first-run` (icon+CTA), `filtered-none` (clear search), `offline` (retry), `not-yet` (quiet one-liner). Apply: Context buckets (explain + "add context"), Artifact stage (mirror list state), Preview waiting (instruction + "ask agent to run it" button), Inspector Attributes no-provider (promote faint link to CTA), CheckpointTimeline first-run label. | new `EmptyState` in `ui.tsx`; panels §4.4 |
| **P1-1** | ◆◆ · S | **Adopt `sprint/03-design.css` tokens.** Text-3 → white/.52 for essential small text; `--ok/--warn/--danger/--info` triplets replace inline palette; type scale kills `text-[10px]` essential copy (floor 11px); `--brand-wink` quarantined to loader. Migrate per-surface, no big-bang. | `globals.css`, `ui.tsx TINT`, surfaces §2.4 |
| **P1-2** | ◆◆ · S | **Status popover from the pill.** Click TopBar pill → sheet with the buried truth: host model/cores, docker runtime provider+status+last log line, image present, disk quota bar, hosted slots, OOM/killed flag, last-seen + daemon URL (copy). Reuses `ComputePanel` rows; no new data. | new `StatusPopover` or reuse `ContextSheet` pattern |
| **P1-3** | ◆◆ · S | **Loader gated on readiness.** Dismiss when first daemon poll resolves *or* 1100ms cap (`--loader-max`), hint "click to skip" after 800ms, keep reduced-motion freeze. Brand moment stays; tax goes. | `LoadingScreen.tsx`, `Workspace.tsx` |
| **P1-4** | ◆◆ · S | **Telemetry honesty.** Show ↓rx ↑tx both; latency shows `—` offline (not blank); CPU/RAM get mini-bars from `hist` (the unused `ui.Spark` finally wired); in Simple view keep a one-line run+status strip (don't hide *all* state). | `Telemetry.tsx`, `ui.tsx` |
| **P2-1** | ◆ · S | Simple/Full toggle: icon-only Sparkles/Layers is cryptic — add visible labels on ≥sm, move to Inspector header, keep in palette. | `TopBar.tsx` |
| **P2-2** | ◆ · S | Gauntlet FAB: hide <1024 or move into palette ("Open Gauntlet"); never over the composer. | `GauntletPanel.tsx`, `page.tsx` |
| **P2-3** | ◆ · M | **Orphans decision:** mount CampaignStudio/SkillPackRunner behind Settings→Tools (or delete), restyle-or-delete TournamentPanel, delete-or-mount `AgentAttributesPanel/TopographicField` path (the 2D plane is worth keeping — see §6 adjacency). One decision, one PR. | `SettingsDrawer.tsx`, components §1.3 |
| **P2-4** | ◆ · M | Focus discipline: initial focus + trap-lite (keep-proximate) for SettingsDrawer/AuthModal/ContextSheets at the CommandPalette standard; `aria-modal` already present. | drawers/modals |
| **P2-5** | ◆ · S | Settings density: Providers tab stacks profiles + Genome + legacy `<details>` — collapse Genome behind its section header after first open; Tools tab has 4 tabs × 4 sub-tabs — flatten to one level on `<sm`. | `SettingsDrawer.tsx` |

**Suggested sprint order:** P0-1+P0-2 (one status core) → P0-3 → P0-4 → P0-6 →
P1-1 (tokens land *with* the status work, since the pill needs them) → P0-5 →
P1-2/P1-3/P1-4 → hero feature (§6, builds directly on P0-1's view-model) → P2s.

---

## 6. Hero feature — **Wink Radar** (live VM constellation)

*One* feature, specified for a builder. It extends the wink identity into the
product's most important surface — "is my computer alive, and what is it doing?" —
and it *is* the fix for §4.1/§4.2 made visible: one status model, drawn.

### 6.1 Concept

A radar/constellation centred on **the wink** (one-eye arc, echoing the TopBar mark
and loader). Centre node = the active VM on the active machine. Inner ring =
subsystems; outer ring = other paired machines. A slow conic sweep runs **only
while something is transitioning** (VM building/starting, agent running); nodes
pulse in their tone colour. When the VM is off, the radar **is** the VmScreen
off-state artwork (replacing the dotted background): one dim centre node, dashed
orbits, and the existing Start affordance beneath it. When running, it collapses
to a compact strip (replacing/augmenting `Telemetry`) with the centre node +
status nodes still visible and clickable.

It is deliberately **not** a canvas toy: fixed node slots, CSS/SVG only, every
node a real `<button>` with a text label. The radar is decoration *around* a list,
never instead of one — which is what makes it honest on mobile and for screen
readers.

### 6.2 Data contract (all already polled — no new endpoints)

| Node | Source (existing) | Tone rule |
|---|---|---|
| **Core — VM** | `useDaemon().state.vm`, `link` | on=running · warn=building/starting/paused · off=off/unpaired · bad=dockerError |
| Daemon | `link`, poll `updatedAt` (P0-2) | on=online · warn=stale (2 missed) · bad=offline/auth |
| Docker runtime | `state.docker`, `state.dockerRuntime{provider,status,error}` | on=running · warn=starting · bad=stopped+error · off=unknown |
| Agent run | `useAgent().running/stats`, last entry tag | on=running (label = last tool/thinking) · human=HITL lock · off=idle |
| Approvals | HITL poll (lift from `VmScreen` into `useHitlStatus`) | warn=pending>0 (badge count) · human=locked |
| Preview | `/api/preview/ports` poll (lift port state to Workspace or pass callback) | on=ports found (badge = count) · warn=portsError · off=none |
| Context | `state.context.usedPct` (DaemonState) | on<70% · warn 70–90% · bad>90% |
| Disk / quota | `state.diskQuota{usedPct,exceeded,paused}`, `vmStats` | bad=exceeded/paused · warn>80% · on otherwise |
| Host (outer, per machine) | fleet profiles (`lib/machines.ts`) + `shapeMachineStatus` probe (extract from `ComputeModeToggle.probeDaemon`) | on=online+running · warn=online off · off=offline; max 6 shown + `+n` |
| Scheduler (optional slot) | autonomous/scheduler status already polled in InputBar/SchedulerPanel | on=active queue · off=none |

Core label examples: `VM · running`, `VM · building`, `No VM paired`.
Node click targets (no new routes): Daemon/Docker/Disk/Host → Settings→VM tab;
Preview → switches PreviewPane to Live Preview tab; Approvals/Agent →
scrolls/focuses VmScreen approvals or log; Context → Inspector Context tab.
All via callbacks passed from Workspace (`onOpenSettings(tab)`, `onShowPreview()`,
`onFocusLog()`), following existing `open()` plumbing.

### 6.3 Behaviour spec

- **States:** `unpaired` (centre dim, dashed orbits, CTA "Connect compute" under
  radar; no fake satellite data — subsystems render `off` with `—` detail),
  `offline/stale` (saturate-down filter token, "last seen 12s ago" in core detail),
  `building/starting` (sweep on, core label = `state.build` line truncated once),
  `running` (sweep only while agent runs; at idle VM the rings go still),
  `human-lock` (core ring turns `--human` violet, Agent node = "You have control").
- **Live updates:** re-render from the existing 1.8s daemon poll + HITL poll;
  sweep is CSS-only. Node transitions use `--dur` ease; no layout animation
  (slots are fixed by angle per node id — deterministic, SSR-stable).
- **Accessibility:** radar container `role="group" aria-label="Compute status"`;
  each node is a `<button>` whose label is a full sentence
  (`aria-label="Docker runtime: Colima, running"`); decorative rings/sweep
  `aria-hidden`. A visually-hidden `aria-live="polite"` summary updates at most
  every 5s and only on *changes* ("VM running. Agent running, reading files.
  2 approvals pending."). `prefers-reduced-motion`: sweep static at 50% opacity,
  no pulse (proposal CSS includes this).
- **Mobile (<640px):** radar art/heights collapse; nodes become a wrapping chip
  list (proposal `@media` block) — same buttons, same labels, zero information
  loss. Core node stays first.

### 6.4 Builder plan (files)

1. `src/lib/statusView.ts` — pure mapper (§5 P0-1) incl. radar node list
   `{id,label,detail,tone,action}`; unit tests in its own `tests/*.test.mjs`
   modelled on `tests/ux-polish.test.mjs` (errorInfo/panes pattern already proven).
2. `src/components/StatusRadar.tsx` — props `{nodes, sweep, stale, onNodeAction,
   variant: "stage" | "strip"}`; SVG rings + positioned buttons; consumes
   `sprint/03-design.css` `.wk-radar/.wk-node` classes (migrate tokens first, P1-1).
3. `Workspace.tsx` — feed `useDaemon`/`useAgent` + lifted preview-ports state;
   render `variant="stage"` inside `VmScreen`'s off-state (replace dotted bg,
   keep Start button + preset radios below), `variant="strip"` in place of
   `Telemetry` in Full view. Simple view: strip only.
4. Extract `useHitlStatus` (from `VmScreen`) and fleet probe (from
   `ComputeModeToggle`) as shared hooks — no behaviour change.
5. Tests: mapper state-table coverage (every `link × vm` combo), node-action
   mapping, empty-fleet rendering; existing suites must stay green.

### 6.5 Acceptance criteria

- [ ] With daemon offline, radar shows stale/last-seen and never flashes a wrong
  "running"; with no fleet, no fabricated nodes appear.
- [ ] Approval pending → Approvals node warns with count; clicking it surfaces
  the approval card/result. Human lock → violet core + "Resume" reachable in ≤1 click.
- [ ] Keyboard-only: all nodes reachable, visible focus ring, Esc/⌘K unaffected.
- [ ] 360px viewport: chip-list fallback, no overlap, labels readable.
- [ ] Reduced-motion: no sweep/pulse animation; information identical.
- [ ] No new polling intervals; no tokens/URLs rendered in node labels (daemon
  URL appears only in the P1-2 popover detail, as today in Settings).

**Why this hero and not another:** the app already *has* a creative surface
(TopographicField's attribute plane) — but it's unmounted and it decorates
configuration. Wink Radar decorates *truth*: the daemon/VM/run state the whole
product depends on, in the brand's own wink language, using data that already
flows. It also forces P0-1/P0-2 to exist, so hero and fix are the same sprint.

---

## 7. Appendix — evidence index

- One-page shell: `src/app/page.tsx`; drawer tabs: `SettingsDrawer.tsx` `TABS`.
- Status vocabularies: `TopBar.tsx` `status()`, `Telemetry.tsx` `STATUS`;
  poll + state loss: `src/lib/daemon.ts` `useDaemon` (`setState(null)`, 1800ms).
- Errors: `lib/errorInfo.ts` (`classifyError`, `linkErrorInfo`), `ErrorBanner.tsx`;
  truncation: `VmScreen.tsx` boot-error line; dismiss key: `Workspace.tsx`.
- HITL excellence: `VmScreen.tsx` (lock pill, handover, approvals).
- Empty states: `ActivityLog.tsx` `EmptyState`, `FilesDrawer.tsx`, `MemoryPanel.tsx`.
- Mobile stacking: `Workspace.tsx` `max-lg:*` classes; breakpoint split 1024 (JS)
  vs 1100 (`globals.css`).
- Orphans: import search over `src/` returns no importer for `CampaignStudio`,
  `SkillPackRunner`, `TournamentPanel`, `AgentAttributesPanel`.
- Type/colour counts in §2.3–2.4: counted over `src/**/*.{ts,tsx,css}` at audit time.
