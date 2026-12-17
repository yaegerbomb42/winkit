# APP-QA-AUDIT — yaegerbomb42.github.io apps + hub

- **Date:** 2026-12-16 (refreshed) · **Branch:** `bot/qa-audit` · **Scope:** 9 pods under `apps/` + hub `index.html`
- **Refresh:** `origin/main` merged into the branch (`1c616919`), re-audited against the new tree. First pass was `45e95b33`.
- **Method:** read-only static audit: every relative `src`/`href`/`poster` resolved on disk, CSS `url()` refs, sha256 duplicate/size pass, secret-pattern grep over `git ls-files`, `node ops/scripts/check-bridge.mjs`, and `node tests/qa/app-audit.mjs`.
- **Rubric:** High = broken/security/user-blocking · Medium = a11y/meta/offline that affects users · Low = polish, size, duplication. **OK** = no High/Medium finding.
- **Totals:** 61,165,703 B (~61.2 MB) across 9 apps / 980 files · 30 HTML entries (29 under `apps/` + hub) · **0 High** · 30 Medium findings · 104 Low findings.

## Repeatable audit

`tests/qa/app-audit.mjs` is the zero-dependency implementation of the structural/meta/a11y/duplicate/size checks (no Chrome). From the repo root:

```bash
node tests/qa/app-audit.mjs            # summary table; exits 1 only on High findings
node tests/qa/app-audit.mjs --verbose  # list every Medium/Low finding
node tests/qa/app-audit.mjs --help     # (usage is in the file header)
```

Current output (`node tests/qa/app-audit.mjs`, exit **0**):

```text
app-audit: 10 surface(s) under /private/tmp/bot-qa (9 apps + hub)
APP              SIZE      HTML  HIGH  MED   LOW   STATUS
curaitor         767.1 KB  1     0     0     3     OK
drive            865.6 KB  2     0     9     11    ISSUES
dweebs-orig      5.87 MB   1     0     2     0     ISSUES
gamewithfam      8.49 MB   10    0     16    50    ISSUES
loop             145.4 KB  2     0     0     2     OK
puckoff          33.20 MB  2     0     0     11    OK
stickshot-orig   87.6 KB   1     0     3     2     ISSUES
winkit           10.90 MB  9     0     0     23    OK
world            849.6 KB  1     0     0     2     OK
hub              12.4 KB   1     0     0     0     OK

Summary: 6 OK, 4 ISSUES · 0 High · 30 Medium · 104 Low
Exit: PASS (no High findings)
```

Counts are findings (per file/type), not elements; `--verbose` prints the element counts and line numbers.

## Delta since the first pass

**Fixed elsewhere (or by the merged PRs):**
- **Hub** now has full metadata: description, og/twitter tags, theme-color, favicon links, `manifest.webmanifest`, `sw.js` (was: title only).
- **Puckoff**: manifest rebranded ("puckOFF", `#0a0a1a`); `favicon.ico` is now a real 14,181 B ICO (was an 856,392 B JPEG).
- **Manifests added** to curaitor, drive (file exists but is not linked), gamewithfam, loop, stickshot-orig, winkit; dweebs icon path made relative. Only drive still lacks the `<link>`.
- **Loop**: gained `manifest.webmanifest`, `sw.js`, `icon-256.png` and the canonical API bridge (it is no longer a `check-bridge` exception).
- **Stickshot-orig**: 677 KB → 87.6 KB after removing the old bundle; now has manifest, SW and icon.
- **Drive**: `apps/drive/src/main.ts` was added for `vite dev`.

**New / still open:**
- **`check-bridge` now FAILS** (it passed before; the script was expanded): 4 failures in dweebs-orig, puckoff and stickshot-orig (details below).
- **Winkit** export rebuilt: 591 files / 10.9 MB / 9 HTML entries, with two `_next/static/<buildId>/` dirs and duplicated RSC sidecars.
- Drive's dev `index.src.html` still has the root-absolute `/src/main.ts` ref (now line 326) and gained a second unlabelled input.
- Puckoff still carries 28 images >300 KB (12.9 MB) and 2 missing source maps.

## Per-app summary

Status is from `tests/qa/app-audit.mjs`; Bridge is from `ops/scripts/check-bridge.mjs`.

