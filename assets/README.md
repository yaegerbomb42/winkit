# Assets and credits

| What | Source | Licence |
|---|---|---|
| Rifle: "M4A1 Assault Rifle" by nisu | https://opengameart.org/content/m4a1-assault-rifle | CC0 |
| Concrete `concrete_layers_02`, asphalt `asphalt_02`, dirt `brown_mud_dry`, wood `brown_planks_09`, metal `blue_metal_plate`, grass `forrest_ground_01` | https://polyhaven.com/textures | CC0 |
| Plaster `peeling_painted_wall`, sandbag `hessian_230`, uniform cloth `hessian_380` | https://polyhaven.com/textures | CC0 |
| Sniper rifle `bolt_action_rifle_7_62`, tomahawk `hatchet`, field kit `medical_box`, armour plate `ammo_box` | https://polyhaven.com/models | CC0 |
| Gunshots: The Free Firearm Sound Library, `D_32P`, `P_30P` and `M_21P`, and for the other guns the files named in `scripts/assets/guns.json` | https://opengameart.org/content/the-free-firearm-sound-library | CC0 |
| Reload and dry fire: "Gun Reload Sounds", "Handgun reload sound effect", "Equipment Clicks III" | https://opengameart.org/content/gun-reload-sounds, `/handgun-reload-sound-effect`, `/equipment-clicks-iii` | CC0 |
| Footsteps: Fantozzi (stone, sand) | https://opengameart.org/content/fantozzis-footsteps-grasssand-stone | CC0 |
| Impacts: qubodup "Impact", "75 CC0 breaking, falling, hit SFX", "Wood and metal vol. 2", "Metal impact sounds" | https://opengameart.org/content/impact, `/75-cc0-breaking-falling-hit-sfx`, `/wood-and-metal-sound-effects-volume-2`, `/metal-impact-sounds` | CC0 |
| Wind: "Park ambiences" | https://opengameart.org/content/park-ambiences | CC0 |
| Radio chatter and announcer: spoken by the Kokoro speech model, made for this game | https://github.com/hexgrad/kokoro | Apache 2.0 (model) |
| Barlow typeface | npm `@fontsource/barlow` | SIL OFL |

CC0 needs no credit; it is given anyway.

The packed files are in `client/public/tex`, `client/public/gun`, `client/public/sounds.bin` and `client/public/voices.bin`. To repack them from the originals:

```
python3 scripts/assets/textures.py <folder with <material>_diff.jpg, _nor_gl.jpg, _rough.jpg at 1k>
python3 scripts/assets/sounds.py <folder of originals> scripts/assets/sounds.json     # needs ffmpeg
python3 scripts/assets/sounds.py <the library's folder> scripts/assets/guns.json --add     # after it: the other guns
python3 scripts/assets/voices.py <folder of spoken lines>     # needs ffmpeg
node scripts/assets/models.mjs <folder with one folder per Poly Haven model>     # needs Playwright's Chromium
node scripts/assets/gun.mjs <folder with M4A1.fbx and its textures>     # needs Playwright's Chromium
```

Everything else is made by code in this repository: soldiers and all animation (`client/src/render/soldier.ts`), arms and red dot (`viewmodel.ts`, `rifle.ts`), the bow, arrows and minigun (`weapons.ts`), trees and rocks (`foliage.ts`), the maps (`shared/src/map`), baked light (`npm run bake`) and the remaining sounds: hit and kill confirms, medals, music stings, powers, interface (`client/src/audio.ts`).

**Temporary, in the order I would replace them:** soldier models and their animation.
