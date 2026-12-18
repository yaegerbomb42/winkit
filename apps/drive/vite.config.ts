import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Dev/preview only: the shared WonderMP client lives at the repo root
// (assets/wonder-mp.js) because every app on Pages loads the same copy.
// In production the page loads /assets/wonder-mp.js directly.
const here = path.dirname(fileURLToPath(import.meta.url));
const sharedMp = path.resolve(here, '../../assets/wonder-mp.js');

function sharedWonderAssets() {
  const serve = (req: any, res: any, next: any) => {
    const url = String(req.url || '').split('?')[0];
    if (url !== '/assets/wonder-mp.js') return next();
    try {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.end(readFileSync(sharedMp));
    } catch {
      res.statusCode = 404;
      res.end('wonder-mp.js not found');
    }
  };
  return {
    name: 'wonderments-shared-assets',
    configureServer(server: any) { server.middlewares.use(serve); },
    configurePreviewServer(server: any) { server.middlewares.use(serve); },
  };
}

export default defineConfig({
  base: './',
  plugins: [sharedWonderAssets()],
  // GitHub Pages serves apps/<slug>/index.html + apps/<slug>/assets/*
  build: { outDir: 'dist', emptyOutDir: true, assetsDir: 'assets', chunkSizeWarningLimit: 900, rollupOptions: { input: 'index.src.html' } },
  server: { host: '0.0.0.0', port: 5173, allowedHosts: true, strictPort: false },
  preview: { host: '0.0.0.0', port: 4173, allowedHosts: true },
});
