# Winkit — Engineering Roadmap & Master Implementation TODO

## Master Integration Sequence (Recommended Build Order)
> Each phase builds cleanly on the previous one. Every section links to its full architecture & code spec in `docs/notes/`.

- [x] **Phase A — Security, Compute & Core Runtime Foundation** (`Notes 07, 01, 08`)
  - [x] Harden `public/winkit.mjs`: `ALLOWED_HOSTS` / `ALLOWED_ORIGINS`, `/auth/pair` + session cookies, `/workspaces/:id/vnc` WS ticket proxy, seccomp/`--cap-drop=ALL`, and host-side secret proxy (`07`).
  - [x] Upgrade VM compute lifecycle in `public/winkit.mjs`, `src/lib/daemon.ts`, `src/lib/settings.ts`, and `SettingsDrawer.tsx`: dual-ceiling CPU/RAM/swap/`shm` clamping, `immutable-hash` hot-update vs recreate, cross-OS GPU tiers + macOS sidecar (`01`).
  - [x] Add `ShadowCheckpointEngine` (`preTurnSha`/`postTurnSha`, `/workspace/diff`, `/workspace/rollback`) and wire diff pills + `Restore` into `ActivityLog.tsx` (`08`).
- [x] **Phase B — Providers, Attribute Compiler & Persistence** (`Notes 03, 06, 05`)
  - [x] Implement `SettingsV2` + host SecretVault + `ProviderAdapter` (`anthropic`, `openai-chat`, `openai-responses`, `gemini-native`) + 3-stage Paste-to-Add onboarding (`03`).
  - [x] Implement `src/lib/agentConfigCompiler.ts` (`compileAgentConfig()`), bridge `TopographicField.tsx` -> `agent.ts` -> `startRun()`, and surface `inspectorSummary` (`06`).
  - [x] Implement Drizzle schema (`src/db/schema.ts`), optional Postgres (`src/db/index.ts`), `/api/sessions/*`, `src/lib/storage.ts` IndexedDB fallback, daemon `RingBuffer` + `.ndjson` journal, and `useAgent()` SSE reconnect (`05`).
- [x] **Phase B additions — Accounts, admin seed & compute routing**
  - [x] Email + password auth (scrypt, signed HttpOnly cookies), `users`/`auth_sessions`, JSON fallback `~/.winkit/auth.json`, `/api/auth/*`, sign-in modal.
  - [x] Idempotent `npm run seed:admin` from `WINKIT_ADMIN_EMAIL` / `WINKIT_ADMIN_PASSWORD`.
  - [x] Local VM vs hosted VPS toggle for paid/admin users (`/api/compute/mode`, `/api/compute/vps/*` proxy, slot quota hooks).
  - [x] `scripts/import-provider-keys.mjs` imports provider keys into the host vault without printing them.
- [x] **Phase C — Live Capabilities Registry** (`Note 02`)
  - [x] Build `src/lib/catalog-schema.ts`, `catalog-seed-adapter.ts`, `catalog-aggregator.ts` (`'use cache'`), `/api/catalog` + `/api/catalog/refresh`, and `/api/vm/mcp/install` with digest pinning & sandbox policy (`02`).
- [x] **Phase D — Universal VM Control & Multi-Context Engine** (`Note 04`)
  - [x] Replace `scrot`/`xdotool` with `winkit_daemon.py` (`/run/winkit/vm.sock`) + `computer-mcp.cjs` shim (`0..1000` coords, batch actions, `mss` WebP, frame-diff settle) (`04`).
  - [x] Add local Chromium CDP (`:9222`) + AT-SPI2 SoM overlays + Tri-Modal Router (`Plugin > Code > DOM > Vision`) (`04`).
  - [x] Add `LoopGuard`, `/run/winkit/hitl.lock` + `VmScreen.tsx` Take Over / Approval UI, `winkit-plugins` meta-MCP, and 5-plane `Contexts` compaction (`04`).

---

