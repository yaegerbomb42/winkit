# Astra 6.3 strategy output (2026-12-15, against main 2a79385)

Verdict: (1) verified computer-use runtime — models choose intentions, Winkit
handles perception/grounding/execution/verification/recovery; (2) fix
runner-first compute first (broken cold-VM path C1 verified in repo:
reconcileVm references undefined mode/registry/runId/journal/res; web composer
still requires VM); (3) trajectory as authoritative record; (4) measured
competence routing (cost per verified outcome, Bayesian); (5) "Teach Winkit"
switching feature (demonstrate once → verified reusable procedure).

Design: SceneV1 structured scene (AX/DOM/OCR merge, normalized-1000, refs
scoped to sceneId+desktopEpoch), typed VerifiedStep actions + postconditions
(verified/unverified/failed), recovery matrix (never blindly repeat uncertain
mutation), takeover ≠ approval, runner/vmAttached/computerUse/liveView as
separate capabilities, journal computer:* events + content-addressed frame
artifacts, desktop gauntlet benchmark. Daemon: modular source, stable
public/winkit.mjs facade, extraction order pure→classes→adapters→orchestration
→HTTP. Brain: context receipts (compiled/assembled/dispatched, SHA-256),
routing by expectedCost/conservativeSuccess, one watchdog authority, memory
evidence classes (declared/observed/inferred) + USER.md/WINKIT.md, swarm
verify-integrated-SHA, commitment contract for proactive. UI: center=work
surface (headless shows deliverable not empty VM), four live signals, one
workspace replay cursor, receipt-derived context header, mobile surfaces.

Bugs: 2 critical (C1 cold-VM undefined identifiers; C2 warm-pool adoption can
discard uploads), 17 high (reservation leak, stop-before-spawn, headless
composer, capability overstatement, queued mode field, schedule attr loss,
queue candidate mismatch, concurrency unenforced, stop kills lanes, tier shape
inconsistency, verify lock race, rollback false-success, stale phase reuse,
gate semantics, journal crash replay, history branch seq collision, swarm
merge unbound), 18 medium. Full list in chat transcript 2026-12-15.

Worker order: 01,03,06,11 independent; 02 after 01; 04 after 02+03; 05 after
04; 07 after 05+06; 08,09,10 sequential; 12 last. Received prompts 01–05
(05 truncated); 06–12 + closing sections pending from user.
01 lifecycle/runner readiness; 02 daemon modules + journal durability;
03 SceneV1 perception; 04 verified execution/broker/takeover;
05 capability-aware provider compatibility.
