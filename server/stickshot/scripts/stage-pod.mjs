#!/usr/bin/env node
/**
 * Stage the Vite build (dist/) as the GitHub Pages pod apps/stickshot-orig/.
 *
 * WARNING (2026-12-17): the pod is now the hand-built arena client
 * (apps/stickshot-orig/index.html, protocol v2). Running this script
 * OVERWRITES that pod with the recovered v1 client build. Only run it
 * after an explicit decision to replace the arena pod.
 *
 *   npm run pod        # vite build + this script
 *
 * - Replaces only what the pod owns (index.html, assets/, and the retired
 *   wonder-stickshot.js companion); anything else in the pod dir is kept.
 * - Injects the repo's canonical YAEGER_API_BRIDGE block (from
 *   apps/drive/index.html) right after <head>, so ops/scripts/check-bridge.mjs
 *   stays green and the pod behaves like every other staged app.
 * - Refuses to stage a build with root-absolute asset URLs: the pod is served
 *   from /apps/stickshot-orig/ and inside the hub iframe, so every URL must be
 *   relative (vite base './').
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, '..');
const REPO = resolve(APP, '..', '..');
const DIST = join(APP, 'dist');
const POD = join(REPO, 'apps', 'stickshot-orig');
const CANONICAL = join(REPO, 'apps', 'drive', 'index.html');
const OPEN = '<!-- YAEGER_API_BRIDGE -->';
const CLOSE = '<!-- /YAEGER_API_BRIDGE -->';

export function extractBridge(html) {
  const a = html.indexOf(OPEN);
  const b = html.indexOf(CLOSE);
  if (a < 0 || b < a) return null;
  return html.slice(a, b + CLOSE.length);
}

export function injectBridge(html, bridge) {
  const existing = extractBridge(html);
  if (existing) return html.replace(existing, bridge);
  const m = html.match(/<head[^>]*>/i);
  if (!m) throw new Error('index.html has no <head>');
  const at = m.index + m[0].length;
  return html.slice(0, at) + '\n' + bridge + '\n' + html.slice(at);
}

/** Root-absolute src/href values (e.g. "/assets/x.js"), which break under /apps/<slug>/. */
export function absoluteRefs(html) {
  return [...html.matchAll(/\s(?:src|href)=["'](\/[^/"'][^"']*)["']/gi)].map((m) => m[1]);
}

function main() {
  if (!existsSync(join(DIST, 'index.html'))) throw new Error('dist/index.html missing: run vite build first');
  if (!existsSync(CANONICAL)) throw new Error('canonical bridge source apps/drive/index.html not found');
  const bridge = extractBridge(readFileSync(CANONICAL, 'utf8'));
  if (!bridge) throw new Error('apps/drive/index.html has no YAEGER_API_BRIDGE block');

  const html = injectBridge(readFileSync(join(DIST, 'index.html'), 'utf8'), bridge);
  const bad = absoluteRefs(html.replace(bridge, ''));
  if (bad.length) throw new Error('root-absolute URLs in build: ' + bad.join(', '));

  mkdirSync(POD, { recursive: true });
  for (const owned of ['index.html', 'assets', 'wonder-stickshot.js']) rmSync(join(POD, owned), { recursive: true, force: true });
  for (const entry of readdirSync(DIST)) {
    if (entry === 'index.html') continue;
    cpSync(join(DIST, entry), join(POD, entry), { recursive: true });
  }
  writeFileSync(join(POD, 'index.html'), html);
  console.log('staged ' + POD + ' (' + readdirSync(join(POD, 'assets')).length + ' asset files, bridge injected)');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
