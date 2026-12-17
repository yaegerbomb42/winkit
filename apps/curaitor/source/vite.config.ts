import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";

const bridge = readFileSync(resolve(__dirname, "bridge.html"), "utf8");

export default defineConfig({
  base: "/apps/curaitor/",
  build: {
    outDir: resolve(__dirname, "dist"),
    emptyOutDir: true,
  },
  plugins: [
    {
      name: "yaeger-api-bridge",
      transformIndexHtml(html) {
        if (html.includes("YAEGER_API_BRIDGE")) return html;
        return html.replace("<head>", "<head>\n" + bridge);
      },
    },
  ],
});
