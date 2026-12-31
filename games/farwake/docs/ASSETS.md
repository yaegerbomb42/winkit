# What was brought in, and what was made

Only licences that allow this repository to be public. Originals are not kept here; the tools that turn them into game files are.

| What | From | Licence | State |
|---|---|---|---|
| Ten surface scans (concrete, brick, rock, …) | Poly Haven, by way of Winkit's own set | CC0 | final |
| 48 recordings (shots, steps, water, …) | the CC0 set Winkit already uses | CC0 | final |
| Two people, with skins | Microsoft Rocketbox: Military_Male_01, Military_Female_01 | MIT | final base, dyed and cleaned |
| Idle, crouch, walk, run, sprint | Microsoft Rocketbox motion capture | MIT | final |
| Instrument Sans, Martian Mono | Fontsource | OFL 1.1 | final |
| three.js, meshoptimizer | npm | MIT | |

Made for this game, because nothing free fitted: the rifle and its 32 parts (each must fit every other), 36 machines and stores, the plant sheet and trees (the usual free leaf pictures name no source), terrain, sky, water, interface.

## Replacing something
| To replace | Do this |
|---|---|
| A rifle part | Edit `tools/blender/gun.py`, or give `models/gun.glb` a root with the same name, its origin on the socket, forward along -z. Barrels and muzzles need an empty called `muzzle…`, sights one called `eye…` |
| A machine | Same in `tools/blender/props.py` and `models/props.glb`; it stands on y = 0 |
| A person | `tools/blender/person.py` takes any Rocketbox avatar. Another rig needs the same bone names |
| A surface | Put a square scan in `assets/textures`, name it in `assets/manifest.json`, run `node tools/textures.mjs` |
| A plant | `tools/blender/leaves.py` draws the sheet: eight pictures, four across |

After a model is made: `node tools/pack.mjs in.glb client/public/models/out.glb`.
Blender is used as a Python module (`pip install bpy==5.3.1 numpy scipy pillow`).

## Worth fetching or buying
- Free, from Poly Haven (this build machine can't reach it): pine and fir models, ferns, grass, rocks, a bark scan, a cloudy sky.
- Paid, if you ever want them: a scanned Nordic forest pack, a hand and glove scan, a rifle handling animation set. None is needed to go on.
