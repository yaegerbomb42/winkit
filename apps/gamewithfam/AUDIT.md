# GameWithFam Audit

Audit run 2026-12-18 on `main` (branch `worker/famgame-audit`). Method: each
game loaded in headless Chrome (SwiftShader WebGL) over a static server rooted
at the repo root (so site-root `/assets/*` refs resolve exactly like
production), then a per-game harness drives start + a core action + end-state
reachability. Console errors and uncaught exceptions are captured per page via
the DevTools protocol; failed network loads are reported as missing assets.

Harness: `test/audit.mjs` (drive + verdict), `test/probe-console.mjs`
(load-only console gate), `test/lib/browser.mjs` (shared CDP driver).

## Verdict table

| Game | Entry | Verdict | Notes |
|---|---|---|---|
| Party lobby | `index.html` | playable | loads clean, no console errors |
| Games hub | `games/index.html` | playable | loads clean, links all 8 sub-games |
| Arcane Matrix | `games/arcane-matrix.html` | playable | start → cast → score; game-over reachable via real collision path (MATRIX OVERRUN) |
| Void Warden | `games/void-warden.html` | playable | auto-start, firing spawns bullets; game-over reachable (ship HP → 0) |
| Bro vs Bro | `games/bro-vs-bro.html` | playable | offline fallback (`launchSkirmishMode`) spawns practice bots; local ship spawned |
| Stairway Shootout | `games/stairway-shootout.html` | playable | physics sandbox steps; ragdoll toggle flips state |
| Autonomous Souls | `games/autonomous-souls.html` | playable | solo sandbox starts, room badge shown, spawn-hand works |
| DWEEBS | `games/dweebs/index.html` | playable | menu → match starts vs bots; **known upstream console noise** (below) |
| StickShot | `games/stickshot/index.html` | playable | title → select → deploy screen reached |
| Star-Rider | `games/star-rider/index.html` | playable | start → `playing` state, HUD canvases present |
| Mind Games | `mindgames/index.html` | playable | loads clean; generator tests pass |

**Result: 9/9 sub-games playable** (all start flows and one core action
verified; end-state reachable where applicable). Every page loads with **no
console errors** except the one documented, pre-existing upstream dweebs issue
below — all classified, none blocking.

## Console-error gate

`test/probe-console.mjs` loads all 11 pages and reports console errors /
uncaught exceptions. Result: **no console errors on any page**.

The one exception is DWEEBS:
`CT.getElapsedTime is not a function` (repeated, from the minified bundle). This
is the **documented pre-existing upstream issue** (README "Known upstream
dweebs issue"). It reproduces on the live `apps/dweebs-orig` too, belongs to the
server/dweebs source lane (no source in this staging), and does **not** block
the menu, the online lobby, or offline play — recorded as known, non-blocking,
not a hard fail.

## Missing assets

No missing assets beyond the documented dweebs `rapier_wasm3d_bg.wasm`
gap (README known gap; owned by the server/dweebs source lane; non-blocking for
hub menu / lobby / offline play).

## Fixed in this audit

1. **Arcane Matrix end-state check** (`test/audit.mjs`): the previous check set
   `player.health = 0` and expected game-over, but the game-over only fires from
   the collision path (a phantom overlapping the cursor). Rewrote it to spawn a
   phantom at the cursor at the kill threshold and drive the real
   `runCollisions()` → `handleGameOver()` path (verifies MATRIX OVERRUN).
2. **Shared CDP harness** (`test/lib/browser.mjs`): per-page snapshots — console
   errors / exceptions / failed requests are cleared before each navigation so
   errors from one page never bleed into the next (the original probe showed
   phantom errors on 6 pages that were really accumulated from earlier
   navigations).
3. **Console probe known-issue classification** (`test/probe-console.mjs`): the
   documented dweebs `CT.getElapsedTime` upstream issue is now reported as known /
   non-blocking (with count) rather than as an unexpected failure, so the gate
   is honest and actionable.

## Still-broken / not fixed (with why)

- **DWEEBS `CT.getElapsedTime`** — no source in this staging; belongs to the
  server/dweebs source lane (`server/dweebs`). Reproduces on live
  `apps/dweebs-orig`. Non-blocking. Leave as tracked known issue in README.
- **Arcane Matrix / Autonomous Souls / Void Warden not linked from the main
  lobby bundle** — the 892K minified lobby bundle has no rebuild source in this
  repo (see README "Source recovery status"). `games/index.html` hub links all
  of them as a stopgap. Tracked XFAIL in `test/smoke.mjs`
  (`orphan-subgames-not-in-main-bundle`).
- **Star-Rider test harness** has 2–3 known flaky failures of ~274 (self-test,
  unrelated to this audit; documented in README truth table).
