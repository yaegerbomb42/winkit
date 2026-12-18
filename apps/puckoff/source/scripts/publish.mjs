// Stage a publishable puckoff export from the recovered source build.
//
//   npm run build && npm run publish:staging
//
// Copies build-test/ (Vite output) into a staging dir, carries over the
// hand-kept live files (manifest, favicon, logos, privacy, ads.txt,
// robots, _headers, images/, icons/), and re-injects into index.html:
//   1. the YAEGER_API_BRIDGE block (extracted verbatim from the live
//      apps/puckoff/index.html — hub tooling owns that block), and
//   2. the AdSense script + account meta (also extracted from live head).
//
// Safety: refuses to write into the live app dir (apps/puckoff/) unless
// --force-live is passed explicitly. Default target from the npm script
// is the gitignored apps/puckoff/staging/ directory. Nothing here deploys;
// committing a staged export to Pages is a separate, reviewed step.
import { cp, readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const sourceDir = path.dirname(path.dirname(fileURLToPath(import.meta.url))); // apps/puckoff/source
const appDir = path.dirname(sourceDir); // apps/puckoff
const buildDir = path.join(sourceDir, 'build-test');

const args = process.argv.slice(2);
const targetArg = args.includes('--target') ? args[args.indexOf('--target') + 1] : null;
const forceLive = args.includes('--force-live');
if (!targetArg) {
  console.error('usage: node scripts/publish.mjs --target <dir> [--force-live]');
  process.exit(2);
}
const target = path.resolve(targetArg);
// macOS /tmp is a symlink to /private/tmp — compare realpaths or the
// live-dir guard below is silently bypassed (learned the hard way).
const real = (p) => { try { return realpathSync(p); } catch { return p; } };
if ((real(target) === real(appDir) || target === appDir) && !forceLive) {
  console.error('refusing to overwrite the live app dir without --force-live');
  process.exit(2);
}
if (real(target).startsWith(real(sourceDir) + path.sep) || target.startsWith(sourceDir + path.sep)) {
  console.error('refusing to publish into the source tree');
  process.exit(2);
}
if (!existsSync(path.join(buildDir, 'index.html'))) {
  console.error('no build found at build-test/ — run `npm run build` first');
  process.exit(2);
}

const liveIndex = await readFile(path.join(appDir, 'index.html'), 'utf8');
const bridgeMatch = liveIndex.match(/<!-- YAEGER_API_BRIDGE -->[\s\S]*?<!-- \/YAEGER_API_BRIDGE -->/);
if (!bridgeMatch) throw new Error('live index.html: YAEGER_API_BRIDGE block not found — aborting');
const adsMatch = liveIndex.match(/<script async src="https:\/\/pagead2\.googlesyndication\.com[^>]*><\/script>/);
const adsMetaMatch = liveIndex.match(/<meta name="google-adsense-account"[^>]*>/);
if (!adsMatch) throw new Error('live index.html: AdSense script not found — aborting');

await mkdir(target, { recursive: true });
await cp(buildDir, target, { recursive: true });

// Hand-kept live files ride along unchanged.
for (const f of ['manifest.json', 'favicon.ico', 'logo192.png', 'logo512.png', 'privacy.html', 'ads.txt', 'robots.txt', '_headers', 'asset-manifest.json']) {
  const src = path.join(appDir, f);
  const dst = path.join(target, f);
  if (existsSync(src) && real(src) !== real(dst)) await cp(src, dst);
}
for (const d of ['images', 'icons']) {
  const src = path.join(appDir, d);
  if (existsSync(src) && real(src) !== real(path.join(target, d))) await cp(src, path.join(target, d), { recursive: true });
}

// Inject bridge (right after <head>) + AdSense (before </head>).
let html = await readFile(path.join(target, 'index.html'), 'utf8');
if (!html.includes('YAEGER_API_BRIDGE')) {
  html = html.replace(/<head[^>]*>/i, (m) => `${m}\n${bridgeMatch[0]}`);
}
if (!html.includes('pagead2.googlesyndication.com')) {
  const adsTags = adsMatch[0] + (adsMetaMatch ? adsMetaMatch[0] : '');
  html = html.replace(/<\/head>/i, `    ${adsTags}\n</head>`);
}
await writeFile(path.join(target, 'index.html'), html);

// Sanity: every relative asset referenced by the staged page must exist.
const refs = [...html.matchAll(/(?:src|href)="(\.\/[^"]+)"/g)].map((m) => m[1]);
const missing = [];
for (const ref of refs) {
  const rel = ref.replace(/^\.\//, '').split(/[?#]/)[0];
  if (rel && !existsSync(path.join(target, rel))) missing.push(ref);
}
if (missing.length) throw new Error(`staged export references missing files: ${missing.join(', ')}`);
if (!html.includes('YAEGER_API_BRIDGE') || !html.includes('pagead2.googlesyndication.com')) {
  throw new Error('staged index.html missing bridge or AdSense injection');
}
const files = (await readdir(target)).filter((f) => f !== 'source' && f !== 'staging');
console.log(`staged puckoff export -> ${target}`);
console.log(`  top-level: ${files.join(', ')}`);
console.log(`  bridge: injected, adsense: injected, asset refs checked: ${refs.length}, missing: 0`);
