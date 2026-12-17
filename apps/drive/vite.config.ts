import { defineConfig } from 'vite';
export default defineConfig({
  base: '/apps/drive/',
  // GitHub Pages serves apps/<slug>/index.html + apps/<slug>/assets/*
  build: { outDir: 'dist', emptyOutDir: true, assetsDir: 'assets', chunkSizeWarningLimit: 900, rollupOptions: { input: 'index.src.html' } },
  server: { host: '0.0.0.0', port: 5173, allowedHosts: true, strictPort: false },
  preview: { host: '0.0.0.0', port: 4173, allowedHosts: true }
});
