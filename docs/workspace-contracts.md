# Workspace backend contracts for CEO2 (S2–S5)

Verified against main `efb70750` (#891 computer + #892 intake +
#890 .env import + #888 all merged; live health `d263d42b` at check
with `computer:{enabled:true,mode:"persistent-admin",adminOnly:true,
persistent:true,isolation:"container"}`, deploy to `efb70750` in
flight) on 2026-12-23 ~19:10 CST. Tags:
**[exists]** = on main today, **[building]** = open PR named,
**[missing]** = no endpoint; proposal only, do not fake in UI.
Paths are daemon-relative; the site prefixes `/winkit` as today
(`api.winkit.live/admin/*` also works for admin). Auth is the existing
daemon session cookie/bearer unless noted. Clean-room behavior only.

## 1. Computer (S3 right pane)

Lane A **#891 merged** (`d263d42b`, persistent-admin computer live in
health). Its CEO-COMMS contract is authoritative; summary for S3:

- `GET /computer/state` **[exists]** → `{ok, enabled:true,
  feasibility:{verdict:"container"|"microvm"|"unavailable", isolation,
  reasons[]}, stats, egress:{policy, allowlist[]}, quota:{limitBytes},
  adapters[], session:Session|null, durable:{phase, journalSeq,
  journalCorruptAt, checkpoint}|null}`. When `WINKIT_COMPUTER` is off
  the routes are unmounted (401 unauthenticated, 404 authenticated) —
  there is no `enabled:false` body yet **[missing, see §6]**.
  Also `mode:"persistent-admin"|"sessions"`, `adminOnly`,
  `persistent`, `label`, `access:"admin"|"user"|"denied"` **[exists
  #891]**; tenant in persistent-admin mode gets state 200
  `access:"denied", session:null` and 403 `computer_admin_only` on
  every other `/computer/*`.
- Session **[exists]**: `{id, userId, tier, state:
  "queued|starting|running|paused|snapshotting|yielded|stopped|failed|
  uncertain", requestedAt, admittedAt, startedAt, lastActivityAt,
  endedAt, endReason, position, snapshots[], history[], screen, quota:
  {bytes, limitBytes, over, complete, reason}, evidence?:
  {claimed, container, verified, degraded, detail}}`. Timestamps are
  epoch ms. Other users' sessions are uniform 404. #891 adds
  `persistent:bool, expiresAt:null` in persistent mode **[building]**;
  on main sessions expire (2h TTL, 20m idle, 5m idle-suspend).
- `POST /computer/ensure {}` **[exists]** idempotent
  start/resume/recreate → 200 `{ok, queued:false, session}`, 202 when
  queued, 409/429/503 `{error, detail, session}`. Safe on pane open.
- `POST /computer/sessions {}` **[exists]** legacy explicit start →
  201/202 `{session}`; prefer ensure.
- `GET /computer/sessions/:id` **[exists]** → `{session, container}`.
- `POST /computer/sessions/:id/pause|resume|suspend|heartbeat|snapshot`
  **[exists]**; heartbeat → `{ok, quota, session}` or 507
  `disk_quota`; snapshot → 201 `{snapshot:{snapshotId, bytes,
  location, createdAt, stateAtSnapshot}}` (metadata only).
- `DELETE /computer/sessions/:id` **[exists]** stop + remove container,
  workspace persists → `{ok, session}`. This is today's kill.
  `POST /computer/kill {}` → `{ok, killed:bool, session}` idempotent
  **[exists #891]**.
- noVNC viewport **[exists]**: `session.screen` is
  `{novncPath:"/computer/sessions/:id/screen/view?ticket=…"}` only
  while `running` with a published loopback port and non-degraded
  evidence; otherwise `{error:"screen_unavailable", detail}` or `null`
  (paused/queued/etc — render "resume to view", never a dead iframe).
  Ticket is bound to session+user, 5-min TTL, stable across state
  polls (reused until <60s left) so polling does not tear down the
  stream. VNC password is injected server-side into the viewer page
  only; it and the loopback hostPort never appear in API JSON.
  Reconnect: `POST /computer/sessions/:id/screen/ticket` (auth,
  owner) → `{ticket, novncPath}`, 404 if not owner/not running.
  noVNC assets proxy from the session websockify; display rides the
  ticket-gated WebSocket upgrade. Never label it VM/microVM unless
  `feasibility.verdict==="microvm"` (Oracle Ampere has no nested KVM;
  honest label is hardened GUI container).
- Takeover / hand-back: two distinct mechanisms, do not conflate.
  (a) Computer pane: opening the noVNC screen is shared-desktop
  control; the agent loop pauses on `HUMAN_CONTROL` with effect
  UNCERTAIN and never re-acts the gated action; hand-back requires
  re-observe (screenshot + AX/DOM grounding) before the next act
  **[exists in broker/loop; no dedicated computer takeover endpoint —
  missing as an explicit API, see §6]**.
  (b) Workspace VM HITL **[exists]**: `GET /hitl` →
  `{locked, lock:{since, ts, by, runId, activeRunIds}|null, mode:
  "never"|"high_stakes"|"all_writes", approvals[], delta, loopGuard:
  {strikes}, activeRunIds[]}`; `POST /hitl/takeover {}` idempotent
  (lock file is source of truth, broker scene refs invalidated only on
  the transition, approval state untouched); `POST /hitl/resume
  {note}` → hitl status + `delta:{type:"human_takeover_completed",
  startedAt, endedAt, durationMs, note}`; `POST /hitl/mode {mode}`.
  Workspace-scoped alias `/workspaces/:id/hitl*` also works.
- Screenshot / AX / DOM control **[exists, VM-gated]**:
  `GET /desktop/status` → `{vmAttached, vmAttachEnabled, computerUse,
  liveView, hitl, ...capabilities}`; `POST /desktop/observe
  {include_image?, ocr?}` → scene + optional image, 409
  `TRANSPORT_LOST` when VM not running, 503 when transport unhealthy;
  `POST /desktop/act` accepts a VerifiedStep `{version:1, …}` or
  legacy `{actions:[…≤8]}` → `{status, code?, actionId, executed,
  beforeSceneId, afterSceneId, evidence, recovery}`; takeover during
  act → `HUMAN_CONTROL`, effect UNCERTAIN. Grounding order AX > DOM >
  CDP > screenshot-vision; sensitive-field typing is refused (human
  takeover is the path). There is no HTTP screenshot/AX endpoint for
  the container computer session itself **[missing]** — S3 gets the
  noVNC stream there, not observe/act.
- Poll guidance: state on open + every 5–10s while pane visible;
  heartbeat while interacting (quota check). Render
  `uncertain`/`evidence.degraded` honestly with `detail`.

## 2. Provider import (S4 left rail) — #890 merged

**[exists]** #890 merged `1fabd694`, live. S4 builds against this
shape directly.

- `GET /admin/providers` **[exists]** → `{providers:[{id, label,
  baseUrl, model, …, profileId:"admin-<id>", configured:bool,
  fingerprint|null, configuredModel|null, configuredBaseUrl|null}]}`.
  Plus `connectors:[{id:"newsapi", label, kind:"connector",
  chat:false, baseUrl, note}]` **[exists #890]**. Left-rail connected
  state = `configured` + `configuredModel`; fingerprint is the only
  key-derived value ever shown.
- `POST /admin/providers/configure {providerId, apiKey, model?,
  baseUrl?, accountId?, validate?}` **[exists]** single-key path.
- `POST /admin/providers/import {envText, validate?}` **[exists
  #890]** admin session required. One paste, all 13 (12 chat +
  NewsAPI connector). Recognized names include `LITELLM_API_KEY`,
  `GROQ_API_KEY`, `MISTRAL_API_KEY`, `NVIDIA_API_KEY`,
  `OPENROUTER_API_KEY`, `GEMINI_API_KEY`/`GOOGLE_API_KEY`,
  `ZAI_API_KEY`, `SILICONFLOW_API_KEY`, `CLOUDFLARE_API_TOKEN` +
  `CLOUDFLARE_ACCOUNT_ID`, `BEDROCK_API_KEY`, `CRUSOE_API_KEY`,
  `RADIUM_API_KEY`, `NEWSAPI_API_KEY` (aliases/`export`/quotes
  tolerated, last duplicate wins, pool processed first and stays the
  active route). Response 200 `{ok:true, results:[{providerId, label,
  kind:"chat"|"connector", ok:bool, note?|error?}], unknown:[envName…]}`.
  Per-row honesty: a rejected key saves nothing for that provider;
  unknown names are reported, never stored; secrets are never echoed
  in results. Masked-preview contract: preview is client-side
  detection of env *names* only (e.g. "Detected: Groq · LiteLLM
  Pool"); the parser's only preview-safe field is a fixed bullet mask
  — never render any substring, length, or fingerprint of a pasted
  value before save. Clear the textarea on submit. NewsAPI is a
  headlines connector, not a chat model — do not list it in the model
  picker.

## 3. Trajectory (S2 center)

- Start: `POST /admin/runs {prompt|task, providerId?, profileId?,
  model?, workspaceId?, runtimePlan?, maxBudgetUsd?}` **[exists]**
  admin → 202 `{runId, turnId, stream:"/runs/:id/stream"}` detached
  (tab close changes nothing). Generic `POST /runs` (detached) and
  `POST /run` (attached) **[exists]** for paired-daemon workspaces.
- Stream: `GET /runs/:id/stream?after=<seq>` **[exists]** SSE
  (`text/event-stream`, `Last-Event-ID` honored, 15s keepalive,
  terminal `event: end` with `{status, lastSeq}`). Subscribe-before-
  replay ordering is invariant: replay frames then live frames,
  deduped by `seq`; never reorder client-side.
- Frame shape **[exists]**: journal frames are
  `{type:"winkit", event, runId, seq, t, journalPrev, journalHash?,
  …event fields}`; model/tool frames keep their native `type`
  (e.g. `system`/`assistant`/`result` with `usage`,
  `total_cost_usd`) plus assigned `seq`/`t`. `seq` is monotonic per
  run; `t` epoch ms. Key events for Plan/Work/Checkpoint/Proof:
  `run:contract`, `contract:amended`, `run:started`, `model:attempt`,
  `run:context_receipt`, `checkpoint` / `checkpoint-error`,
  `approval:pending`, `approval:resolved`, `approval:flagged`,
  `hitl:human_control`, `run:paused`, `run:resumed`, `run:finished`
  `{status}`, `journal-gap` `{gaps:[{from,to}], corrupt,
  truncatedTail, invalidAt, recordingDegraded}` — a gap means Proof
  is UNCERTAIN for that range, render it, never smooth over it.
  There is no explicit `phase`/`role` field on frames **[missing,
  see §6]** — S2 must derive Plan/Work/Checkpoint/Proof from event
  kinds client-side until role-lane events land (parity item 6).
- Status/list: `GET /runs/:id/status`, `GET /runs` (latest 50),
  `GET /runs/library?limit=` (saved-work rows), `GET
  /runs/:id/replay` → replay payload + `integrity:{ok, gaps, corrupt,
  truncatedTail, invalidAt, lastSeq}` **[all exists]**. Left rail
  history = `/runs/library`; live badge = `/runs/:id/status`.
- Stop/resume: `POST /runs/:id/stop` → `{ok, stopped:[runId]}` or 404
  "run is not active"; `POST /runs/:id/resume` → `{ok, action:
  "resume-live"|"redispatch-continuation", runId, stream, …}`
  **[exists]**. Persistent: `GET /admin/persistent`,
  `POST /admin/persistent/start|stop|pause|resume` with
  `{objective, budget:{durationMs≤24h|untilDone…}, alwaysOn?}`
  **[exists]**.
- Approvals inline **[exists]**: `GET /approvals` →
  `{approvals:[{id (16 hex), tool, status:"pending"|"approved"|
  "denied", createdAt, resolvedAt, note, runId?, truncated?,
  inputBytes?, inputSha256?, …capped input summary}]}` — full payload
  (`inputFull`) is daemon-only and never sent to UI.
  `POST /approvals/resolve {id, decision:"approve"|"deny", note?}` →
  updated record; 409 if already resolved. Approval mints a
  payload-bound one-time grant (15-min TTL) consumed by the secret
  proxy; a substituted payload is denied at dispatch. Journal gets
  `approval:pending`/`approval:resolved` so S2 can anchor the card in
  the trajectory by `approvalId`. Platform approval queue
  (`daemon/platform/approvals.mjs`, exactly-once dispatch,
  `pending→approved|denied→succeeded|failed|uncertain`,
  `payloadFingerprint`) is a separate surface for connector actions;
  do not merge the two lists in UI without labeling.
- Receipt **[exists, client-built]**: `assets/delivery-receipt.js`
  `buildReceipt(run)` → `{kind:"delivery-receipt", version:1, runId,
  task, finalState:"Verified"|"Unverified"|"UNCERTAIN", status,
  executionMode, providerId, model, durationMs, duration, tokens:
  {prompt, completion, total, calls}, costUsd|null, deliverables[],
  checks:[{name, ok, evidence}], sources[], checkpoints:{count, step,
  notes}, uncertainItems[], nextAction, replayUrl}`. Honesty rules:
  UNCERTAIN beats Verified; unknown cost is `null`, never $0; no
  checks = Unverified. There is no server `GET /runs/:id/receipt`
  **[missing, see §6]** — S2 builds it from status+replay today.
  Cost/model-mix receipt: `src/lib/runReceipt.ts` `buildRunReceipt`
  (turns, token split, per-model rows, unknown-cost turns counted).

## 4. Admin seed status (S4/S5 states)

Live 2026-12-23 ~19:10 CST: `GET api.winkit.live/admin/status` →
`{configured:false, setupRequired:true, setupAvailable:true,
seedConfigured:true, authenticated:false}`. Deploy pinned the admin
seed: **first-run setup is now available at `/admin/`** — James sets
his password with the setup token once (`POST /admin/setup {email,
password, setupToken}`), then pastes the 13 provider keys once via
§2 import. Until he does, `configured:false` and no live admin proof
exists; S5 renders setup-available state today, login state after.
Exact James step: open `https://winkit.live/admin/`, complete setup
with email + chosen password + setup token, paste one `.env` block
with the 13 keys, confirm per-row results. Values never
committed/printed. Seed env behind it: `WINKIT_ADMIN_EMAIL` +
`WINKIT_ADMIN_SETUP_TOKEN` (≥16 chars) pinned from production
secrets; `WINKIT_ADMIN_PASSWORD_HASH` remains the preferred
seed-on-boot alternative for rotation. `POST /admin/login {email,
password}` → `{user, expiresAt}` + HttpOnly session cookie
**[exists]**. Dashboard admin screenshots are fixture-labeled until
James completes setup, never live proof.

## 5. Parity gap order for S2–S5 (lane C input)

From `docs/COMPETITOR-PARITY.md` (personal-admin value order),
ranked by UI dependency — what unblocks which slice:

1. **Browser operator** (signed-in, watch/takeover, approval before
   consequential clicks) — blocks S3 "browser" tab being real;
   today S3 has computer screen + VM desktop observe/act only, no
   signed-in browser operator. Highest parity value.
2. **Role-lane journal events** (formless roles as journaled phases
   with separate contexts) — blocks S2 role lanes being data instead
   of client-derived decoration; needs `phase`/`role` on frames (§6).
3. **Routines + intake** (schedule UI over existing recurring core:
   `GET/POST /recurring`, `/schedules`, `/scheduler` **[exists
   backend]**; event intake **[exists #892 slice 1: signed webhook/email intake
   endpoints → queued run, dedupe/idempotency, UNCERTAIN on ambiguous
   enqueue; admin routines UI still missing]**) — S4 rail
   section + S5 empty states; scheduler core exists, admin surface
   and triggers do not.
4. **Deliverables** (doc/deck/sheet/site generators as files +
   receipt) — S3 output/files tabs; today output view only,
   `/workspace/files` + download **[exists]**, generators **[missing]**.
5. **Skill save/rerun** (save finished trajectory as named procedure,
   typed inputs, scrubbed, versioned) — S2 receipt action + S4 list;
   skills/MCP partial **[exists]**, save-from-run **[missing]**.
6. **PR-native loop** (issue in → branch → tests → PR out → receipt
   with exact commit/PR) — S2 proof links; famous-job path exists,
   end-to-end PR-native **[missing]**; approval gate already covers
   `pr.create`/`pr.merge`.

Explicitly not building (parity doc): visual block canvas, phone
calls/wallet, marketplace, multi-tenant team features, VM-first
surfaces. Legal: clean-room behavior/layout inspiration only; no
proprietary assets, text, or trade dress; permissive OSS with
attribution (Browser Use/OpenHands/OpenManus MIT class).

## 6. Missing endpoints — contract proposals (not built)

Proposals for lane A/C to implement; CEO2 should render honest
unavailable states wired to these shapes, not invent data:

- `GET /computer/state` when service off → 200 `{ok:true,
  enabled:false, mode:null, session:null, detail:"computer service
  is off on this host"}` instead of unmounted 404, so S3 can
  distinguish off / denied / unavailable. (Small, safe; owner: lane A
  with #891 to avoid router conflicts.)
- `POST /computer/sessions/:id/takeover|handback` explicit human-
  control flag for the container computer (today: implicit via
  noVNC + loop `HUMAN_CONTROL`), returning session + `control:
  "agent"|"human"`, journaled as `computer:takeover`/`computer:
  handback`. Invariant: takeover idempotent, hand-back forces
  re-observe, gated action never re-acts.
- `GET /computer/sessions/:id/observe` screenshot+AX/DOM for the
  container session (today VM-only `/desktop/observe`), same
  VerifiedStep evidence shape as broker act.
- Journal frame `phase:"plan"|"work"|"checkpoint"|"proof"` +
  `role` (formless lane id) stamped at append time, backfilled as
  absent (never guessed) on old journals; S2 falls back to
  event-kind derivation when absent.
- `GET /runs/:id/receipt` server-built delivery receipt (same shape
  as §3 client receipt) so S2/S5 and share links agree; UNCERTAIN
  rules unchanged.
- Routines admin surface: `GET/POST /admin/routines`,
  `POST /admin/routines/:id/pause|resume|run` over recurring core
  with per-routine budget/deadline + last receipt; intake webhooks
  authenticated + replay-protected, idempotent retry.

## 7. What CEO2 can build against now vs blocked

- **Now (main)**: S2 trajectory stream/status/library/replay/stop/
  resume, approvals inline, client receipt, HITL takeover/resume,
  computer state/ensure/pause/resume/suspend/heartbeat/snapshot/
  delete + ticketed noVNC (when service enabled), provider catalog
  connected state, single-key configure, admin status states.
- **Landed**: #891 persistent-admin computer (mode fields, kill,
  denied state, no-expiry, durable profile) and #890 one-paste
  `.env` import + connectors — S3/S4 build against them now.
  #892 signed webhook/email intake → queued run landed (lane C
  slice 1); routines admin UI still missing.
- **Blocked on lane C / missing**: signed-in browser operator tab,
  role-lane journal data, routines UI + intake, deliverable
  generators, skill save/rerun, PR-native proof links, server
  receipt, computer observe/takeover endpoints.
- **Blocked on James**: completing first-run setup at `/admin/`
  (setupAvailable:true now, §4) + one-time 13-key paste — until
  then admin/workspace screenshots are fixture-labeled.

## 8. Dashboard promotion: apps/winkit is the main dashboard

James 2026-12-23 18:51 CST: `https://winkit.live/apps/winkit/`
"looks awesome that should be the main dashboard" (verified 200,
Next app, theme `#08090b`). New UI base = the existing
`apps/winkit` dashboard, not a from-scratch shell. CEO2 owns UI
S1–S5 into that dashboard and is paused until James lifts directly;
lane D owns routing/deploy/backend wiring. This section is decision
inputs + data contracts only — no UI duplication here.

### Root serve / route decision inputs (lane D decides, CEO2 consumes)

- Today root `/` is the static single-bar landing (`index.html`,
  SEO/JSON-LD/FAQ, provider picker, trajectory, receipt) and the
  dashboard is a static-exported Next app under `/apps/winkit/`
  (mirrored in `server/winkit/`). Promotion options: (a) serve the
  dashboard export at `/` and move landing copy/SEO into it or to a
  `/welcome`-style route; (b) root redirects/rewrites signed-in or
  paired visitors to the dashboard while anonymous root keeps the
  landing; (c) dashboard at `/app` with `/apps/winkit/` kept as a
  permanent alias/redirect so existing links, PWA installs, and
  paired-daemon bookmarks never break. Whichever lane D picks:
  `/apps/winkit/` must keep resolving (200 or permanent redirect),
  asset paths (`_next/static/*`) must be in deploy `SITE_PATHS` +
  doctor probes at the new root (repeated trap), and the service
  worker scope/cache version must be bumped so installed PWAs do not
  serve a stale shell against new APIs.
- Auth boundary: dashboard must work in three honest states —
  anonymous (landing/connect, no fake workspace), paired daemon
  (workspace-scoped session), admin (seeded, §4). Root promotion
  must not make anonymous first paint depend on daemon/admin
  availability; degraded state renders the connect path, not a
  broken dashboard.
- `#pair=` invariant: `validateRequest` top-level-navigation
  exception for `#pair=` pairing links must survive any root/routing
  change; pairing fragment handling moves with the dashboard entry,
  never dropped. Same for `resolveWorkspace` legacy default
  fallback and secret-proxy fixed origins — routing changes do not
  touch load-bearing invariants.

### Preserved surfaces (must not regress in promotion)

- SEO/legal: title/meta/OG/JSON-LD/FAQ, `sitemap.xml`, `robots.txt`,
  `llms.txt`, privacy/terms/security pages, waitlist capture.
  If root becomes the dashboard, landing SEO either moves into the
  dashboard head/static export or stays on an indexed landing route;
  do not silently de-index the root.
- Admin: `/admin/` login + provider entry + persistent runs (§2, §4)
  stays reachable until CEO2 folds it into the dashboard with the
  same contracts; admin seed states (§4, setupAvailable:true now)
  render identically.
- Provider picker: 330-provider catalog + BYO-key connect flow
  (single-bar simplicity, click-count stranger→connected→first task
  must not increase) and the 13 admin providers (§2) — dashboard
  `ProviderProfilesPanel`/`CatalogBrowser` consume
  `GET /admin/providers` (+ #890 connectors/import) and daemon
  `/providers` profiles; connected state is `configured` +
  `configuredModel`, fingerprint only, never key material.
- Trajectory/receipt: `RunsLibrary`, `CheckpointTimeline`,
  `ActivityLog`, `PersistentModePanel` consume §3 contracts
  (`/runs/library`, `/runs/:id/stream?after=`, `/runs/:id/replay`
  integrity, approvals inline, client delivery receipt) — promotion
  does not fork a second trajectory implementation.
- PWA: `manifest.webmanifest` (name/icons/theme `#08090b` class),
  `sw.js`, apple-touch icons, mobile install banner; start_url/scope
  updated atomically with the root decision, old installs migrated
  or honestly prompted to reinstall.
- Existing dashboard panels are the S1–S5 substrate, not throwaway:
  `InputBar` (composer), `ComputePanel`/`ComputeModeToggle`/
  `RunnerPanel` (execution-mode honesty), `FilesDrawer`/
  `PreviewPane` (right pane), `SessionHistory` (left rail),
  `SchedulerPanel` (routines §5.3), `SkillEditorModal`/
  `PlaybookLauncher` (skills §5.5), `Onboarding`/
  `OnboardingChecklist` (connect flow). CEO2 reworks these in place;
  backend lanes wire contracts into them, never parallel panels.

### Data contracts INTO the dashboard

- Computer pane: `ComputePanel` consumes §1 exactly —
  `GET /computer/state` poll (5–10s visible), `POST
  /computer/ensure` on pane open, `session.screen.novncPath` iframe
  (ticket refresh on reconnect), pause/resume/suspend/heartbeat/
  snapshot/delete, #891 persistent-admin fields + `POST
  /computer/kill`, HITL `/hitl*` for workspace VM
  takeover, `/desktop/status|observe|act` only when VM attached.
  Honest unavailable/degraded/uncertain states; never "VM" unless
  `feasibility.verdict==="microvm"`.
- 13 providers: left rail + picker consume §2 — catalog
  `configured/configuredModel/fingerprint`, single-key
  `/admin/providers/configure` today, `/admin/providers/import`
  one-paste with name-only masked preview and per-row results; NewsAPI connector excluded from model picker; LiteLLM
  Pool stays default route.
- Admin data: §4 status states gate the whole dashboard admin mode;
  `POST /admin/runs` + `/admin/persistent/*` are the dashboard's
  detached/24-7 run entry; until James seeds admin, dashboard admin
  screenshots/proofs are fixture-labeled, never live.
- Coordination: lane D (routing/deploy/backend wiring) and CEO2
  (UI S1–S5, paused) coordinate via `docs/CEO-COMMS.md`; contracts
  changes land here first, then wiring, then UI consumption.
  Shared-file merges sequential with #891/#890/#888.

## BYOC local computer setup (2026-12-23 19:40 CST)

Model: VPS persistent computer = admin/James only. Other users run
their agent's computer locally (BYOC), one command.

- `GET /computer/setup` **[exists, lane/byoc-setup-1940]** (auth) →
  `{ok, setup}`. Admin in persistent-admin mode:
  `setup.kind:"vps-persistent"`, `state:"ready"`, `install:null`,
  honest container-not-VM label. Everyone else:
  `setup.kind:"local-byoc"`, headline "Your agent's computer runs on
  your machine. One click.", `state` one of
  `not-installed|installing|offline|online` (client-reported via
  dashboard loopback probe; server cannot see the machine),
  `install:{os,label,command,shell,steps,permissions,limits}` —
  macOS/Linux one `curl …/winkit-source/scripts/install.sh | bash -s -- --helper`,
  Windows PowerShell `install.ps1 -Helper` then WSL2 (two pastes,
  disclosed), unknown OS returns 3 `choices`. Pairing via installer
  opening `https://winkit.live/#pair=<code>`, manual fallback.
  OS permission prompts (macOS TCC, WSL2 admin) disclosed in
  `install.permissions`; unsigned-installer limit in `install.limits`.
- Tenant `GET /computer/state` denied body now also carries
  `setup` (local-byoc card); computer actions stay 403
  `computer_admin_only` for non-admins.
- CEO2 UI: render "Your computer" card from `setup` exactly; copy
  button for `install.command`; poll local daemon for state; never
  claim VM for the VPS container or local daemon.

### Two computers for admin (2026-12-23 21:37 CST, lane/two-computers-admin-2137)

James: admin may choose the VPS persistent computer **or** local BYOC
like other users — ideally both, selectable. `GET /computer/setup`
now carries that choice on the same card; the selector UI is CEO2's
(`ceo2/byoc-formless-2138`), this is the backend contract it renders.

- **Admin** (`isAdmin && adminOnly`): top level stays backward
  compatible (`kind:"vps-persistent"`, `state:"ready"`,
  `install:null`, honest container-not-VM label) and gains:
  - `bothAvailable:true` — both computers exist and stay available;
    selecting one never disables, stops, or hides the other.
  - `selected:"vps-persistent"|"local-byoc"` — the admin's
    preference. Pass it back as `selected` on the next
    `GET /computer/setup` (dashboard persists the preference;
    server validates — an invalid value falls back to
    `"vps-persistent"`, never an error or empty card).
  - `active:"vps-persistent"|"local-byoc"` — where work can run
    **right now**. `selected` is preference, `active` is reality:
    if local is picked but not yet `online`, `active` stays
    `"vps-persistent"` (the ready fallback) until the local
    computer pairs and comes online. UI must show both honestly
    (e.g. "On this computer — finish the one command; running on
    your VPS until then"), never claim local is active pre-pairing.
  - `choiceNote` — one friendly sentence explaining the above for
    the current selection; render as-is.
  - `choices[2]`, in order:
    1. `{id/kind:"vps-persistent", title:"On your VPS",
       headline:"Always on, even when this computer is off.",
       state:"ready", available:true, selected, active,
       isolation:"container", honestLabel (not a VM),
       recommendedFor, steps[3] (nothing to install → pick it →
       watch/take over/walk away), permissions[] (admin-only,
       takeover/kill/approvals/egress), limits[] (VPS files only,
       one persistent computer), install:null, pairing:null,
       controls[]}`
    2. `{id/kind:"local-byoc", title:"On this computer",
       headline:"Use this computer. Paste one command, done.",
       state:"not-installed"|"installing"|"offline"|"online"
       (client-reported, `stateSource:"client-reported"`,
       `stateDetail`), available:true, selected, active,
       isolation:"local", honestLabel, recommendedFor,
       steps/permissions/limits = the per-OS install plan's,
       install:{os,label,command,shell,steps,permissions,limits}
       (macOS/Linux one `curl …/winkit-source/scripts/install.sh |
       bash -s -- --helper`; Windows PowerShell `install.ps1
       -Helper` then WSL2 — two pastes, disclosed; unknown OS →
       `command:null` + 3 `install.choices`), pairing:{url
       "https://winkit.live/#pair=", detail}, controls[]}`
- **Non-admin**: unchanged local-only semantics, additive fields
  only — `kind:"local-byoc"`, `bothAvailable:false`,
  `selected:"local-byoc"`, `active:"local-byoc"|null` (online or
  not), `choices` has exactly the one local choice. A tenant
  passing `selected:"vps-persistent"` is forced to local; the VPS
  choice is never present in a tenant card. Tenant computer
  actions (`ensure`/`kill`/`pause`/…) stay `403
  computer_admin_only`; tenant `GET /computer/state` denied body
  still carries the local setup card.
- **CEO2 selector UI**: render two selectable cards/segmented
  control from `choices` when `bothAvailable` (hide the selector
  when `choices.length===1`); copy button for the local
  `install.command`; show `steps` numbered, `permissions` and
  `limits` plainly (macOS TCC, WSL2 admin/restart, unsigned
  installer — never hidden); badge `selected` vs `active`
  distinctly; persist `selected` and pass it on setup polls along
  with the loopback-probe `installing/paired/online` report.
  Never label the VPS container or the local daemon a VM.

## Dashboard state one-call contract (2026-12-23 23:55 CST, lane G)

`GET /dashboard/state?runId=` (also `/workspaces/:id/dashboard/state`;
hosted: `/winkit/dashboard/state`) — auth required, owner-scoped via
`effectiveNamespace` (proxied tenants included); a foreign `runId` is a
uniform 404 `run not found`, another workspace is 403. No `runId` picks
the caller's running/paused run, else their latest. `cache-control:
no-store`. One payload replaces the dashboard's status+replay+approvals+
contexts fan-out for the center/rail:

```jsonc
{
  "ok": true, "version": 1, "generatedAt": "…", "workspaceId": "default",
  "run": { /* summarizeRunMeta shape (§3 library row) or null */ },
  "trajectory": {
    "groups": [{ "phase": "Plan|Work|Checkpoint|Proof", "fromSeq": 1,
      "toSeq": 4, "count": 4,
      "steps": [{ "seq": 1, "t": 0, "offsetMs": 0, "kind": "event",
        "title": "run:started", "detail": "", "role": "architect",
        "laneId": "architect", "phase": "Plan" }] }],
    "totalSteps": 10, "omittedSteps": 0, "truncated": false,
    "phase": "Proof", "lanes": [/* summarizeRoleLanes rollup */]
  },
  "needsYou": [
    { "kind": "approval", "id": "…", "runId": "…", "tool": "pr.merge",
      "reason": "…", "createdAt": "…",
      "action": { "method": "POST", "path": "/approvals/resolve",
        "body": { "id": "…" }, "decisions": ["approve", "deny"] } },
    { "kind": "paused-run", "id": "…", "runId": "…", "title": "…",
      "action": { "method": "POST", "path": "/runs/:id/resume", "body": {} } },
    { "kind": "human-control", "id": "hitl", "since": "…", "by": "user",
      "action": { "method": "POST", "path": "/hitl/resume", "body": {} } }
  ],
  "routing": { "model": "…", "providerKind": "…", "mode": "legacy|brain|null",
    "reason": "brain-fallback|null", "source": "brain:fallback|model:attempt|route:outcome|run-meta|null",
    "note": "no routing reason recorded in journal|null",
    "attempts": [{ "seq": 4, "attemptId": "…", "model": "…",
      "protocol": "openai", "unverified": null }],
    "outcome": { "seq": 9, "model": "…", "outcome": "verified-success",
      "attribution": "known" } },
  "receipt": { "verdict": "Verified|UNCERTAIN|Failed|Unverified",
    "marks": [{ "id": "journal-integrity|contract-N|verification|artifacts|context-receipt|cost",
      "label": "…", "state": "pass|fail|uncertain|unknown", "note": "…|null" }],
    "artifacts": [{ "kind": "file", "path": "…", "tool": "Write",
      "firstSeq": 5, "lastSeq": 5, "edits": 1 }],
    "replayPath": "/runs/:id/replay", "streamPath": "/runs/:id/stream" },
  "contextPlugs": { "available": true, "source": "manager|journal|none",
    "plugs": [{ "id": "task|repo|docs|chat|tools|memory", "kind": "…",
      "priority": 10, "enabled": true, "pages": 3,
      "residentTokens": 0, "budgetTokens": 8000, "ingestedTokens": 0,
      "dedupedTokens": 0, "lastRefreshAt": 0 }],
    "turn": 1, "turnCap": 32000, "capUsedPct": 2.8,
    "turnTokens": { "last": 900, "max": 900, "avg": 900 },
    "savedVsNaivePct": null }
}
```

Honesty rules CEO2 renders verbatim: grouped steps are capped at the last
300 (`truncated`/`omittedSteps` say so, never render as the whole run);
`routing.reason: null` + note means no why was recorded — do not invent
one; receipt `UNCERTAIN` beats `Verified` on any journal gap, unknown
cost is `state:"unknown"`/`costUsd:null` never $0; approval payloads are
never in `needsYou`; `contextPlugs.source:"journal"` after a daemon
restart means plug ids/token totals are journal evidence and
`pages:null` (bodies live in daemon memory). Empty state (`run:null`,
empty groups/needsYou) is a real 200 for a fresh workspace. Live stream
stays `GET /runs/:id/stream` (§3) — this endpoint is the snapshot, not a
second trajectory implementation.
