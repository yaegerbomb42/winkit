# ⚡ Word Blitz

A fast, tactile 4×4 word-grid duel (Boggle-like): trace paths of adjacent
letters — diagonals allowed, each tile used at most once per word, minimum
3 letters, and the **Qu** tile counts as two letters — against the clock,
an AI opponent, the daily board, or friends online.

## Rules & scoring

- Round length: **90 seconds**.
- Classic scoring: 3–4 letters = 1 · 5 = 2 · 6 = 3 · 7 = 5 · 8+ = 11
  (letter count, so *queen* = 2 even though it traces 4 tiles).
- Consecutive valid finds build a 🔥 streak flair (cosmetic only).
- Duel rule (toggle): in vs-AI and online rounds, a word found by more
  than one player scores 0 for everyone when “shared words cancel” is on.
- At the horn, every word hiding on the board is revealed, badged by who
  found it (you / AI / rivals / shared / missed).

## Controls

- **Drag** across tiles to trace a word; dragging back onto the previous
  tile backtracks. Releasing after a drag submits.
- **Tap** tiles in sequence, then **✓ Submit path** (or `Enter`).
- **Type** a word in the input and press `Enter` — validated as a real
  dictionary word *and* as a traceable path on this board.
- `Esc` clears · `Backspace` edits the typed word · `M` toggles sound
  (when not typing) · tiles are real buttons, fully keyboard friendly.

Feedback distinguishes: valid (+points), duplicate, too short,
not-a-word, and “a word, but not on this board”.

## Modes

- **Solo blitz** — chase your own score; submits to the leaderboard.
- **vs AI** — Easy (3–4 letters, sparse), Normal (≤6), Hard (≤8, eager).
  The AI plan is derived from the solver with a seeded RNG, so the same
  board + seed always produces the same AI performance; harder
  difficulties are exact supersets of easier ones for a given seed.
- **Daily board** — seeded from the UTC date; identical for everyone
  that day. Your best daily score is kept on this device.
- **Play online (2–6 players)** — via WonderMP: the host creates a room,
  shares the invite link, presses start; the host broadcasts a seed
  (`mp.setState`) and everyone generates the same board and races.
  Found words are relayed (`mp.send`), scores are live, and the final
  reveal uses unique-word (shared-cancel) scoring. If the server is
  unreachable you simply keep playing solo. `?room=CODE` links auto-join.

## Extras

- **Leaderboard** (`word-blitz`): posts your score/mode/seed to
  yaeger-api with a 4 s timeout; a localStorage mirror keeps a top-10
  board working fully offline.
- **WonderID**: guarded init; achievements (`first-word`, `long-word`,
  `beat-hard-ai`, `daily-player`, `online-win`), settings (name,
  difficulty, mute, duel toggle) mirrored offline-first, profile pill.
- **Audio**: Web Audio SFX — rising tick while tracing, valid/invalid,
  timer warnings, round fanfare. Mute persists (button or `M`).
- Dark, responsive UI: big touch tiles at 360 px, comfortable on desktop.

## Architecture

| File | Role |
|---|---|
| `index.html` | The only HTML file; canonical YAEGER_API_BRIDGE, WonderMP/WonderID scripts, styles, markup |
| `src/dictionary.js` | 2,500+ common words (3–8 letters) as compact chunks → `Set` + prefix set for pruning |
| `src/rng.js` | Seeded mulberry32 RNG, string hashing, UTC daily seed |
| `src/grid.js` | Weighted dice-like generation guaranteeing ≥25 words (retry + word-embedding fallback), adjacency & path validation |
| `src/solver.js` | Prefix-pruned DFS finding every word + a path per word; typed-word path finder (handles Qu) |
| `src/scoring.js` | Classic points table; per-player scoring with shared-word cancellation |
| `src/ai.js` | Deterministic AI plans (length cutoff + find fraction + schedule) per difficulty |
| `src/audio.js` | Lazy Web Audio SFX, safe no-op without a browser |
| `src/main.js` | DOM wiring: pointer/tap/keyboard input, timer, AI playback, daily, online sync, leaderboard, WonderID |

Pure logic modules never touch the DOM; only `main.js` does.

## Run & test

Serve the repo root statically and open `/apps/word-blitz/`:

```bash
python3 -m http.server 8000   # then visit http://127.0.0.1:8000/apps/word-blitz/
```

Tests (Node 22, zero dependencies):

```bash
cd apps/word-blitz && node --test tests/*.test.js
node --check src/*.js tests/*.test.js
```

Bridge gate (from repo root): `node ops/scripts/check-bridge.mjs --bridge-only` must print PASS.
