import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
import { noShop } from "./no-shop";

export default defineConfig({
  plugins: process.env.VITE_PORTAL ? [noShop()] : [],
  base: process.env.BASE_PATH ?? "/",
  resolve: { alias: { "@winkit/shared": fileURLToPath(new URL("../shared/src/index.ts", import.meta.url)) } },
  server: { port: 5173, host: true },
  build: { target: "es2022", chunkSizeWarningLimit: 4000 },
});
