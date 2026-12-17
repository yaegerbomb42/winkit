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

**Not yet wired.** `BRIDGE-REPORT.md` flags drive as an MP gap: no
`wonder-mp.js` / WonderMP room join in the pod yet. The shared `/mp` room
core is live on the VPS (`wss://147-224-158-118.sslip.io/mp`,
`assets/wonder-mp.js` at repo root) — adding ghost/race rooms is the
planned path; single-player must keep working offline. Until then it is a
solo time-attack drive.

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
- No multiplayer yet (above). Performance depends on GPU; terrain
  generation is CPU-heavy on low-end phones.
