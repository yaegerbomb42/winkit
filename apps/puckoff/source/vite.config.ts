import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "/apps/puckoff/",
  plugins: [react()],
  publicDir: false,
  build: {
    outDir: "..",
    emptyOutDir: false,
    assetsDir: "static",
  },
});
