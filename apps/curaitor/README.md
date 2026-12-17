# Pulse — Your Personal Feed Curator (`apps/curaitor`)

A prebuilt Lovable/Vite React export: `index.html` loads a minified bundle
(`assets/index-*.js`, ~460 KB) and stylesheet. There is no React source in
this repo and the bundle/CSS must not be hand-edited. Everything new lives in
the **Pulse Plus** progressive-enhancement layer under `plus/`, which works
on top of the DOM the bundle renders.

**The app:** an onboarding screen asks you to pick at least 3 interest
domains ("Start my feed"), then renders a feed of curated cards (15 built-in
items across AI, film, food, gaming, style, music…). Each card (`<article>`)
shows a title, summary, source/domain, confidence tag, tags and a
"why you" line; clicking a card opens a detail modal.

**Deployment quirk:** the bundle's `BrowserRouter` only has a `/` route and
its images use root-absolute `/assets/…` paths, so under `/apps/curaitor/`
it would render its 404 page. `index.html` therefore contains a small inline
script (before the bundle) that strips the mount prefix, pins relative URLs
with a `<base>` element, and lets `plus/main.js` restore the real URL after
the router has matched (a `popstate` guard in the same inline script keeps
back/forward navigation from flashing the 404 route). Plus also rewrites
`/assets/…` image srcs to the correct mount. This produces no console
errors and never touches the bundle.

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

## Run locally

From the repo root:

```bash
python3 -m http.server 8000
# open http://127.0.0.1:8000/apps/curaitor/
```

## Test

```bash
cd apps/curaitor
node --check plus/core.js
node --check plus/main.js
npm test            # node --test "tests/**/*.test.js" (glob form: Node 22's
                    # test runner no longer accepts a bare directory path)
```

`tests/core.test.js` covers fuzzy scoring, preset filtering, the saved-item
store (in-memory storage shim, including a throwing-storage fallback),
export/import, and share-hash round trips. `tests/static.test.js` checks
based on the real files that `index.html` carries the canonical
`YAEGER_API_BRIDGE` exactly once (byte-identical to `apps/drive/index.html`),
has no `lovable.dev` leftovers, references only files that exist, and that
the plus script loads after the bundle.
