# Winkit architecture decisions (Astra 6.3, adopted 2026-12-20)
Binding for next build cycle. Verify against code before claiming live.
## Product
Personal AI computer on hardware user owns. Not chatbot/IDE/hosted subscription.
Sell completed work, not agent access. Local execution, cloud coordination, optional paid convenience.
North star ST7: second distinct successful user-intended task within 7 days / first-task users observed 7d. Exclude retries/subtasks/synthetic/auto-suggestions.
## First famous job
Paste GitHub repo -> running, explained app in isolated workspace -> "change something" follow-up in same workspace = natural second task.
Success = imported, supported detected, setup done, process started, preview reachable, browser rendered expected app, preview given, workspace reusable. Terminal exit 0 alone is NOT success.
Initial cohort: public, single-app JS/TS, standard manifests, no private creds/complex infra/paid APIs. Say unsupported honestly.
Deterministic setup recipes for known frameworks; agent explains/adapts/recovers. No AI points where reliable program works.
## Six choices (dead simple UI)
One task bar + Power free/Ollama/paid BYO/Claude sub; Local VM on/off; Contexts one/many; Oversight 10m/1h/overnight/until-done; Tools/connectors agent-managed/approve-each/off; Effort fast/balanced/max + fallback local->free->paid or stop. Defaults sensible, advanced hidden. Toggles enforced policy, not prompt suggestions: requested/effective/status pending|applied|rejected; never show security toggle applied before runtime confirms.
Views optional: VM, telemetry/activity, thinking summaries, files, live output.
## Runtime
One OS, one guest image, one engine, one browser first; no cross-platform parity before proof. Standardized Linux guest, host implementations differ (mac Apple Virt/Lima, Win WSL2 restricted, Linux KVM/QEMU, container fallback labeled restricted, never silent unsandboxed/host desktop).
Inference on host (Ollama Metal/CUDA), guest gets scoped model gateway only. No GPU passthrough requirement.
Claude Code is adapter not foundation: AgentEngine start/resume/cancel/capabilities; model gateway provider-neutral; replaceable engine/model without rewriting workspace. Verify license/terms before launch claims.
Browser structured first: AX/DOM -> extraction -> screenshot -> pointer/keyboard. Isolated profile, no personal session import.
Capability broker: schema -> workspace boundary -> permission -> approval -> execute -> evidence -> event. Model recommends, broker decides.
## Events/persistence
Event-sourced task history + snapshots is source of truth, not chat transcript. Envelope schemaVersion,eventId,type,workspace/task/run ids,seq monotonic,timestamp,actor,correlation/causation,visibility,payload. Persist local before publish, dedupe eventId, reconnect after seq, replay never re-executes, uncertain external reconciled before retry, idempotency keys.
Local-first: files/history/artifacts/credentials local (OS credential store); VPS continuity not content: pairing, presence, encrypted coordination, optional encrypted sync/backup, subscription. No upload by default. Computer off = local execution stops; never imply VPS continues it.
Disconnected UI does not kill local task. Takeover suspends agent input, keeps workspace, records intervention, re-observe on resume.
Activity panel: objective, progress, tool, evidence, blocker, next step. No fabricated/raw hidden reasoning.
## Permissions
Default allow workspace read/write recoverable, isolated browser/desktop; ask external send/publish/upload/delete/purchase/paid inference/connect account/run imported repo task-scoped; deny arbitrary host files/desktop, unrelated LAN, disable enforcement. Approval bound to action digest; changed params re-ask.
## Money
Free unlimited local execution (user hardware), bounded cloud, $0 hosted inference/free VM hours, no silent paid fallback. Pro $12/mo test later for continuity/convenience (encrypted sync, devices, scheduled, templates), never cripple local, ask only after value/paid capability. No credits complexity at launch, no Stripe until worth buying.
## Kill criteria
Install success <75%, provisioning P50 >10m, warm start >45s, supported repo success <60%, first preview warm P50 >7m, any duplicate consequential action, local model corpus <50%, runtime crash >5%, ST7 <15% mature, separate-session return <10%, free cloud >$0.30/MAU, any unapproved consequential action => stop/narrow/replace approach.
## NOT build
Swarms/marketplace/custom model/hypervisor/GPU passthrough/browser engine/IDE/K8s/vector DB w/o need/unlimited cloud/full VM sync/mobile apps/teams/SSO/token currency/hundreds connectors/workflow canvas/social/reasoning graph/billing polish before ST7. Until ST7: no cloud execution, unattended overnight claims, large connectors, collaboration, >2 providers.
## Order
RUN IT -> SHOW IT -> VERIFY IT -> LET USER CHANGE IT -> REMEMBER IT -> GET THEM BACK -> GET PAID.
Today slice: GitHub URL -> local workspace -> running app -> browser preview -> progress visible -> second task modifies it -> recording.