| App | Status | Size | HTML | Bridge | Headline |
|---|---|---|---|---|---|
| curaitor | OK | 767.1 KB | 1 | PASS | manifest now linked; theme-color/favicon/reduced-motion remain |
| drive | ISSUES | 865.6 KB | 2 | PASS | manifest unlinked; no desc/og/theme/favicon; zoom blocked; 2 unlabelled inputs; broken dev ref |
| dweebs-orig | ISSUES | 5.87 MB | 1 | **FAIL** | 6 unnamed colour-swatch buttons + unnamed canvas; bridge `mp=gap` |
| gamewithfam | ISSUES | 8.49 MB | 10 | PASS | 16 Medium findings across the 10 entries (a11y + zoom) |
| loop | OK | 145.4 KB | 2 | PASS | one 5.8 KB duplicated sidecar; watch page has no og tags |
| puckoff | OK | 33.20 MB | 2 | **FAIL** | 28 images >300 KB (12.9 MB), 2 missing source maps; bridge `mp=gap` |
| stickshot-orig | ISSUES | 87.6 KB | 1 | **FAIL** | zoom blocked, unnamed canvas/input; 2 `localhost:3790` refs |
| winkit | OK | 10.90 MB | 9 | PASS (exempt) | generic “winkit” titles, hidden file inputs, 23 Low findings |
| world | OK | 849.6 KB | 1 | PASS | only `:focus-visible` + reduced-motion gaps |
| hub (`index.html`) | OK | 12.4 KB | 1 | n/a | all metadata present; script clean |

## Structural refs

- **drive** `apps/drive/index.src.html:326` → `<script type="module" src="/src/main.ts">`. `apps/drive/src/main.ts` exists, but the ref is root-absolute, so it only resolves under `vite dev`; on Pages it targets `/src/main.ts`, which does not exist. Fix: don't stage the dev entry, or use a relative path. _(in progress elsewhere)_
- 29 of 30 HTML entries resolve every ref; all CSS `url()` refs resolve. Root-absolute refs elsewhere resolve against the repo root (e.g. stickshot-orig `/assets/wonder-mp.js`, winkit `/apps/winkit/_next/...`).

## Bridge check

`node ops/scripts/check-bridge.mjs` → **FAIL**, exit 1: `app summary: 6 pass, 0 warn, 3 fail (9 apps)` · `FAIL: 4 failure(s) (bridge drift/missing: 0, per-app: 4)`.

- **dweebs-orig** `mp=gap` — `FAIL [mp] game with no wonder-mp.js reference in apps/dweebs-orig/index.html and no WonderMP/own-server companion loaded by it`
- **puckoff** `mp=gap` — same for `apps/puckoff/index.html`
- **stickshot-orig** `mp=gap` + `localhost-prod=2` — `FAIL [localhost] localhost production URL(s) outside bridge at line(s): 464 (http://localhost:3790); 467 (http://localhost:3790/socket.io/socket.io.js)`; the refs sit in an `IS_LOCAL` branch, but the gate counts them.
- Loop now passes (`bridge=canonical`); only winkit's 9 HTML files are skipped.

Fix: load the shared wonder-mp companion in the three games, and build the localhost socket URLs behind the bridge (or exclude dev-only branches in the checker).

## High

None. `tests/qa/app-audit.mjs` exits **0**; no broken refs in shipped HTML, no live secrets, no user-blocking meta.

## Medium

1. **drive** — broken dev-entry ref (`index.src.html:326`, `/src/main.ts`). Fix: stage only built HTML or use a relative ref. _(in progress elsewhere)_
2. **drive** — `apps/drive/manifest.webmanifest` (538 B) exists but `index.html` has no `<link rel="manifest">`. Fix: add the link.
3. **drive** — no meta description on the main entry (`index.html`). Fix: add one.
4. **drive** — unnamed canvas (`index.html:273`, `index.src.html:301`), unlabelled inputs (`index.html:280,286`; `index.src.html:308,314`), zoom-blocking viewport in both files.
5. **dweebs-orig** — unnamed canvas `index.html:282`; 6 unnamed colour swatches `index.html:363` (`<button data-v="yellow" …>`), still nameless at runtime. Fix: `aria-label="Yellow colour"`.
6. **gamewithfam** — 16 Medium findings: 7 unnamed canvases (arcane-matrix:474, autonomous-souls:751, dweebs:275, star-rider:271, stickshot:326, void-warden:555,642), 7 unnamed buttons (dweebs:353 ×6, autonomous-souls:771), 10 unlabelled inputs (star-rider:307,331,332; void-warden:609,613,650; autonomous-souls:729,735,770; bro-vs-bro:660), zoom blocked in `index.html`, autonomous-souls, stairway-shootout, stickshot.
7. **stickshot-orig** — unnamed canvas `index.html:325`, unlabelled input `index.html:351`, zoom-blocking viewport.
8. **gamewithfam** — runtime CDN dependencies with no local fallback: three.js + socket.io from cdnjs/cdn.socket.io in `games/bro-vs-bro.html:599-600`; three.js + cannon.js + `fam.147…sslip.io` socket.io in `games/stairway-shootout.html:494-496`; `esm.sh/matter-js` in autonomous-souls.
9. **Bridge gate** — the 4 `check-bridge` failures above (mp gap ×3, localhost refs ×2). Fix the apps or the checker's dev-branch rule.
10. **drive** — no Open Graph tags, theme-color or favicon link on `index.html` (og/theme/favicon also absent on most nested entries; kept Low there).

