# QuickDraw

A fast, joyful drawing-and-guessing party game. One player sketches a secret
word while everyone else races to type the answer first. Plays beautifully
solo, too.

**Play:** open `apps/quickdraw/` from the hub (or `index.html` via any static
server rooted at the repo). Zero dependencies — browser APIs only.

## Modes

- **Online party** (2–4 players): create a room, share the invite link (or a
  `?room=CODE` URL), take turns drawing. Drawer picks 1 of 3 words, 80-second
  rounds, letter hints reveal at 25/50/75% of the timer, faster guesses earn
  more points, the drawer earns points for every correct guesser, and everyone
  gets a turn. The winner's score posts to the hub leaderboard
  (`game=quickdraw`).
- **Free draw**: open canvas with the full toolset (12 colours, 4 brush sizes,
  eraser, undo, clear) and PNG download.
- **Timed sketch**: random prompt (with category + difficulty), 30s or 60s
  clock, and a gallery of your last sketches kept in `localStorage`
  (download/delete per sketch).

## Drawing model

Strokes are stored in normalized `0..1` coordinates, so they survive any
canvas resize. Rendering uses quadratic-midpoint smoothing, is
devicePixelRatio-aware, and works with mouse, touch and pen (Pointer Events +
coalesced samples). Sizes are stored as a fraction of canvas width.

Live party strokes stream through WonderMP in compact batched packets
(every ~50ms, palette-indexed colours, coordinates rounded to 3 decimals);
the host's periodic snapshot (`mp.setState`) carries the encoded stroke list
so late joiners catch up with the canvas.

## Multiplayer notes

- Host-authoritative: the host owns the round state machine (`src/game.js`),
  evaluates guesses, runs the timer, and broadcasts word-free snapshots.
  Snapshots contain scores, hint patterns and stroke data — **never the
  secret word**. The word and the 3 choices travel in dedicated
  `yourWord` / `wordChoices` / `chooseWord` events that only the drawer and
  host act on; guesser clients deliberately ignore them. (WonderMP relays
  messages to the whole room — there is no DM channel — so secrecy relies on
  clients not rendering those events; the word still never appears in state,
  chat, or the snapshot that late joiners receive.)
- Wrong guesses are echoed to chat, correct guesses are replaced with a
  “🎉 X guessed the word!” line so the answer never leaks through chat.
  The drawer cannot type the word (blocked), and “so close!” fires when a
  guess is one edit away. Matching is case/whitespace/punctuation-insensitive,
  accent-folded, and tolerates simple plurals (`bananas` = `banana`).
- If the multiplayer server is unreachable, `WonderMP.join` resolves offline
  and the app drops into a solo sandbox (free/timed modes unaffected).
- If the host leaves mid-game, the new host returns everyone to the lobby to
  start a fresh game (scores from the last snapshot are shown frozen).

## Leaderboard

After an online game the host posts the winner's score to
`GET/POST ${YAEGER_API}/games/scores?game=quickdraw` with a 4s timeout and a
`localStorage` fallback (`quickdraw_local_scores_v1`), so it works fully
offline. The home board renders local scores on load (no network on page
load) and fetches the live board on **Refresh** or right after a game ends.

## Code map

| File | What it does |
|---|---|
| `index.html` | Page shell + styles (dark UI, responsive). Carries the canonical `YAEGER_API_BRIDGE`. |
| `src/words.js` | 161-word bank, 8 categories, difficulty tags, sampling. |
| `src/guess.js` | Normalization, plural tolerance, Levenshtein “close!” detection. |
| `src/scoring.js` | Guess points (500→100 over the round), drawer points, standings. |
| `src/strokes.js` | Stroke model, compact encode/decode, live batching (`StrokeBatcher`), snapshot merging, undo. |
| `src/game.js` | Pure round state machine: rotation, word choice, timer, hints, guess scoring, word-free snapshots. |
| `src/net.js` | Leaderboard API client with timeout + localStorage fallback. |
| `src/main.js` | DOM/canvas wiring, solo modes, lobby, host loop, chat. |

Pure logic modules have no DOM access and are unit-tested with `node:test`:

```bash
cd apps/quickdraw
npm test                    # node --test tests/
node --test tests/*.test.js # equivalent glob form
```

`tests/index.js` exists so `node --test tests/` (directory argument) resolves
correctly on Node ≥ 22; glob runs ignore it. 54 tests cover the word bank,
guess matching, scoring, stroke round-trips/batching/merging, the round
state machine (rotation, timer end, all-guessed early end, hint reveals,
snapshot word secrecy) and the leaderboard client's fallback behaviour.

## Accessibility & polish

Real `<button>`s everywhere, labelled inputs, `aria-pressed` tool states,
visible focus rings, `aria-live` chat/status regions, and a layout that
stacks cleanly at phone widths (360px verified).
