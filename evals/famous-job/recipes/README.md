# Famous job recipes — ONE THING proof

GitHub repo -> running app -> verified output -> change something ->
verified again, with deterministic recipes (no model call in the path).

```bash
node evals/famous-job/recipes/test.mjs          # offline unit + honesty tests
node evals/famous-job/recipes/run.mjs           # fast fixtures + honesty probes
node evals/famous-job/recipes/run.mjs --real --write   # + real public GitHub repos, writes results.json
```

## Result (2026-12-21, main 515b5976, evidence in results.json)

| Run | Source | Result |
|---|---|---|
| fixture-static-assets | local fixture (index + css + browser app.js) | PASS, 9/9 checks |
| fixture-node-subdir-main | local fixture (`main: src/server.js`) | PASS, 9/9 checks (setup skipped by caller, reported as such) |
| fixture-docs | local fixture (`docs/index.html`) | PASS, 9/9 checks |
| real-mdn-beginner-html-site-styled | github.com/mdn/beginner-html-site-styled @ ce5b1ceef4a8 | PASS — clone, serve, marker "Mozilla is cool", css+png assets 200, heading changed, new marker served + old absent |
| real-heroku-node-js-getting-started | github.com/heroku/node-js-getting-started @ 8225dc9aa2da | PASS — clone, real `npm install`, Express on assigned PORT, marker + stylesheet 200, `<h1>` changed in EJS view, restart, new heading served + old heading absent |
| real-octocat-hello-world | github.com/octocat/Hello-World @ 7fd1a60b01f | Honesty probe PASS — README-only repo reported `unsupported` with reason + next step, never faked |
| 6 fixture honesty probes | unsupported / asset-broken / marker-missing / change-file-missing / followup-target-missing / preview-exit | All fail with exact category + reason + nextStep |

Score: **pass=5 fail=0 pending=0, honesty probes 7/7, tokenCoverage=1,
totalTokens=0, modelCalls=0, verdict=PASS** for this deterministic path.

## Token coverage — what is and is not claimed

- Covered: every attempted run reports tokens. The recipe path makes zero
  model calls by construction and counts them (`modelCalls: 0`), so
  known-zero is a measurement, not an assumption. Coverage = 12/12 = 1.
- NOT claimed: token *efficiency*. There is no model-assisted baseline run
  of the same jobs, so `efficiencyClaim` stays
  `UNCERTAIN-no-model-baseline`. The famous-job corpus scorecard's 0%
  coverage (evals/telemetry) is about recorded agent runs; this layer
  proves the deterministic subset needs no model at all. Note the
  telemetry benchmark scorer treats a 0 total as unknown (`tok > 0`), so
  known-zero runs cannot yet be represented there — pending, below.
- NOT claimed: browser rendering. Checks are `marker-verified` +
  `assets-verified` over HTTP (HTML + same-origin script modules). No
  browser is opened; `browserRendered: false` is explicit in every result.

## Deterministic recipes

`resolveRecipe(dir)` is pure: same tree -> byte-identical recipe JSON
(tested x14 kinds). Order: next > vite (react/vue/svelte/plain) > astro >
express/node entry > flask > static > docs > unsupported-with-reason.
Node entry honors `package.json` `main` (incl. subdirectories) and a plain
`node <file>` start script; a shell-pipeline start script is reported, not
guessed. Flask discovers app.py/wsgi.py/main.py and installs into a venv.
A static site whose browser script is named app.js/index.js (no
package.json) is static, not a Node entry — a measured misdetection.

## Daemon gaps — 1-6 fixed in daemon 2026-12-21 (lane/wave-dec21-focus)

Measured against `server/winkit/daemon/runs/famous-job.mjs` at 515b5976.
Daemon adopted this layer's logic (same checks/failure categories;
regressions in `server/winkit/tests/famous-job.test.mjs`). Remaining: 7-8.

1. Daemon pushes a `browser-rendered` check without opening a browser.
2. Daemon static server returns index.html for every path, masking broken
   css/js/img assets (real MDN site would "pass" with dead assets).
3. Daemon node entry ignores `package.json` `main` subdirectories and
   start scripts; a static site with app.js is misdetected as Node.
4. Daemon flask recipe hardcodes `FLASK_APP=app.py`.
5. Daemon follow-up failures (`followup-target-missing`,
   `followup-not-rendered`) carry no reason/next step; a missing change
   file throws instead of failing categorized; preview failure discards
   process stderr (`stdio: "ignore"`), so the reason is vague.
6. Daemon reports `setup-complete` even when install was skipped, and
   verifies a change by new-marker-present only (old output may remain).
7. Telemetry benchmark cannot represent known-zero tokens (see above).
8. Still unproven everywhere: paired-machine run, VM/preview delivery to a
   stranger, DOM rendering in a real browser, model-assisted path tokens.
   P0 marketing gate remains NO-GO; this proof does not change that.