## Low

- **Meta gaps (per entry):** og tags exist only in curaitor, gamewithfam, puckoff and the hub; theme-color and favicon links are missing from curaitor, drive, stickshot-orig (hub now has both).
- **Motion/focus CSS:** `prefers-reduced-motion` absent in 18 app entries; `:focus-visible` absent in 18 (13 have no `:focus` at all, 5 have `:focus` only). Hub CSS has both.
- **Missing source maps (3):** puckoff `static/css/main.f0f670cd.css` → `main.f0f670cd.css.map` and `static/js/main.34875941.js` → `main.34875941.js.map` (both also listed in `asset-manifest.json`); gamewithfam `games/dweebs/assets/index-DtufL2O6.js` → `index-DtufL2O6.js.map`.
- **Size:** puckoff 33.20 MB with 28 images >300 KB totalling 12,886,911 B (e.g. `icons/_unused/mamba_gold.png` 988,500 B, `images/lobby_background.png` 968,407 B, `images/logo.png` 856,392 B). gamewithfam `bg-neon.png` 647,338 B is unreferenced.
- **Duplicates:** puckoff 11 identical puck PNGs (5,717 B each); loop `watch/__next._full.txt` == `watch/index.txt` (5,833 B); winkit 8 groups (e.g. `404.html` == `_not-found.html` 8,634 B, duplicate build-id manifests).
- **Winkit titles:** `index.html` and the 404 directory shells are titled “winkit” (lowercase, no page context); the flat `404.html`/`_not-found.html` do have “404: This page could not be found.”.
- **Winkit hidden inputs:** 2 `<input type="file" hidden>` without labels (programmatic pickers).
- **Offline:** service workers now exist for loop, stickshot-orig, world, dweebs-orig, gamewithfam/games/dweebs and the hub; curaitor, drive, puckoff and winkit still have no page-level offline fallback.

## Passed / notes

- **Secrets:** no live credentials. The 16 pattern hits in `apps/winkit` are fixtures/variable reads, e.g. `tests/chronos-timeline.test.mjs:13` `sk-ant…`, `tests/secrets.test.mjs:75` `ghp_ab…`, `tests/connectors-proxy.test.mjs:9` `xoxb-f…`, `src/app/api/providers/probe/route.ts:31` `apiKey…` (= `getProfileSecret(p)`). No `.env`, `*.pem` or `*.key` is tracked.
- **Titles:** every HTML entry has a non-empty `<title>`; no framework placeholder titles. The puckoff manifest placeholder was fixed.
- **Favicons:** every linked icon now matches its extension (puckoff JPEG-in-.ico is fixed).
- **Manifests:** all 9 apps now have one; names are real except none (the old “Create React App Sample” is gone).

## Could not check

- Live network/API behaviour against `147-224-158-118.sslip.io` (no credentials, read-only task).
- WebGL gameplay/audio and console/runtime exceptions (the repeatable script is disk-only; the earlier headless-Chrome smoke was not re-run after the merge).
- Service-worker offline behaviour and deployment state (nothing pushed or deployed).

## Top 10 fixes by impact

1. **Puckoff weight:** compress the 28 oversized images (12.9 MB of 33.2 MB) to WebP/AVIF and drop `icons/_unused/`. _(in progress elsewhere)_
2. **Bridge gate:** fix the 4 `check-bridge` failures (wonder-mp companion in dweebs-orig/puckoff/stickshot-orig; localhost:3790 refs at stickshot-orig:464,467).
3. **Control labels:** name the 13 icon/swatch buttons and label the 12 visible inputs.
4. **Canvas names:** add `role="img"` + `aria-label` (or fallback text) to the 11 unnamed canvases.
5. **Zoom:** remove `user-scalable=no` / `maximum-scale=1` from the 7 affected HTML files.
6. **Drive head:** link the existing manifest, add description/og/theme-color/favicon, drop the zoom lock, label the 2 inputs, fix the dev ref.
7. **Gamewithfam a11y:** close the 16 Medium findings across its 10 entries, then vendor the CDN libs.
8. **Source maps:** ship the 3 missing maps or strip the `sourceMappingURL`/asset-manifest entries.
9. **Motion/focus CSS:** add `prefers-reduced-motion` and `:focus-visible` rules (18 entries each).
10. **Winkit polish:** give the pages real titles, label the hidden file inputs, and prune the duplicated export sidecars/build-id dir.
