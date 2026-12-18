# Curaitor — Pulse

Live: https://yaegerbomb42.github.io/apps/curaitor/ · Hub pod: `curaitor`

Personal feed curator. No account. Pick interests and Pulse ranks public
stories to them: live items come from Hacker News (Algolia), DEV, and
Wikipedia, and starter cards still render if those fail. Bookmarks stay in
`localStorage`.

- `?board=` is a URL-encoded collection (bookmarks, or the current top of
  the feed) — "Copy board link" shares it.
- Share room uses `../../assets/wonder-mp.js` (WonderMP) with game key
  `curaitor`; board snapshots sync to the room. If the VPS is down, the
  feed stays solo.

## Layout

| Path | What it is |
|---|---|
| `index.html` | Staged shell: canonical YAEGER_API_BRIDGE + Pulse meta/OG/manifest + staged bundle + enhancement layers (below) |
| `source/` | The app source (TypeScript + Vite). `source/index.html` carries the shell meta; `source/bridge.html` is the canonical bridge the Vite plugin injects |
| `assets/index-DJz2UR8G.js` / `assets/index-B1tlBk-K.css` | Staged build output from `source/` (relative base `./`) |
| `assets/movies-hero-DJcKT5-k.jpg` | og:image / twitter:image hero, kept across rebuilds by `source/scripts/stage.mjs` |
| `pulse-enhance.js` | Additive AI enhancement layer (below) — never touches the bundle internals |
| `plus/` | Pulse Plus layer (below): search palette, presets, saved drawer, share hash |
| `manifest.webmanifest` | PWA manifest |
| `test/smoke.mjs` | Static + unit smoke (no browser): run `node apps/curaitor/test/smoke.mjs` |
| `tests/` | Pulse Plus + shell static tests: `cd apps/curaitor && npm test` |

## Build

```bash
cd apps/curaitor/source
npm install
npm test          # vitest: rank + state
npm run build     # typecheck + Vite + stage into apps/curaitor/
```

`npm run build` copies the built `index.html` plus `assets/` here via
`source/scripts/stage.mjs`, which also re-injects the `pulse-enhance.js`
and `plus/main.js` tags (they live outside `source/`) and preserves the
og:image hero. The staged page keeps `<!-- YAEGER_API_BRIDGE -->` exactly
once. Do not hand-edit the staged bundle; edit `source/` and rebuild.

## Source recovery (history)

This app was a minified Lovable export with no source in the repo; the
shell was de-Lovabled, the subpath-404 router defect was patched in the
bundle, and `pulse-enhance.js` + `plus/` were layered on top. The
`source/` rebuild supersedes that prebuilt bundle (retired
`assets/index-jgoX-sza.js`, its CSS, and its item hero images are gone);
the enhancement layers were kept because they wrap the rendered
`<article>` cards and still apply to the rebuilt feed.

## AI curation: `pulse-enhance.js`

Exposes `window.PulseAPI = { health(), enhance(interests), buildPrompt(), apiBase }`:

- `health()` probes `https://147-224-158-118.sslip.io/api/health` (read-only).
  The bridge's own **offline fallback answers `/api/health` with
  `service:"offline-fallback"`** when the net/API is down, and the health
  payload reports `litellm:false` when the LLM backend is down even if the
  API is up. The pill is honest about both: `AI live` only when
  `litellm:true`, otherwise `AI backend unavailable` / `offline`.
- `enhance(interests)` POSTs `{messages:[...]}` to `/api/llm/chat` (the
  gateway route used by other pods) and reads `{content}`. It is triggered
  only by the optional "✨ AI briefing" button (interests are read
  best-effort from the selected onboarding chips). Hard timeout (20s),
  and the bridge's fabricated "Offline fallback active…" reply is treated
  as unavailable, never shown as a briefing.
- The feed itself is **never** modified by this layer.
- Accessibility: aria labels on icon-only controls, alt="" on decorative
  images, focus-visible outlines, reduced-motion support.

Dependency note: `/api/llm/chat` was 500ing (`fetch failed`) while the
`yaeger-litellm` container crash-looped on the VPS (unreadable
`/app/config.yaml` bind mount). Fixed 2026-12-16 in the ops lane
(`chmod 644`; see `ops/services.json`) — verified 200 `{content}` after.
Pulse still degrades gracefully whenever the backend is down.

## Tests

```bash
node apps/curaitor/test/smoke.mjs            # branding, refs, rebuilt-bundle shell, PulseAPI behavior
cd apps/curaitor && npm test                 # plus core + static shell tests
cd apps/curaitor/source && npm test          # vitest rank/state (needs npm install)
node ops/scripts/check-bridge.mjs            # bridge canonical-hash check
```

## Pulse Plus layer (`plus/`)

| File | What it is |
|---|---|
| `plus/core.js` | Pure, DOM-free logic: fuzzy scoring, presets, saved-item store, JSON/Markdown export & import parsing, share-hash encode/decode, route/asset path helpers. |
| `plus/main.js` | DOM wiring only. Observes the rendered feed with a `MutationObserver`, injects controls, and is wrapped so it can never throw into the host app. All styling is scoped under `.pulse-plus-`. |

Features:

- **Instant search / command palette** — press `/` or `Ctrl/Cmd+K`. Fuzzy
  matches (substring + subsequence, every word must match) filter the visible
  cards live, highlight matches, and scroll to the first hit. `↑`/`↓` +
  `Enter` jump to a result; `Esc` closes.
- **Curated presets** — chips for All, Tech & AI, Games, Film & TV, Food,
  Style, and Music & Art filter cards by domain + keyword sets.
- **Saved items** — a Save button on every card, persisted in
  `localStorage` (`pulse-plus-saved-v1`), with a Saved drawer offering:
  export to JSON, export to Markdown, import from a JSON file, two-step
  *Clear all*, and a copyable **share link** (`#pulse=<base64url>` state that
  restores the preset and saved items on load).
- **Keyboard shortcuts** — `?` opens the help overlay, `j`/`k` move between
  cards, `s` saves/unsaves the focused card.
- **Mobile** — under 640 px the palette/drawer/help become bottom sheets and
  the control deck stays thumb-reachable at the bottom of the screen.

Accessibility: real `<button>`s everywhere, labelled dialogs
(`role="dialog"`, `aria-modal`), `aria-pressed` toggle state, visible
`:focus-visible` rings, and an `aria-live` status line.

### Pulse Plus tests

```bash
cd apps/curaitor
node --check plus/core.js
node --check plus/main.js
npm test            # node --test "tests/**/*.test.js"
```

`tests/core.test.js` covers fuzzy scoring, preset filtering, the saved-item
store (in-memory storage shim, including a throwing-storage fallback),
export/import, and share-hash round trips. `tests/static.test.js` checks on
the real files that `index.html` carries the canonical `YAEGER_API_BRIDGE`
exactly once (byte-identical to `apps/drive/index.html`), has no
`lovable.dev` leftovers, references only files that exist, and that the plus
script loads after the bundle.

## Deploy

Push `main` so GitHub Pages serves `apps/curaitor/`. Do not deploy the VPS
for this app.
