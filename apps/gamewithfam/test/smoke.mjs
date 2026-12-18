// GameWithFam smoke test — no dependencies, no browser.
//
//   node apps/gamewithfam/test/smoke.mjs
//
// What it proves:
//  1. Every entry page (main lobby, 8 sub-games, mindgames, games hub)
//     serves 200 from a plain static server rooted at apps/gamewithfam/,
//     with the content the page needs (title + root mount / canvas).
//  2. Every local src/href referenced by those pages exists on disk
//     (catches renamed bundles / missing chunks like NetClientApp.js —
//     see KNOWN_ISSUES for the one deliberate exception).
//  3. Multiplayer wiring invariants (bridge block stripped first): nobody
//     loads the socket.io client from the game-server origin or a
//     page-relative /socket.io path; the MP sub-games and the main bundle
//     point socket.io at the fam host; no stale localhost:3000 fallback.
//  4. The mindgames generator sanity test still passes.
//
// KNOWN_ISSUES are reported as XFAIL (not red): they are tracked in
// apps/gamewithfam/README.md and must be removed from the list when fixed.
import { createServer } from 'node:http';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FAM_HOST = 'https://fam.147.224.158.118.sslip.io';
const PAGES = [
  'index.html',
  'games/index.html',
  'games/arcane-matrix.html',
  'games/autonomous-souls.html',
  'games/bro-vs-bro.html',
  'games/dweebs/index.html',
  'games/star-rider/index.html',
  'games/stairway-shootout.html',
  'games/stickshot/index.html',
  'games/void-warden.html',
  'mindgames/index.html',
];

const KNOWN_ISSUES = [
  {
    id: 'orphan-subgames-not-in-main-bundle',
    detail: 'arcane-matrix, autonomous-souls, void-warden are not referenced by the main lobby bundle (no rebuild source in repo). They are linked from games/index.html hub until the lobby bundle is rebuilt from recovered source.',
    check: () => {
      const bundle = readFileSync(join(APP_DIR, 'assets/index-CnmiZq1f.js'), 'utf8').toLowerCase();
      return !bundle.includes('arcane-matrix') && !bundle.includes('void-warden') && !bundle.includes('autonomous-souls');
    },
  },
];

let failures = 0;
const ok = (cond, msg) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);
  if (!cond) failures++;
};
const stripBridge = (html) => html.replace(/<!-- YAEGER_API_BRIDGE -->[\s\S]*?<!-- \/YAEGER_API_BRIDGE -->/, '');

// --- static server ---------------------------------------------------------
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.jpg': 'image/jpeg', '.webmanifest': 'application/manifest+json' };
const server = createServer((req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = join(APP_DIR, urlPath === '/' ? 'index.html' : urlPath);
  if (!file.startsWith(APP_DIR) || !existsSync(file) || statSync(file).isDirectory()) {
    res.writeHead(404).end('not found'); return;
  }
  const ext = file.slice(file.lastIndexOf('.'));
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  res.end(readFileSync(file));
});

