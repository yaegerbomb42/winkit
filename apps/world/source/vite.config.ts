import { defineConfig } from 'vite';
export default defineConfig({
  base: '/apps/world/',
  build: {
    outDir: 'dist', emptyOutDir: true, assetsDir: 'assets', chunkSizeWarningLimit: 900,
    rollupOptions: {
      external: ['three'],
      output: { paths: { three: 'https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.module.js' } },
    },
  },
  server: { host: '0.0.0.0', port: 5174, allowedHosts: true },
});
