# Undercrypt — `apps/undercrypt/`

Live: https://yaegerbomb42.github.io/apps/undercrypt/

A turn-based roguelike dungeon crawler with **fully seeded procedural generation**.
Same seed, same crypt: every floor's layout, enemies, loot and decorations are a pure
function of `seed + depth`, so you can share a seed and race a friend through an
identical dungeon.

## The run

- 10 floors down through five biomes (Mossy Crypt → Fungal Warrens → Drowned Halls →
  Ember Forge → Void Sanctum), each with its own palette; generation styles alternate
  rooms / caves / mixed as described below.
- Take the **Amulet of the Deep** on depth 10 to win. Dying is expected; your score is
  what matters.
- Score = gold + 100 × (depth − 1) + 10 × kills (+5000 for winning).

## Controls

| Input | Action |
|---|---|
| `WASD` / arrows / swipe / on-screen d-pad | Move; walk into an enemy to attack |
| `Space` | Wait a turn |
| `Q` / `E` / `R` (or tap the `!` / `?` / `*` top-bar chips) | Quaff potion / blink scroll / flame scroll (counts shown in the top bar) |
| `F` (or tap ⬇ Descend, shown on stairs) | Descend stairs |
| Tap/click adjacent tile | Move / attack (tap yourself on stairs to descend) |
| `G` | Toggle HUD |
| Click seed chip | Copy a `?seed=` share link |

## Generation

- `genRooms`: BSP partitioning + MST-ish corridor graph (crypts, forges).
- `genCaves`: cellular automata (4 smoothing passes) + largest-region extraction (warrens, sanctum).
- `Drowned Halls` mixes both per attempt.
- `regionsAndConnect` guarantees full connectivity; stairs are placed at the BFS-farthest cell.
- Everything is deterministic from `makeRng(seed + ':' + depth + ':map')` — gameplay RNG
  is a separate stream so combat rolls never desync world generation.

## Systems

- Recursive-shadowcasting FOV with explored-memory fog.
- 9 enemy types with speed/energy turns, elites, two bosses, one ghost (wraiths pass walls)
  and one thrower (cultists), BFS flow-field pursuit (alerted foes path around corners and remember you for a few turns after losing sight; cultists kite to bolt range), wander AI otherwise.
- Items: potions, blink/flame scrolls, tiered weapons & armor, gold, chests, healing shrines.
- XP/leveling, achievements (9, persisted), run autosave to `localStorage` (`undercrypt:save`),
  local run history, and a **co-op race mode** over the shared `WonderMP` layer
  (`assets/wonder-mp.js`, room codes + `?room=` invite links) with graceful offline fallback.
- Leaderboard: `GET/POST /api/games/scores` (game key `undercrypt`) via the standard
  `YAEGER_API_BRIDGE`, with localStorage fallback when the VPS is unreachable.

## Integration notes

- Self-contained static pod: no build step, standard canonical bridge block. Pod-local
  assets (`icon.svg`, `manifest.webmanifest`) use relative paths; the shared multiplayer
  client loads from site-root `/assets/wonder-mp.js`.
- Head metadata: canonical URL, Open Graph + Twitter card tags (image = the site
  `apple-touch-icon.png`, shared with the other pods), `theme-color` `#06080d`, and a
  PWA `manifest.webmanifest` (standalone, icon `./icon.svg`). Install metadata only —
  there is **no service worker**, so nothing is cached for offline play.
- Loads the shared multiplayer client from `/assets/wonder-mp.js`; if unavailable, single-player
  is unaffected and the race UI falls back to offline mode.
- Registered as a pod in the hub: primary entry in `assets/apps-registry.json`, mirrored
  in the `FALLBACK_APPS` list in the root `index.html` (category "originals").

## Tests

`node apps/undercrypt/test-core.mjs` — extracts the pure core between the
`__CORE_START__`/`__CORE_END__` markers and asserts seeded determinism,
stairs reachability on all 10 depths, corner-rounding pursuit, aggro decay,
cultist kiting, shrine/stacked-loot/flawless-floor rules, and save round-trip.
