# HexGrid

Chain-reaction strategy on a hex board — Chain Reaction, on hexes.

Add an orb to an empty hex or one of yours each turn. A hex explodes when its
orbs reach its neighbour count (centre 6, edges 4, corners 3), sending one orb
to every neighbour and converting them to your colour. Cascades snowball.
Once everyone has moved, a player with no hexes is eliminated; last player
standing wins. Players are identified by colour **and** shape
(● Rose, ▲ Cyan, ◆ Amber, ■ Violet), and hexes one orb from exploding pulse
white with a `!` marker.

## Modes

- **Solo vs AI** — 1–3 AI opponents. Easy plays random-legal moves with a
  slight bias (and usually takes an immediate win); Medium is greedy 1-ply
  discounted by the opponent's best exploding reply (the only replies that
  can flip your cells or win outright); Hard is 2-ply alpha-beta minimax
  with a heuristic over material (cells + orbs), critical/near-critical
  cells, and vulnerable neighbours. AI search simulates without animation
  snapshots (`applyMove(..., {recordSteps:false})`) — Medium went from
  ~0.9–1.2s per turn to single-digit ms.
- **Hot-seat** — 2–4 local players sharing one device, with editable names.
- **Daily Puzzle** — a prefilled board seeded deterministically from the local
  date (`YYYY-MM-DD`, FNV-1a + mulberry32). A territory race vs the Daily AI
  (Medium): hold more hexes than it when the day's move limit (11–14) runs
  out, or eliminate it sooner. (Elimination alone takes ~65+ moves on this
  board, so an eliminate-by-the-limit daily was unwinnable.) Your first
  result each day updates your streak
  (persisted in `localStorage`) and posts a score
  (`moves-remaining × 100 + capture bonus`) to the `hexgrid` leaderboard, with
  a localStorage fallback when the API is unreachable.
- **Online** — 2–4 players via WonderMP (`../../assets/wonder-mp.js`). Create
  a room or join with a code / `?room=CODE` invite link. Host-authoritative:
  clients send `mp.send("move", {q, r})`, the host validates turn and legality,
  applies the move, and broadcasts the full snapshot with `mp.setState`.
  Lobby with ready toggles, host start, copy-invite, and host migration if the
  host leaves. If the multiplayer server is unreachable the page keeps working
  solo. Multiplayer is only contacted on button click or when `?room=` is in
  the URL — never on a plain page load.

## Playing

- Tap/click a hex, or Tab to it and press Enter/Space.
- **Undo** (Solo/Hot-seat) reverts to just before your last move (including the
  AI's reply in Solo).
- **Replay** steps through the finished/current game move by move, with play.
- Cascades animate stepwise with Web Audio SFX that rise in pitch through a
  chain (place / pop / win / lose), mutable via the header toggle (persisted).

## Code layout

| File | Contents |
|---|---|
| `index.html` | The page (single HTML file). Contains the canonical `YAEGER_API_BRIDGE` block verbatim — do not edit it. |
| `src/hex.js` | Pure axial math: neighbours, distance, rings, board generation (radius 4 = 61 cells), pixel ↔ hex. |
| `src/game.js` | State, legal moves, chain-reaction resolution (returns per-explosion animation steps, with an infinite-cascade guard), elimination/win, (de)serialisation. |
| `src/ai.js` | Easy / Medium / Hard move choice and the board heuristic. |
| `src/daily.js` | Date seeding, mulberry32 RNG, puzzle generation, streak and score math. |
| `src/net.js` | WonderMP snapshot/move helpers: build/parse snapshots, incoming-move validation, room-code parsing, slot mapping. |
| `src/main.js` | DOM/SVG rendering, animation playback, mode wiring, audio, undo/replay, leaderboard fetch/post, online host/client logic. |

Pure logic modules have no DOM access; `main.js` is the only wiring module.
Zero dependencies — browser APIs and Node built-ins only.

## Tests

```bash
cd apps/hexgrid
node --test tests/        # hex math, chain resolution, elimination/win,
                          # AI legality + winning-move choice, daily determinism
node --check src/*.js tests/*.js
```

`tests/index.js` re-exports the suites so `node --test tests/` also works on
Node versions that load a directory entry instead of scanning it.

From the repo root, `node ops/scripts/check-bridge.mjs` verifies the bridge
block in `index.html` still matches the canonical copy in `apps/drive/`.
