import { defineConfig } from 'vite';
import { resolve } from 'path';

export default defineConfig({
  root: '.',
  // Relative URLs: the pod is served at /apps/stickshot-orig/ on
  // yaegerbomb42.github.io and inside the hub iframe (npm run pod stages it).
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      input: resolve(__dirname, 'index.html'),
    },
  },
});
