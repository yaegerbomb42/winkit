// Copies the Vite build output next to the app so GitHub Pages can serve
// /apps/drive/ with relative asset paths.
import { cp, rm, readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dist = path.join(root, 'dist');

// remove a previous build's hashed bundle
const assets = path.join(root, 'assets');
await rm(assets, { recursive: true, force: true });
await rm(path.join(root, 'index.html'), { force: true });

// copy only the built assets, then the entry page
await cp(path.join(dist, 'assets'), assets, { recursive: true });
// vite names the output after the template; publish it as the entry page
const built = (await readdir(dist)).find(f => f.endsWith('.html'));
if (!built) throw new Error('publish: no html in dist');
await cp(path.join(dist, built), path.join(root, 'index.html'));

// sanity checks so a broken publish never lands in the repo
const files = await readdir(root);
if (!files.includes('index.html')) throw new Error('publish: index.html missing');
for (const f of files) if (/^index\.src-.*\.js$/.test(f)) await rm(path.join(root, f), { force: true });
const html = await readFile(path.join(root, 'index.html'), 'utf8');
if (!html.includes('/apps/drive/assets/') && !html.includes('./assets/')) throw new Error('publish: asset base missing');
if (!html.includes('YAEGER_API_BRIDGE')) throw new Error('publish: API bridge stripped');
console.log('published dist/ -> apps/drive/ (' + (await readdir(assets)).join(', ') + ')');
