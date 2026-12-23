# UX / visual-system parity (clean-room)

Audit date: 2026-12-23. Method: headless Chromium (Playwright) reading computed styles and screenshots of **public** pages; Winkit measured on live `https://winkit.live` (before) and a local static serve of this branch (after).
Legal boundary: observed colours, sizes, radii, layout proportions and motion timings are facts and are recorded below. No logos, icons, illustrations, copy or pixel-identical trade dress were copied. See `docs/COMPETITOR-PARITY.md` §0.

## 1. What was and was not observable

- **Observed (public marketing/docs pages, desktop 1440 wide, 2026-12-23):** Manus, Devin (site + docs), AutoGPT. Script reads `getComputedStyle` on body, first `h1`, first `p`, and the first visible filled buttons.
- **Blocked:** OpenAI (dots page) and xAI (Grok) pages returned a Cloudflare interstitial to headless Chrome. We did not try to bypass it. Their *behavioral* UX is covered from OpenAI help pages in `COMPETITOR-PARITY.md`; no colours are claimed for them.
- **Not observed:** Meta Muse (no verified first-party URL fetched), Skydive. No colours claimed.
- **Caveat that matters:** these are marketing/docs surfaces, not the logged-in agent UIs (task view, composer, trajectory). Layout proportions for the logged-in views below come from public help-page descriptions only (secondary where marked) and are directional, not measured.

## 2. Observed visual values

Transparent root backgrounds (computed `rgba(0,0,0,0)`) render as the browser default white; they are listed as `white (transparent root)`.

| Product (page) | Background | Body text | Heading | Accent / primary button | Radius | Type | Source |
|---|---|---|---|---|---|---|---|
| Manus (manus.im) | `#ffffff` | `#1a1a1a` | `#1a1a1a`, 36px/400, serif display face | black `#000000` button | 12px | system sans body 16px | https://manus.im |
| Devin (devin.ai) | white (transparent root) | `#191919` at 56% alpha for paragraphs | `#191919`, 36px/400 | black `#000000` pill with `#ffffff` text, 42px tall, fully rounded | full pill | custom grotesque, 16px body | https://devin.ai |
| Devin docs | `#fcfcfc` controls on white | `#181a1e` | `#181a1e`, 36px/600 | muted control text `#717377` | 12px controls, 36px tall | Inter | https://docs.devin.ai |
| AutoGPT (agpt.co) | white (transparent root) | `#3e3e43` 15px | `#171925`, ~80px/500 | purple `#6c2edf` with `#fefefe` text | ~4px | Geist | https://agpt.co |
| Winkit (winkit.live, before) | `#0a0a09` | `#f5f1e8` | `#f5f1e8` + amber `#ffc43d` emphasis | amber `#ffc43d`, dark ink `#171204` | 17px composer | system sans 16px | `index.html:42-44`, `assets/studio.css:348` |

Reading across: every competitor marketing surface above is **light, near-black text, one accent, 12px-ish radius, ~36px h1**. Winkit is the only dark, warm-amber system in the set — a defensible differentiator for an overnight tool (screen at night), so we keep it; we borrow structure, not palette.

## 3. Component patterns worth rebuilding as our own

From public help pages (see `COMPETITOR-PARITY.md` §2 for sources; secondary where marked there):

