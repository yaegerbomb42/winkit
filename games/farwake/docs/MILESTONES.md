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
- Spruce shoots carry needles all the way round, bark has plates and cracks with relief, stems stand on roots, snow lies in the low places and shows the wind.
- Trails keep a worn verge with grass between the ruts; broken panes keep teeth in the frame and lie on the floor.
- Prototype quality: no falling leaves.
- Next: the art review against photographs.

## 4. Expand: started
- Endless valleys, three kinds of country, streaming and the atlas work.
- Villages, sawmills, quarries, substations, relays and camps stand in most 384 m squares, on levelled ground, with stores, cover and some workbenches. `tests/finds.test.ts`.
- Cold and wet (`shared/src/climate.ts`): weather, height, wind-free roofs, swimming and fires move a body's warmth. A cold body stops mending, slows, and at nothing left loses health. The Fire shape burns 6 minutes per 5 timber, 20 at most, faster in rain.
- Sealed crates: every 12 minutes one is called at a place 180 to 1500 m from somebody, under orange smoke that shows across a valley. Opening takes 30 s alone, 60 s in company, and everybody hears it. `tests/cold.test.ts`.
- Next: voice.

## 5. Harden: done, except on real hardware
- Daily copies of the world and one before each save format, restored in a test (`tests/server.test.ts`).
- 16 and 32 people, loss and delay, every rifle build, far-off land: numbers in [HANDOFF](HANDOFF.md).
- Next: frame times on the M4 Max.

## 6. Review: [HANDOFF](HANDOFF.md) is written; photo comparison and gameplay capture are left