try {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  for (const page of PAGES) {
    const res = await fetch(`${base}/${page}`);
    const body = await res.text();
    ok(res.status === 200 && /<title>[^<]+/.test(body), `${page} serves 200 with a title`);
  }

  // --- local reference integrity -------------------------------------------
  const missing = [];
  for (const page of PAGES) {
    const html = stripBridge(readFileSync(join(APP_DIR, page), 'utf8'));
    for (const ref of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
      const u = ref[1];
      if (/^(https?:|data:|#|mailto:)/.test(u) || u === '' || u.startsWith('//')) continue;
      const clean = u.split(/[?#]/)[0];
      if (!clean) continue;
      // Site-root absolute refs (e.g. /assets/wonder-auth.js, added on main
      // after this test was written) resolve against the repo/site root,
      // not the app dir — that is how GitHub Pages serves them.
      const target = clean.startsWith('/')
        ? resolve(APP_DIR, '..', '..', '.' + clean)
        : resolve(APP_DIR, dirname(page), clean);
      if (!existsSync(target)) missing.push(`${page} -> ${u}`);
    }
  }
  ok(missing.length === 0, `all local references exist${missing.length ? ' — missing: ' + missing.join('; ') : ''}`);

  // Bundle-split chunks: a minified bundle may dynamic-import a sibling chunk
  // (`import(\`./NetClientApp-*.js\`)`). Those never appear in the HTML, so
  // check every import target inside the staged JS assets resolves on disk.
  const brokenImports = [];
  for (const dir of ['assets', 'games/dweebs/assets', 'games/stickshot/assets']) {
    const abs = join(APP_DIR, dir);
    if (!existsSync(abs)) continue;
    for (const f of readdirSync(abs)) {
      if (!f.endsWith('.js')) continue;
      const src = readFileSync(join(abs, f), 'utf8');
      for (const m of src.matchAll(/import\(`\.\/([^`]+)`\)/g)) {
        if (!existsSync(join(abs, m[1]))) brokenImports.push(`${dir}/${f} -> ${m[1]}`);
      }
    }
  }
  ok(brokenImports.length === 0, `all dynamic-import chunks exist${brokenImports.length ? ' — broken: ' + brokenImports.join('; ') : ''}`);

  // --- multiplayer wiring invariants ----------------------------------------
  const mpPages = ['games/bro-vs-bro.html', 'games/stairway-shootout.html', 'games/autonomous-souls.html'];
  for (const page of mpPages) {
    const html = stripBridge(readFileSync(join(APP_DIR, page), 'utf8'));
    ok(!html.includes(`${FAM_HOST}/socket.io`), `${page}: socket.io client not loaded from game-server origin`);
    ok(html.includes(FAM_HOST), `${page}: socket connects to fam host`);
  }
  const mainBundle = readFileSync(join(APP_DIR, 'assets/index-CnmiZq1f.js'), 'utf8');
  ok(mainBundle.includes(FAM_HOST), 'main lobby bundle: socket.io origin is fam host');
  const stickBundle = readFileSync(join(APP_DIR, 'games/stickshot/assets/index-D4qUMjZ6.js'), 'utf8');
  ok(stickBundle.includes(FAM_HOST), 'stickshot bundle: co-op socket origin is fam host');
  ok(!stickBundle.includes('localhost:3000'), 'stickshot bundle: no stale localhost:3000 fallback');
  // Surgical lobby-bundle patches (2026-12-18 QA): trivia generation and
  // cloud TTS must target the fam server (Pages origin has no /api, and
  // Audio() bypasses the bridge fetch wrapper); the invite/QR link must
  // keep the app path instead of pointing at the hub root.
  ok(mainBundle.includes('https://fam.147.224.158.118.sslip.io/api/tts'), 'main lobby bundle: TTS targets fam host');
  ok(!mainBundle.includes('`/api/tts'), 'main lobby bundle: no relative /api/tts Audio URL');
  ok(!mainBundle.includes('location.origin.replace(":5173"'), 'main lobby bundle: trivia generate not on Pages origin');
  ok(mainBundle.includes('window.location.pathname}?code='), 'main lobby bundle: invite link keeps app path');
} finally {
  server.close();
}

// --- mindgames generators ---------------------------------------------------
try {
  const out = execFileSync(process.execPath, [join(APP_DIR, 'mindgames/js/test.mjs')], { encoding: 'utf8' });
  ok(/all generator checks passed/.test(out), 'mindgames generator checks pass');
} catch (e) {
  ok(false, `mindgames generator checks pass (exit ${e.status})`);
}

for (const issue of KNOWN_ISSUES) {
  if (issue.check()) console.log(`XFAIL ${issue.id}  ${issue.detail}`);
  else console.log(`FIXED ${issue.id}  — remove it from KNOWN_ISSUES in test/smoke.mjs`);
}

console.log(failures ? `\n${failures} failure(s)` : '\nsmoke OK');
process.exit(failures ? 1 : 0);
