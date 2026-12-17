import { cp, rm, readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const source = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const app = path.dirname(source);
const dist = path.join(source, 'dist');
const assets = path.join(app, 'assets');
await rm(assets, { recursive: true, force: true });
await cp(path.join(dist, 'assets'), assets, { recursive: true });
const built = (await readdir(dist)).find(f => f.endsWith('.html'));
if (!built) throw new Error('no html');
await cp(path.join(dist, built), path.join(app, 'index.html'));
const html = await readFile(path.join(app, 'index.html'), 'utf8');
if (!html.includes('YAEGER_API_BRIDGE')) throw new Error('bridge missing');
if (!html.includes('/apps/world/assets/')) throw new Error('base missing');
console.log('published world', (await readdir(assets)).join(', '));
