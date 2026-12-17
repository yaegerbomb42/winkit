import { defineConfig } from 'vite';
export default defineConfig({
  base: '/apps/world/',
  build: { outDir: 'dist', emptyOutDir: true, assetsDir: 'assets', chunkSizeWarningLimit: 900 },
  server: { host: '0.0.0.0', port: 5174, allowedHosts: true },
});
