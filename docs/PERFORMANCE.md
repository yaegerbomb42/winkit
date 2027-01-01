# Performance

## Server, measured

`npm run loadtest`, 27 December 2026. One Node process with bots on the **same** 4-core 2.1 GHz Xeon virtual machine, competing for the processor. Bots send 60 commands a second, sprint, jump, use abilities, aim at each other and shoot. 10 s per stage. These figures are from before the weapons and powers; the newer run is below.

| Players | Matches | Ticks/s | Tick p50 / p99 | Late | Skipped | CPU of one core | Memory | Out | In | Messages out / in | Command to ack p50 / p99 |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 20 | 1 | 60.0 | 0.5 / 3.0 ms | 0 | 0 | 12% | 140 MB | 238 kB/s | 28 kB/s | 599 / 1,200 | 10 / 23 ms |
| 50 | 3 | 60.0 | 1.3 / 6.3 ms | 0 | 0 | 21% | 191 MB | 538 kB/s | 70 kB/s | 1,499 / 3,000 | 10 / 24 ms |
| 100 | 5 | 60.0 | 2.9 / 6.9 ms | 0 | 0 | 33% | 206 MB | 1.1 MB/s | 141 kB/s | 3,003 / 6,001 | 11 / 24 ms |
| 200 | 10 | 60.0 | 5.8 / 13.4 ms | 1 | 0 | 61% | 267 MB | 2.2 MB/s | 281 kB/s | 5,996 / 12,000 | 13 / 30 ms |
| 300 | 15 | 60.0 | 8.3 / 23.5 ms | 4 | 0 | 83% | 274 MB | 3.3 MB/s | 422 kB/s | 9,002 / 18,001 | 15 / 45 ms |
| 400 | 20 | 60.0 | 11.2 / 23.2 ms | 1 | 0 | 100% | 361 MB | 4.4 MB/s | 563 kB/s | 12,003 / 24,001 | 20 / 52 ms |
| 500 | 25 | **59.1** | 12.5 / 25.9 ms | 87 | **10** | 106% | 392 MB | 5.4 MB/s | 704 kB/s | 14,785 / 30,015 | 70 / 141 ms |

After the weapons and powers, 28 December 2026, 12 s per stage:

| Players | Matches | Ticks/s | Tick p50 / p99 | Late | Skipped | CPU of one core | Memory | Out |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 20 | 1 | 60.0 | 0.7 / 6.7 ms | 0 | 0 | 11% | 246 MB | 258 kB/s |
| 50 | 3 | 60.0 | 2.1 / 8.5 ms | 1 | 0 | 22% | 282 MB | 572 kB/s |
| 100 | 5 | 60.0 | 4.0 / 11.3 ms | 0 | 0 | 36% | 280 MB | 1.2 MB/s |

With bots filling public matches to 50, 28 December 2026, on a **14-core Apple M4 Max** (much faster than the machine above, so compare only within this table). Highest 10 s window of each run, 15 matches:

| Case | In the matches | Ticks/s | Tick p50 / p99 / max | Late | Skipped | CPU of one core | Out |
|---|---|---:|---:|---:|---:|---:|---:|
| Before bots | 300 people | 60.0 | 5.1 / 8.6 / 13.7 ms | 0 | 0 | 43% | 3.4 MB/s |
| One person each | 15 people, 735 bots | 60.0 | 5.1 / 12.5 / 14.5 ms | 0 | 0 | 37% | 0.3 MB/s |
| Every place for people taken | 300 people, 450 bots | 60.0 | 8.5 / 14.0 / 17.8 ms | 0 | 0 | 66% | 5.1 MB/s |

Since the server withholds players you cannot see, 28 December 2026, same machine and method. The 300 people case, highest window of three runs: 60.0 ticks/s, 10.8 / 16.3 / 24.7 ms, 0 late, 0 skipped, 80% of one core. Sight checks cost about 0.1 ms per match and tick. In three simulated matches, 3 of 8,577 sightings reached the viewer more than 0.1 s late.

After making it smoother, same day and machine, highest window of two runs, 300 people case:

| Version | Processes | Tick p50 / p99 / max | CPU of the busiest process |
|---|---:|---:|---:|
| Before | 1 | 10.8 / 16.7 / 22.6 ms | 82% |
| After | 1 | 8.5 / 11.1 / 11.9 ms | 68% |
| After (one run, one window) | 3 | 2.9 / 4.3 / 4.6 ms | 26% |

Ways for bots took 85% of the slowest ticks. They are now worked out in slices. One earlier run of the single process showed a p99 of 27 ms; it did not come back in two repeats.

On the live server (4-core Neoverse-N1), the version **before** this handled 2 full matches with a p99 under 16 ms: 13.6 ms with one person each, 15.1 ms with 20. At 5 matches with 20 people the p99 was 24.0 ms at 90% of a core. The new version has not been measured there yet.

Filling a match takes one longer tick of about 6 ms. When all 15 fill at the same instant that adds up to 85 ms once, with 9 ticks skipped. This has **not** been measured on the virtual machine: that was with 15 matches; now at most two fill.

Two public matches of 50 instead, 29 December 2026, one process on the same M4 Max:

| In the matches | Ticks/s | Tick p50 / p99 | Late | Skipped | CPU of one core | Out |
|---|---:|---:|---:|---:|---:|---:|
| 2 people, 98 bots | 60.0 | not noted / 3.0 to 4.3 ms | 0 | 0 | 9 to 14% | not noted |
| 100 people | 60.0 | 1.8 to 2.5 / 4.4 to 5.0 ms | 0 | 0 | 22 to 23% | 1.2 to 1.5 MB/s |

With planes, canyon and bridge, same day and machine, 100 people, four windows of 10 s: 60.0 ticks/s, p50 1.2 to 1.4 ms, p99 4.7 to 5.3 ms, 0 late, 0 skipped, 24 to 27% of one core, 0.5 to 0.6 MB/s out.

The longest tick was 29 ms, when both matches filled with bots. The live server has not been measured with this version.

```sh
npm run loadtest -- --stages 300 --settle 5 --seconds 10 --windows 8
npm run loadtest -- --stages 15 --alone --settle 18 --seconds 10 --windows 8
```

In the older run, up to 300 players it holds its rate. At 400 the core is full, and at 500 it falls behind. The limit was 15 matches of 20 then; now it is `LOBBIES` (4) public and `PRIVATE_ROOMS` (2) private or practice ones.

Bandwidth is the payload, before WebSocket, TLS and TCP headers: about 11 kB/s down and 1.4 kB/s up per player. Command to ack includes up to 33 ms spent waiting for the next snapshot, and no real network.

**The Oracle VPS has not been measured.** An Arm core there will differ. Measure it on the spot, from the VPS itself:

```sh
npm ci && npm run build && npm run loadtest
```

## Client, measured in part

The first development machine had no graphics card. Measured there, with software rendering:

- At one spot on Meridian, 28 December 2026, after the landmarks and furniture: 324 draw calls and 488 thousand triangles on Low, 435 and 667 on Medium, 546 and 922 on High (shadow pass included when it is redrawn). That is roughly twice what the map cost before, and the first place to look if a phone struggles: `DETAIL_RANGE` in `shared/src/map/geometry.ts`
- Low held about 36 FPS at 480 × 270 entirely on the CPU
- No shader or script errors on any preset

The targets of 120+ on a gaming PC, 60 on a normal laptop and 30 to 60 on a phone are design targets until someone checks. Turn on Settings, Show performance figures, and look.

On an Apple M4 Max, 29 December 2026, High at 1280 x 720 with 20 soldiers in view, before and after the three painted buildings, new soldiers, warhead and lens:

| | Before | After |
|---|---:|---:|
| Frame on the road, median | 3.8 ms | 4.0 ms |
| Frame in town, median | 4.2 ms | 4.1 ms |
| Triangles, road / town | 581,000 / 794,000 | 519,000 / 709,000 |
| Draw calls, road / town | 158 / 328 | 159 / 338 |
| Whole build, gzipped | 13.57 MB | 13.63 MB |
| Page load to menu, local server (alternating loads, wide spread) | 2.5 and 3.0 s | 2.7, 3.2 and 3.4 s |

Before and after the canyon, bridge, planes and lettering, 29 December 2026, same machine, High at 2560 x 1440, nobody else in view, the same four camera spots, drawing forced to finish, median of 120 frames, two rounds:

| | Before | After |
|---|---:|---:|
| Middle of the map | 3.9 and 4.1 ms | 4.3 and 4.2 ms |
| Town | 4.4 and 4.4 ms | 4.6 and 4.5 ms |
| Airfield | 3.4 and 3.5 ms | 3.7 and 3.7 ms |
| Across the middle, now the bridge | 3.9 and 3.9 ms | 3.9 and 3.9 ms |
| Whole build, gzipped, same method for both | 13.00 MB | 13.03 MB |

Before and after dressed buildings (sills, shutters, awnings, cornices, pipes, skirting), rounder cars and weathered walls, 29 December 2026, same machine, 1280 x 720, 22 camera spots. Both versions were open at once and took turns at each spot, ten rounds, because separate runs differed by more than the change itself:

| | Before | After |
|---|---:|---:|
| High, change per frame, paired (mean, standard error) | | +0.08 ms, 0.03 |
| Low, change per frame, paired (mean, standard error) | | +0.03 ms, 0.03 |
| Map triangles in range, worst spawn (limit 330,000) | 302,634 | 317,562 |
| Map meshes in range, worst spawn (limit 450) | 321 | 331 |
| Map triangles in all (limit 600,000) | 474,464 | 500,126 |

Low leaves out rain streaks, mud and whole plaster, and shows small trim to 38 m instead of 62.

Soldiers before and after hands, faces and four different bodies, 30 December 2026, counted and not timed. Each is still one draw call:

| | Before | After |
|---|---:|---:|
| Triangles up close (limit 18,000) | 17,540 | 15,796 to 17,812 |
| Triangles from a distance (limit 7,000) | 6,519 | 4,860 to 5,704 |
| Points to skin up close | 52,620 | 8,722 to 10,034 |
| Bones | 14 | 16 |

New places: looking down the canyon 4.2 to 4.3 ms, from a plane's height 4.8 to 4.9 ms. Not measured: phones, Low and Medium, and a frame with all fifty people falling at once.

### Somebody coming into view

Measured on 29 December 2026 in Chrome with Metal on an M4 Max at 1920x1080, with the script slowed six times to resemble a weak laptop. Script time of a frame, median:

| | Usual frame, before | after | Frame somebody appears on, before | after |
|---|---:|---:|---:|---:|
| Low | 8.7 ms | 7.5 ms | 16.9 ms | 9.1 ms |
| Medium | 8.5 ms | 7.6 ms | 28.1 ms | 8.6 ms |
| High | 8.5 ms | 7.2 ms | 28.6 ms | 9.3 ms |

three.js used to walk through every point of a new body to find its middle; it is now given one. The map no longer has its places worked out again every frame (`client/src/render/still.ts`). What remains is mostly the number of separate meshes the map is drawn from.

## Netcode, measured

The browser's predictor against the real match in `tests/unit/netplay.test.ts`: nine 40-second runs of random movement, jumping, sliding, shooting and powers at 20, 60 and 120 ms each way. The only differences are pickups, which the server alone decides, and they never move the player.

## Growing past one process

1. Set `WORKERS` to run several game processes, one per core. `server/src/front.ts` stands in front of them, picks one for each new match and passes connections on. A 4-core machine has room for three. For more than one machine, Colyseus has a Redis presence and driver.
2. Add machines in other regions, each with its own address, and let the client pick by ping. Distance matters more to shooting than server load does.
3. Snapshots are the largest cost. Sending only changed fields would cut bandwidth further, at the price of more complicated recovery.

## Input latency

Mouse look is applied on the event. A press (fire, jump, slide, power) does not wait for the 60 Hz clock: the next simulation tick is run in the same frame and paid back afterwards, so the average rate and the server's view are unchanged. `npm run e2e -- feel` measures it from the browser's own event timestamp: median 24 ms at 28 ms per frame under software rendering, that is, always the very next frame. The display and browser add their own delay on top, which no page can remove.

## Loading

Surfaces are WebP files fetched per quality level: about 0.45 MB on Low (colour only), 1 MB on Medium, 3.3 MB on High. Weapons and items add to that, and recorded sounds and voices are fetched after the first click while generated sounds stand in. They are cached by the browser after the first visit.