## 1. User-Powered Local Compute for VMs (CPU / RAM / GPU)
- **Difficulty**: Easy–Medium (CPU/RAM easy; GPU OS-dependent)
- **Design Note**: [01-local-compute-vm.md](file:///Users/yaeger/Desktop/winkit/docs/notes/01-local-compute-vm.md)
- **Goal**: Power the user's VM directly with their own laptop/host hardware according to user-configured limits.
- **Tasks**:
  - [x] Expose CPU core count, RAM limit, and GPU passthrough toggles in `SettingsDrawer` -> Compute tab (`src/lib/settings.ts`).
  - [x] Wire `--cpus`, `--memory`, and `--gpus` (where supported) into the container/VM launch flags in `public/winkit.mjs`.
  - [x] Detect host capabilities (Apple Silicon Metal vs Linux/Windows NVIDIA CUDA) in `daemon.ts` and surface native sidecar fallback on macOS.

## 2. Live-Updating Libraries (MCPs, Tools, Connectors)
- **Difficulty**: Easy
- **Design Note**: [02-live-catalog.md](file:///Users/yaeger/Desktop/winkit/docs/notes/02-live-catalog.md)
- **Goal**: Keep the catalog of every known MCP server, tool, and connector continuously up to date instead of static lists in `src/lib/catalog.ts`.
- **Tasks**:
  - [x] Add a Next.js API route (`/api/catalog`) that fetches and caches live entries from the official MCP Registry / curated GitHub sources with local fallback.
  - [x] Add search, category filtering, and a manual "Refresh Catalog" action in `ContextPanels.tsx` and `SettingsDrawer.tsx`.
  - [x] Support one-click install/enable for newly discovered MCP servers and connectors.

## 3. Multi-Provider Expansion & "Paste-to-Add" Provider Onboarding
- **Difficulty**: Easy
- **Design Note**: [03-multi-provider-onboarding.md](file:///Users/yaeger/Desktop/winkit/docs/notes/03-multi-provider-onboarding.md)
- **Goal**: Support all major LLM providers and make adding any new or custom provider dead simple — once one provider is active, paste keys/docs/info to the agent and have it auto-configure the provider.
- **Tasks**:
  - [x] Extend `src/lib/agent.ts` and `src/lib/settings.ts` with adapters for OpenAI, Gemini, OpenRouter, Groq, xAI, Ollama/LM Studio, and arbitrary OpenAI-compatible endpoints.
  - [x] Add a "Quick Paste / Auto-Detect Provider" flow in `SettingsDrawer.tsx` (key-prefix detection + LLM-assisted extraction for custom endpoints, headers, and model IDs).
  - [x] Allow saving multiple named provider profiles and switching per-task or per-preset.

## 4. Universal LLM Full VM Control (Core Moat)
- **Difficulty**: Medium–Hard
- **Design Note**: [04-universal-vm-control.md](file:///Users/yaeger/Desktop/winkit/docs/notes/04-universal-vm-control.md)
- **Goal**: Enable *any* LLM — via Claude Code, `browser-use`, custom code, or company/user plugins — to natively control the entire VM and interact with any application using click, cursor, typing (via vision, DOM parsing, or direct code/API).
- **Tasks**:
  - [x] Build a model-agnostic **Computer-Use Action Server** inside the VM (`screenshot`, `move`, `click`, `drag`, `type`, `key`, `scroll`) with `0..1000` normalized coordinates.
  - [x] Add optional **Set-of-Marks (SoM)** / accessibility-tree (`AT-SPI`) element overlays so non-native-computer-use vision models can click reliably.
  - [x] Integrate **Claude Code** + **`browser-use`** inside the VM with shared MCP access to desktop control, browser DOM, and workspace code.
  - [ ] Support pluggable user/company app adapters so any LLM can seamlessly switch between GUI vision, browser DOM, and native code execution. (`winkit-plugins` meta-MCP shipped — see WHY.md Phase D; the general app-adapter frame remains open — scoped design + estimates in docs/notes/12-app-adapters.md, 2026-12-16.)

## 5. Multi-Context Management (Claude Code Contexts)
- **Difficulty**: Easy–Medium
- **Design Note**: [04-universal-vm-control.md](file:///Users/yaeger/Desktop/winkit/docs/notes/04-universal-vm-control.md#L48-L62)
- **Goal**: Evolve the `Contexts` panel into a live multi-context manager for short-term memory, long-term memory, conversation history, tool-use history, and active workspace/file/image contexts.
- **Tasks**:
  - [x] Define structured context store types in `src/lib/agent.ts` (`shortMemory`, `longMemory`, `conversationHistory`, `toolHistory`, plus `repos`/`files`/`images`).
  - [x] Allow inspecting, pinning, pruning, and routing individual context stores from `ContextPanels.tsx`.
  - [x] Verify: `buildContextStores()` / `routeContextStoreInputs()` / `contextStorePlaneLoad()` cover all seven stores, persist pin/prune/plane prefs in `localStorage` (`winkit.contextStores.v1`), and feed the compiled prompt (pruned stores are hard-excluded; pinned files/memories move to the protected tier). The `Agent Store` board in `ContextPanels.tsx` opens an inspect sheet per store with one-tap pin/prune + 5-plane routing, mirrors the daemon plane budget, and posts `/contexts/compact` from the sheet; live totals come from `GET /contexts`. The send path (`prepareBrainRun`) applies the same board, so the prompt a run receives matches the panel exactly.
  - [x] `tests/context-stores.test.mjs` (8 tests) passes — including `prepareBrainRun` pruning `toolHistory`/`conversationHistory` from the assembled prompt, short-term pruning dropping only the rolling working set, and pinning/pruning the long-term store. Typecheck, lint and build stay clean.

## 6. Persistence, Session Replay & Disconnect Recovery
- **Difficulty**: Medium
- **Design Note**: [05-persistence-replay.md](file:///Users/yaeger/Desktop/winkit/docs/notes/05-persistence-replay.md)
- **Goal**: Persist sessions, runs, events, contexts, and checkpoints in Postgres (with IndexedDB fallback) and allow seamless SSE replay/reconnection after browser refreshes.
- **Tasks**:
  - [x] Define Drizzle schema (`sessions`, `runs`, `runEvents`, `contexts`, `checkpoints`) in `src/db/schema.ts` and make `src/db/index.ts` gracefully handle missing `DATABASE_URL`.
  - [x] Add detached run journal (`~/.winkit/runs/<id>.ndjson`), `RingBuffer`, and `/runs/:id/stream?after=<seq>` in `public/winkit.mjs`.
  - [x] Add `/api/sessions/*` routes, `src/lib/storage.ts` IndexedDB fallback, and `useAgent()` hydration/reconnect.
  - [x] Exercise the Postgres paths against a live database: `drizzle-kit push` created the schema, then `TEST_DATABASE_URL=… tests/persistence-live.test.mjs` (6 tests) proved `users`, `auth_sessions`, `sessions`, `runs`, `run_events`, `contexts`, `checkpoints`, plus the `/api/sessions/*` route handlers, with idempotent reconnect/replay (duplicate `(run_id, seq)` ignored, `last_seq` monotonic, paused runs resumable) and a Postgres/IndexedDB bundle-shape parity check. The suite skips cleanly when `TEST_DATABASE_URL` is unset.

## 7. Attribute-to-Runtime Compiler (`TopographicField.tsx` -> Agent)
- **Difficulty**: Easy–Medium
- **Design Note**: [06-attribute-compiler.md](file:///Users/yaeger/Desktop/winkit/docs/notes/06-attribute-compiler.md)
- **Goal**: Compile the 12 attributes from `TopographicField.tsx` into sampling params, thinking budgets, system directives, HITL guardrails, tool concurrency, and memory compaction thresholds.
- **Tasks**:
  - [x] Implement `src/lib/agentConfigCompiler.ts` (`compileAgentConfig()` + FNV-1a fingerprinting + `inspectorSummary`).
  - [x] Bridge `agent-config-change` in `src/lib/agent.ts` (`subscribeRuntimePlan`, `evaluateToolApproval`).
  - [x] Wire `runtimePlan` into `startRun()` in `public/winkit.mjs`.

## 8. Daemon Security, Origin Hardening & Multi-Workspace VMs
- **Difficulty**: Medium
- **Design Note**: [07-daemon-security-multi-vm.md](file:///Users/yaeger/Desktop/winkit/docs/notes/07-daemon-security-multi-vm.md)
- **Goal**: Harden `public/winkit.mjs` against DNS rebinding, CORS/PNA probing, CSWSH on noVNC, and secret exfiltration while isolating VMs per workspace.
- **Tasks**:
  - [x] Enforce `ALLOWED_HOSTS` / `ALLOWED_ORIGINS`, rate-limited `/auth/pair`, and authenticated `/workspaces/:id/vnc` WS ticket proxy.
  - [x] Implement per-workspace `winkit-vm-{id}` containers with seccomp, `--cap-drop=ALL`, `--read-only`, `--pids-limit=512`, and idle pause/stop sweeper.
  - [x] Route `ANTHROPIC_API_KEY`, `GH_TOKEN`, and `SLACK_BOT_TOKEN` through the host-side credential-injecting reverse proxy.

## 9. Turn-Level Shadow Git Checkpoints, Diff Viewer & Rollback
- **Difficulty**: Easy–Medium
- **Design Note**: [08-shadow-git-checkpoints.md](file:///Users/yaeger/Desktop/winkit/docs/notes/08-shadow-git-checkpoints.md)
- **Goal**: Capture sub-50ms shadow git snapshots before/after each agent turn without touching `/workspace/.git`, and expose diff inspection + one-click rollback in `ActivityLog.tsx`.
- **Tasks**:
  - [x] Add `ShadowCheckpointEngine` and `startRun()` pre/post turn hooks in `public/winkit.mjs`.
  - [x] Expose `GET /workspace/diff` and `POST /workspace/rollback` daemon routes.
  - [x] Add inline diff pills, `View Diff`, and two-step `Restore` / `Undo Restore` buttons to `ActivityLog.tsx`.
