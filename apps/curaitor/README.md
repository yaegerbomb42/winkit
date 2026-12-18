# Curaitor — Pulse

Live: https://yaegerbomb42.github.io/apps/curaitor/ · Hub pod: `curaitor`

"Your taste engine": pick domains on the onboarding screen and the feed
curates content per domain with context, confidence and a rabbit hole.
12 bundled picks across film/food/tech/games/events/etc.

## Layout

| Path | What it is |
|---|---|
| `index.html` | Shell: YAEGER_API_BRIDGE + Pulse meta + pre-boot path normalization |
| `assets/index-jgoX-sza.js` (452K) | The app bundle (React + router + feed). **No source in this repo** — it is a Lovable-generated Vite export; see below. |
| `assets/index-i9e5gDez.css` | Tailwind build |
| `assets/*.jpg` | Hero images used by bundle items and the og:image |
| `pulse-enhance.js` | Additive enhancement layer (below) — never touches the bundle internals |
| `test/smoke.mjs` | Static + unit smoke (no browser): run `node apps/curaitor/test/smoke.mjs` |

## Source recovery

This is a minified Lovable export (`og:title` was literally "Lovable App").
There is no source in the repo, and a decompile is not recommended. What we
did instead:

- Cleaned all Lovable artifacts from the shell (og/twitter/author meta, dead
  `placeholder.svg`) and pointed og:image at a real hero asset.
- Fixed real defects surgically, each with a unique exact-string match and a
  smoke-test guard:
  - **Subpath 404**: the router only had a `/` route, so `/apps/curaitor/`
    (and the hub iframe's `index.html`) rendered "404 Page not found".
    The router now gets `basename` derived from `location.pathname`, the
    404 page's "Return to Home" link respects the subpath, and
    `/index.html` normalizes to `/` before the bundle boots.
- Recovering the actual React source from the owner remains the long-term
  fix; everything added here is designed to survive a rebuild (delete
  `pulse-enhance.js` + its `<script>` tag when the real source lands).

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
- The bundled feed itself is fully offline and is **never** modified by
  this layer.
- Accessibility: aria labels on icon-only controls, alt="" on decorative
  images, focus-visible outlines, reduced-motion support.

Dependency note: `/api/llm/chat` was 500ing (`fetch failed`) while the
`yaeger-litellm` container crash-looped on the VPS (unreadable
`/app/config.yaml` bind mount). Fixed 2026-12-16 in the ops lane
(`chmod 644`; see `ops/services.json`) — verified 200 `{content}` after.
Pulse still degrades gracefully whenever the backend is down.

## Tests

```bash
node apps/curaitor/test/smoke.mjs            # 22 checks: branding, refs, router patch, PulseAPI behavior
node ops/scripts/check-bridge.mjs            # bridge canonical-hash check
```

Browser QA (agent-browser): onboarding → pick 3 domains → feed renders 12
picks → AI briefing button shows the graceful unavailable message while
litellm is down → no console errors.

## Pulse Plus layer (`plus/`)

| File | What it is |
|---|---|
| `plus/core.js` | Pure, DOM-free logic: fuzzy scoring, presets, saved-item store, JSON/Markdown export & import parsing, share-hash encode/decode, route/asset path helpers. |
| `plus/main.js` | DOM wiring only. Observes the React-rendered feed with a `MutationObserver`, injects controls, and is wrapped so it can never throw into the host app. All styling is scoped under `.pulse-plus-`. |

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
