# DRIVE — Procedural Mountain Skyway Racer

Pod at https://yaegerbomb42.github.io/apps/drive/ — drive an endless
procedurally generated mountain skyway (terrain, road, sky, vehicle physics
all generated in code; seedable).

## Controls

- **W / ↑** throttle, **S / ↓** brake/reverse, **A/D / ←/→** steer
- **Shift** boost, **Space** handbrake (see `src/main.ts` key handling)
- **Touch** on-screen controls on mobile; **gamepad** supported
- Seed field in the HUD: type a seed + Enter to regenerate the same world

## Multiplayer

**Ghost racing via WonderMP** (`src/mp.ts`, shared `/mp` room core on the
VPS, `assets/wonder-mp.js` at repo root). On the title screen: **CREATE
ROOM** (or quick-join), share the invite link / room code, friends **JOIN**
with the code — or open a `?room=CODE` link to auto-join. Everyone drives
the same procedural world (host seed syncs to joiners) and sees translucent
ghost cars (~12 Hz position sync, interpolated). Offline / VPS unreachable:
multiplayer reports unavailable and single-player is untouched.

## Architecture

One of the few pods with real source in-repo:

| Path | What |
|---|---|
| `src/main.ts` | Game loop, input (keyboard/touch/gamepad), HUD |
| `src/terrain.ts`, `src/road.ts`, `src/noise.ts` | Procedural world generation |
| `src/car.ts`, `src/vehicle.ts`, `src/cameras.ts` | Vehicle + camera |
| `src/sky.ts`, `src/audio.ts` | Sky/lighting, engine audio |
| `index.src.html` | Dev entry (Vite); `index.html` is the published pod with injected `YAEGER_API_BRIDGE` |
| `scripts/` | publish + verify/headless/smoke/visual test scripts |

Stack: TypeScript + Three.js + Vite. Build: `npm run build`
(tsc + vite build + `scripts/publish.mjs` stages the pod). Verify:
`npm run verify` (unit + runtime + smoke + typecheck).

## Limits

- Published `index.html` is a build artifact — edit `src/`, rebuild, don't
  hand-edit the bundle. Keep the bridge block byte-identical.
- Ghost sync is best-effort (no collision/authority). Performance depends on GPU; terrain
  generation is CPU-heavy on low-end phones.
