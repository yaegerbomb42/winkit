# Where the work stands

Evidence is a test, a run of the `farwake` workflow or a picture drawn by the real renderer. Nothing here has been measured on a real graphics card yet.

## 1. Baseline and isolation: done
- Battle Royale before any change, main at b2e6576: 89 files, 1,774 tests pass, build passes. The branch runs the same workflow on every push and passes.
- Not captured: Battle Royale's own browser scenarios. The build machine can't install a browser.
- Own folder, lock file, port, save and page. Lobby tab only with `VITE_FARWAKE=1`.

## 2. Prove the game: done, except feel
- `tests/`: movement, stitch, collapse, damage, death, one pack to one person, turbine event, restart. 18 pass.
- `tests/browser/run.mjs loop`: two real browsers join, choose a landing, walk, shoot the far bank, stitch a crossing, cross it, shoot it down, fight, die, return with the same receiver, take the pack, and find what stands after a server restart.
- Next: feel. Nobody has played it with a real mouse at a real frame rate.

## 3. Visual standard: under way
- Station, gorge, river, forest, rifle in 33 parts, hands, people with recorded steps, machines.
- Prototype quality: near spruce sprays read as flat shapes, bracken, the trail's edges, the snow, dead bodies, no falling leaves, little glass in the hall, no first-person healing.
- Next: better needles close up, then the art review against photographs.

## 4. Expand: started
- Endless valleys, three kinds of country, streaming and the atlas work.
- Villages, sawmills, quarries, substations, relays and camps stand in most 384 m squares, on levelled ground, with stores, cover and some workbenches. `tests/finds.test.ts`.
- Next: more to survive, salvage events away from the station, voice.

## 5. Harden: not started
- Frame times on the M4 Max, 16 and 32 people, loss and delay, backups restored, save versions.

## 6. Review: not started
