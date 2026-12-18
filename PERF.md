# Per-app payload budgets

Generated 2026-12-16 by `node ops/scripts/perf-budget.mjs` (re-run to refresh;
`--json` for machine-readable, `--app <slug>` for one app,
`--warn-kb/--fail-kb` to retune). Measures first-visit download: `index.html`
+ referenced local assets (recursing into CSS `url()` and manifest icons),
raw and gzip. Budgets apply to gzip: **warn > 750 KB, fail > 2000 KB**.
Exit 1 on fail-budget or missing local refs — suitable for CI/coordinator gates.

## Current numbers

| App | Gzip | Raw | Requests | Inline JS | Status |
|---|---:|---:|---:|---:|---|
| curaitor | 162 KB | 529 KB | 3 | 15 KB | ok |
| drive | 162 KB | 626 KB | 2 | 15 KB | ok |
| dweebs-orig | **2215 KB** | 5662 KB | 28 | 15 KB | **over fail budget** |
| gamewithfam | 281 KB | 1016 KB | 5 | 15 KB | ok |
| loop | 30 KB | 74 KB | 4 | 29 KB | ok |
| puckoff | **1350 KB** | 2755 KB | 7 | 15 KB | over warn budget |
| stickshot-orig | 162 KB | 674 KB | 4 | 15 KB | ok |
| winkit | 480 KB | 1681 KB | 10 | 5 KB | ok |
| world | 234 KB | 821 KB | 4 | 790 KB | ok |

No missing local references in any app. The 15 KB inline JS in most apps is
the shared `YAEGER_API_BRIDGE` block — identical everywhere, not per-app bloat.

## Top reduction opportunities (per app, owning lane to action)

1. **puckoff — favicon.ico is 834 KB gzip** (856 KB raw, incompressible).
   A multi-resolution .ico carrying huge PNGs. Replacing with a small
   32/48px ico + the existing logo192/512 PNGs saves ~800 KB — 60% of the
   app's entire payload, one file. Then `main.*.js` 494 KB gzip is the
   remaining weight (code-split routes if source is available).
2. **dweebs-orig — main bundle 1910 KB gzip** of 2215 KB total, 28 requests.
   Needs source-level work: code-split by screen, lazy-load physics/Rapier
   (note QA-LINKS: Rapier `.wasm` ref is missing in this copy — if it loads
   at runtime from elsewhere, that weight is on top of these numbers),
   audit bundled assets duplicated across the gamewithfam copy.
3. **winkit — 480 KB gzip / 10 requests** is healthy for a Next export;
   largest chunk 275 KB gzip. Route-level splitting already helps; watch
   chunk growth on each export rebuild (run this script after rebuilds).
4. **world — 790 KB inline JS** in one HTML file (234 KB gzip). Fine on
   transfer, but uncacheable separately from the shell and blocks parse
   before first paint. Extracting the bundle to a hashed external file
   (needs source recovery) would let the shell cache independently.
5. **gamewithfam — 281 KB gzip**, largest chunk 258 KB. Acceptable;
   split per-game bundles if more games are added.
6. **curaitor / drive / stickshot-orig — ~162 KB gzip each**, dominated by
   a single ~150 KB bundle. No action needed.
7. **loop — 30 KB.** Exemplary; leave it.

## Notes / limits

- Static analysis only: runtime-fetched assets (dynamic `import()`, fetch of
  JSON/wasm/textures from JS strings) are not counted — dweebs/puckoff real
  first-load may be higher. Pair with a browser network capture for truth.
- External refs are counted, not sized (CDN fonts/scripts add real weight).
- Gzip is computed locally at default level; GitHub Pages serves gzip/brotli,
  so real transfer is equal or better.
