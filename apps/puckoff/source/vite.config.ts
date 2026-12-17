import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/** Keep the committed Pages bridge in the export without copying it into source. */
function keepApiBridge(): Plugin {
  const start = "<!-- YAEGER_API_BRIDGE -->";
  const end = "<!-- /YAEGER_API_BRIDGE -->";
  return {
    name: "keep-api-bridge",
    transformIndexHtml(html) {
      if (html.includes(start)) return html;
      const prior = readFileSync(resolve(__dirname, "../index.html"), "utf8");
      const from = prior.indexOf(start);
      const to = prior.indexOf(end);
      if (from < 0 || to < 0) return html;
      const bridge = prior.slice(from, to + end.length);
      return html.replace("<head>", `<head>\n${bridge}`);
    },
  };
}

export default defineConfig({
  base: "/apps/puckoff/",
  plugins: [react(), keepApiBridge()],
  publicDir: false,
  build: {
    outDir: "..",
    emptyOutDir: false,
    assetsDir: "static",
  },
});
