# Handoff

What runs, what was measured, and what nobody has checked yet. Live at winkit.live behind the small Farwake survival button.

## Run and test
```
cd games/farwake && npm ci
npm run play                          # http://localhost:2568/farwake/
npm test && npm run build
npm run load -- 32 15                 # 32 people made of sockets, 15 s
npm run load -- 32 15 120 40 4        # the same with 120 ms, 40 ms of jitter and 4% of input lost
npm run benchmark                     # frame times on your own machine
```
How it fits together: [ARCHITECTURE](ARCHITECTURE.md). Where every picture, sound and movement comes from, and how to replace one: [ASSETS](ASSETS.md). Start, undo, copies and going back: [DEPLOY](../../../docs/DEPLOY.md).

## Measured, Dec 31 2026
Server on a shared 4-core cloud machine. A tick has 33 ms; the spec asks for p95 under 25.

| People | Connection | p50 | p95 | p99 | Worst p95 | KB/s each | Memory |
|---|---|---|---|---|---|---|---|
| 16 | clean | 0.9 ms | 3.9 ms | 7.7 ms | 19 ms | 18 | 89 MB |
| 32 | clean | 1.8 ms | 6.0 ms | 17 ms | 37 ms | 33 | 96 MB |
| 32 | 120 ms, 40 ms jitter, 4% lost | 1.6 ms | 7.3 ms | 11 ms | 44 ms | 32 | 92 MB |

The worst column is the first second, when everybody arrives at once: over the budget, and gone by the next reading.

| First visit | Size |
|---|---|
| Page and code, compressed | 0.37 MB (asked: under 2) |
| Everything there is to load | 19 MB (asked: under 30) |
| From Battle Royale's menu, before a click | nothing |

- Rifles: every build that fits together is checked (`tests/guns.test.ts`), none dominates another part in its place.
- Land: the same in any order, without cracks, walked 1000 km out (`tests/far.test.ts`).

## Capacity and cost
One region holds 32 people and needs one core at most and about 100 MB. At 24 people (the default) it sends about 0.6 MB/s. It runs in its own container on the server you already have, so it costs nothing more until you want a second region.

## Not checked by anybody
- Frame rate on a real graphics card: `npm run benchmark`, or `https://winkit.live/farwake/?benchmark`.
- How aiming and walking feel with a real mouse, and with a controller.
- Opening a sealed crate on the live site. It passes in `tests/cold.test.ts`.

## Not built
- Voice. It needs a microphone prompt and a way to reach each other behind home routers, so it waits for a decision.
- More than one region, and moving between them.
- Sixteen choices a slot. There are four, by design, in eight slots.
