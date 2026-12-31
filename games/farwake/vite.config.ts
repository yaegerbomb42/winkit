import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
const at = (p: string): string => fileURLToPath(new URL(p, import.meta.url)), port = Number(process.env.FARWAKE_PORT ?? 2568);
/** Everything Farwake asks for lives under /farwake/, and it is built into a folder of that name. */
export default defineConfig({
  root: at("client"), base: process.env.FARWAKE_BASE ?? "/farwake/", publicDir: at("client/public"), resolve: { alias: { "@fontsource-variable": at("node_modules/@fontsource-variable") } },
  server: { port: 5174, host: true, proxy: { "/farwake/ws": { target: `ws://127.0.0.1:${port}`, ws: true }, "/farwake/status": `http://127.0.0.1:${port}`, "/farwake/health": `http://127.0.0.1:${port}` } },
  build: { outDir: at("dist/site/farwake"), emptyOutDir: true, target: "es2022", chunkSizeWarningLimit: 1500, assetsInlineLimit: 2048 }, worker: { format: "es" },
});