| Pattern | Seen in | Winkit today | Decision |
|---|---|---|---|
| Task card with plain status (running / needs you / done) | Dots "Activity", Manus task list, AutoGPT "Agents" | `History` button + run list in `assets/studio.js` | Keep; add the three plain statuses to the chip set (§4) |
| Step row with tool + outcome | Devin session timeline, Manus task records | `#home-plan` list `assets/studio.js:78` | Keep; one line per step, outcome icon + words, never colour alone |
| Approval card with scoped options (this once / this task / always) | Dots, Muse (secondary) | Telegram keyboard `daemon/channels/telegram.mjs:9`; in-app approval UI exists in `src/lib/hitl.ts` | Add the "this once / this run" scope wording; expiry text ("waits 30 min, then pauses run") |
| Split view: chat + live computer with Take over / Return control | Dots, Muse (secondary), Skydive (secondary) | `.run-shell` two-column grid `index.html:305` (`minmax(0,1fr) minmax(420px,1.15fr)`), collapses at 900px `:311` | Keep proportions: output ~46% / computer ~54% at 1440; computer slot first on mobile |
| Deliverable card (file, open/download, "verified" mark) | Manus, Muse (secondary) | receipt `src/lib/runReceipt.ts:18` | Keep; label must read Verified / Not verified / Could not finish (plain language, §6) |
| Plan shown before run, editable | Manus Plan Mode (secondary) | none | Build later (COMPETITOR-PARITY #6) |

## 4. Winkit's own token set (proposal) and token diff

Contrast was computed (WCAG 2.x relative luminance) for the current values:

| Token | Value | On `#0a0a09` | On panel `#121110` | Verdict |
|---|---|---|---|---|
| ink | `#f5f1e8` | 17.57 | 16.73 | AAA |
| muted | `#a8a29a` | 7.83 | 7.45 | AAA |
| dim | `#8a857c` | 5.40 | 5.14 | AA (not for small text under 12px) |
| amber | `#ffc43d` | 12.46 | 11.87 | AAA |
| amber-ink on amber | `#171204` on `#ffc43d` | 11.75 | | AAA |
| ok (`--wk-ok`) | `#7fb069` | 7.84 | 7.47 | AAA |
| err (`--wk-err`) | `#e08a7a` | 7.63 | 7.26 | AAA |

Findings that drive the diff:

1. **Two token families exist.** `index.html:42-44` defines `--bg --surface --ink --muted --amber --line --green --danger`; `assets/studio.css:348` defines `--wk-*`. Error colour differs between them (`#ff8a80` vs `#e08a7a`). `--green` actually holds amber `#ffc43d` (`index.html:43`), a naming trap.
2. **Hairline differs in kind**: `--line:#2a2825` (opaque) vs `--wk-hairline:#f5f1e81a` (alpha).
3. **Spacing:** the starter-task label sat flush against the composer (measured 0px gap at both widths).

Proposed single token set (names are ours; values are the audited existing ones, so no visual re-skin):

| New token | Value | Replaces |
|---|---|---|
| `--wk-bg` | `#0a0a09` | `--bg`, `--wk-bg` |
| `--wk-panel` / `--wk-panel-2` | `#121110` / `#171614` | `--surface`, `--wk-panel(-2)` |
| `--wk-ink` / `--wk-muted` / `--wk-dim` | `#f5f1e8` / `#a8a29a` / `#8a857c` | `--ink`, `--muted`, `--wk-*` |
| `--wk-accent` / `--wk-accent-ink` | `#ffc43d` / `#171204` | `--amber`, `--green`, `--wk-amber` |
| `--wk-ok` / `--wk-warn` / `--wk-err` | `#7fb069` / `#ffc43d` / `#e08a7a` | `--danger` (merged into err) |
| `--wk-hairline` / `--wk-hairline-strong` | `#f5f1e81a` / `#f5f1e82e` | `--line` |
| radius | 8 / 12 / 17px (chip / card / composer) | `--radius:17px` |
| spacing (4px grid) | 4, 8, 12, 16, 24, 40 | ad hoc |
| motion | 150ms hover, 300ms progress, 500ms fade; all off under `prefers-reduced-motion` | `index.html:62,174,206` |

**Applied in this PR (small, verified):**
- `assets/studio.css` end: starter-label spacing 16px above / 8px below, colour `--wk-muted`. Measured gap **0px → 16px** at 1440 and 390.
- `assets/migration.js:165`: onboarding hint no longer shows `Trajectory, checkpoints, proof — or UNCERTAIN` on first paint; now plain words.
- `tests/ux-parity-guard.test.mjs`: new guard (§6).

**Proposed, not applied (needs James approval; separate PR):** collapse the two token families into the table above; rename `--green` to `--wk-accent`; merge the two error reds.

## 5. Before / after, winkit.live first paint

Screenshots in `docs/ux-screenshots/` (taken with the once-per-session splash suppressed via `sessionStorage["winkit.winked"]`):

| View | Before (live) | After (this branch, local) |
|---|---|---|
| 1440 x 900 first paint | `before-first-paint-1440.png` | `after-first-paint-1440.png` |
| 390 x 844 first paint | `before-first-paint-390.png` | `after-first-paint-390.png` |
| Connect dialog 1440 | `before-connect-1440.png` (click did not open a dialog in the headless run — see §7) | n/a |

**Run view (1440 and 390) was NOT captured.** Reaching it needs a connected model and a real key (`docs/PRODUCT-GAPS.md` #1), which this audit did not have. The run-view layout numbers in §3 come from CSS (`index.html:305,311`), not a screenshot. This part of the "done when" is open.

Measured (Playwright, 2026-12-23):

| Metric | 1440 | 390 |
|---|---|---|
| Page height | 4,879 px | 5,884 px (5,812 after) |
| Horizontal overflow | none (scrollWidth 1440) | none (390) |
| Visible interactive controls in first viewport | 34 | 23 |
| Controls under 40px in first viewport | 4 | 0 |
| Composer textarea | x297 y389, 846x82 | x27 y399, 336x77 |
| Starter label to composer gap | 0 → 16 px | 0 → 16 px |

Other first-paint observations (not changed):
- A full-screen ASCII "wink" splash plays once per session: 2.6 s (0.6 s with reduced motion) plus a 0.5 s fade, skippable by click or any key (`assets/wink-splash.js:18,33,38`). A stranger waits ~3 s before seeing the task bar. Recommend: skip entirely for first-ever visit until a task has run once (decision for James; it is a brand moment).
- "Connect a model" appears twice in the first viewport (composer button and the Start-in-60-seconds card CTA). Both are the same action, so not a conflict, but the composer button is disabled-looking grey on the dark panel.
- At 390 the page is 5,884 px tall (about seven screens); the onboarding card pushes the starter chips below the first screen.

## 6. Click / decision counts, stranger → connected → first task

These are a **walkthrough count from the first-paint DOM, not a timed stranger test** (the 5-stranger test is still not run — `README.md` proof table).

| Step | Action | Decisions |
|---|---|---|
| 1 | Click "Connect a model" (composer or card) | choose to connect |
| 2 | Choose provider type (Free keys / Local Ollama / Paid key / Claude subscription — four tabs visible in the DOM) | 1 of 4 |
| 3 | Choose provider, paste key | 2 |
| 4 | Confirm (live key check) | 1 |
| 5 | Click or type task (starter chips fill the box) | 1 |
| 6 | Press Start (deadline default "1 hour" already set) | 1 |

**6 actions, about 7 decisions** minimum with a key in hand. Target for the next UX PR: **4 actions** by (a) defaulting to the free-key tab and (b) letting a pasted key auto-detect its provider (the code already has `tests/connect-input-normalize.test.mjs`; wire detection to skip step 3's provider choice). Acceptance: scripted Playwright walkthrough with a stub provider endpoint completes in ≤4 clicks.

## 7. Guard tests (label / plain-language rules)

Existing guards (still pass on this branch): `tests/human-usability.test.mjs`, `tests/first-paint-density.test.mjs`, `tests/mobile-onboarding.test.mjs`, `tests/premium-ui.test.mjs`, `tests/home-polish-lane-b.test.mjs`.

New: `tests/ux-parity-guard.test.mjs` asserts
1. no onboarding hint in `assets/migration.js` uses insider words (UNCERTAIN, trajectory, checkpoint, context, MCP) — the old hint failed this;
2. starter-label spacing rule present;
3. contrast of the audited tokens (ink/muted/dim/amber/err on bg and panel) meets 7:1 for ink and amber, 4.5:1 for the rest;
4. the five core tokens still equal the audited values (drift = test failure, forcing a conscious update).

Honest gap: the existing human-usability guard bans "UNCERTAIN" in the hero but the onboarding card (a sibling element in the same viewport) used it until this PR — guard coverage was by string list, not by viewport. The new guard checks the hint source list instead.

## 8. Status vs "DONE WHEN"

| Item | Status |
|---|---|
| `docs/UX-PARITY.md` | done (this file) |
| Token diff | partial: spacing + copy applied; full consolidation proposed, awaiting approval |
| Screenshots 1440/390 first paint, before/after | done |
| Run-view screenshots | **not done** (needs a connected real-key run) |
| Click counts | walkthrough counts only; timed stranger test not run |
| Guard tests pass | pass locally (`node tests/ux-parity-guard.test.mjs` and the five existing guards) |
| CI green / live verified | **not claimed**: branch not pushed or merged from this environment; live site still serves the old CSS/copy |
