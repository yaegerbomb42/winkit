# UI smoke harness — findings (BUILDER-125)

`sprint/125-uismoke.mjs` boots the four sibling servers as subprocesses on ephemeral
ports against temp fixtures, drives headless Chrome over CDP (built-in
`fetch`/`WebSocket`, no puppeteer), and asserts rendered DOM per surface.
Exit 1 iff any assertion FAILs; `--json` emits the machine-readable report.

```sh
node sprint/125-uismoke.mjs              # table + exit code (0 = all pass)
node sprint/125-uismoke.mjs --json       # structured report
node sprint/125-uismoke.mjs --keep-temp  # retain screenshots/fixtures for inspection
node --test sprint/125-uismoke.test.mjs  # harness units (8, no browser needed)
```

Browser discovery probes, in order: `$CHROME_PATH`, `$GOOGLE_CHROME_BIN`,
`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`, `/usr/bin/google-chrome`,
`google-chrome-stable`, `chromium`, `chromium-browser`. If none exists the harness
falls back to fetch-level text assertions (`stripHtmlToText`) and labels every such
row `SKIP-BROWSER` — stated plainly, never silently downgraded.

## Real run (this session)

- **Browser level: CDP** via `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`
  (first probe hit), launched headless with a temp profile; **30/30 assertions PASS, exit 0**, wall time ~7s.
- Console/page errors: **0 exceptions and 0 console errors on every surface**
  (one tolerated `favicon.ico` 404 per navigation, counted separately and documented —
  non-favicon 404s would FAIL).

| Surface | Assertions | Result | Evidence |
|---|---|---|---|
| `portal#stores` (99, fixture home) | KPI tiles (1 state-home store), **WARN** no-backups verdict, secret absent from page, clean console | PASS ×4 | `skStores=1 rows=1, verdict=WARN` |
| `portal#journals` (99, fixture runs) | KPIs match live `/api/stats` | PASS ×2 | DOM `1/8/$0.25` == API `1/8/0.25` |
| `portal#daemon` (99 → closed port) | DOWN badge honest when daemon absent | PASS ×2 | `unreachable — daemon unreachable (ECONNREFUSED)` |
| `portal#tail` (99, fixture) | LIVE pill, frames render, pause→resume, tab-switch cleanup | PASS ×3 | rows `8→9` on append, pause/resume pills, server tail counts back to `{"subscribers":0,"watchers":0}` after leaving the tab |
| `portal#daemon-live` (99 → temp daemon) | LIVE badge + checks table | PASS ×2 | check rows rendered |
| `stores80` (80 server, fixture home) | Renders state-home store + verdict/risk section; secret absent | PASS ×3 | Page shows `WARN — NO-BACKUPS-EXIST`, `State home (live)` row, risk section `No unencrypted credential-bearing stores. ✓` |
| `journals92` (92 server, fixture runs) | KPIs match fixture | PASS ×2 | `kpi=1/9/$0.25` (9 frames incl. the append made during the portal-tail step) |
| `tail103` (103 server, fixture runs) | LIVE pill + replayed frames | PASS ×2 | rows=9 |
| `portal#real-readonly` (**real `~/.winkit`, read-only**) | Real KPIs match live `/api/stats`; SIGTERM prompt; **journal file hash unchanged** | PASS ×4 | DOM `24/325/$2.39` == API; newest journal `9a7975ac0384bb21:12464` before == after |
| `teardown:*` (all 6 booted servers) | SIGTERM prompt exit (103-hang class guard) | PASS ×6 | exit 0 in ~1–2 ms each |

Screenshots (temp dir, removed after the run unless `--keep-temp`; sizes reported
before removal, images not embedded here): `portal-stores.png` 139,732 ·
`portal-journals.png` 142,635 · `portal-tail.png` 143,716 · `stores80.png` 111,807 ·
`journals92.png` 141,064 · `tail103.png` 83,799 · `portal-real.png` 123,780 bytes.

## Bugs the harness caught in itself (fixed during bring-up)

1. **Screenshot CDP nesting** — `Page.captureScreenshot` result accessed one level too
   deep → 0-byte shots. Fixed to `res.data`; shots are now 84–144 KB real PNGs.
2. **80-page assertion race** — the first harness version waited only for the page
   header (`…store(s) inventoried`) and asserted before the table row rendered;
   second version waited for the raw kind string `state-home`, which the 80 page
   never prints (it renders the label **`State home (live)`** — found by CDP
   diagnosis against a harness-shaped fixture home). Final assertion waits for the
   rendered label + risk section. The page was correct throughout; both failures
   were harness-side, which is exactly what a smoke harness is for.
3. **Surface isolation** — an exception in one legacy surface originally aborted the
   remaining surfaces; each legacy/real surface is now guarded and records its own
   FAIL row instead of skipping the rest of the run.

## Tests & verification

- `sprint/125-uismoke.test.mjs` — **8/8 pass** (no browser needed): chrome-probe
  miss → explicit `fetch-level` SKIP decision (not a silent pass), port-report
  parsing, HTML stripping (script/style/comment/secret removal), report exit-code
  logic, arg parsing, ephemeral port allocation, a real server boot/health/SIGTERM
  lifecycle against the patched 99 portal, and a no-puppeteer-import source check.
- `node --check` clean on harness + test + the untouched servers it boots
  (99/92/103/80/22/47 spot-checked). Downstream suites were last re-run green in
  the 114 round (99:13, 103:10, 92:9, 82:7, 74:5, 22:17, 59:9, 36:10, 47:8,
  69:10); this round's harness additionally proves those servers boot and render
  against fixtures end-to-end, which is the coverage that matters here.
- Teardown: every booted server SIGTERM-exits promptly (asserted per server),
  Chrome is killed, temp dirs removed, `pgrep` shows no orphan servers, and the
  real-readonly row's hash spot-check proves `~/.winkit` was only read.

## Limits

- Fetch-level fallback (when Chrome is absent) asserts served-shell text and API
  shapes only — it cannot prove client-side rendering; rows are labelled
  `SKIP-BROWSER` so the weaker coverage is visible in the output.
- Assertions target rendered text/values at poll deadlines (8s default per wait);
  visual layout, focus order, and pixel correctness are covered only by the
  screenshot artifacts, not automated comparison.
- The real-readonly row reads the operator's live `~/.winkit` (stores inventory +
  journal stats subprocesses are read-only by design, hash-verified); pass
  `--no-real-row` to skip it entirely.
