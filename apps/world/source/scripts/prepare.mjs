// Rebuilds the Vite entry from the published page so only one HTML file is committed.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const source = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const published = path.join(source, '..', 'index.html');
let html = await readFile(published, 'utf8');
html = html.replace(/src="\/apps\/world\/assets\/[^"]+\.js"/, 'src="/src/main.ts"');
await writeFile(path.join(source, 'index.html'), html);
console.log('prepared source/index.html from apps/world/index.html');
