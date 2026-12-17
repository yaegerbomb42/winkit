import { defineConfig } from 'vite';
export default defineConfig({
  base: '/apps/drive/',
  // GitHub Pages serves apps/<slug>/index.html + apps/<slug>/assets/*
  build: {
    outDir: 'dist', emptyOutDir: true, assetsDir: 'assets', chunkSizeWarningLimit: 900,
    rollupOptions: {
      input: 'index.src.html',
      external: ['three'],
      output: { paths: { three: 'https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.module.js' } },
    },
  },
  server: { host: '0.0.0.0', port: 5173, allowedHosts: true, strictPort: false },
  preview: { host: '0.0.0.0', port: 4173, allowedHosts: true }
});
