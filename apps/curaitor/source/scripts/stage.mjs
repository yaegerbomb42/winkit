import { cpSync, mkdirSync, readdirSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const dist = resolve(here, "../dist");
let html = readFileSync(resolve(dist, "index.html"), "utf8");
if (!html.includes("<!-- YAEGER_API_BRIDGE -->") || !html.includes("<!-- /YAEGER_API_BRIDGE -->")) {
  throw new Error("staged index is missing YAEGER_API_BRIDGE");
}
// Union shell: the enhancement layers live outside source/ (they wrap the
// staged app, they are not part of the Vite bundle), so re-inject their
// tags on every stage instead of letting the rebuild wipe them. Plus must
// load after the bundle; both go just before </head>, after Vite's tags.
const unionTags = `    <!-- Additive enhancement layer: AI status pill + optional /api/llm/chat
         briefing + a11y labels. Never modifies the app bundle. -->
    <script defer src="./pulse-enhance.js"></script>
    <script type="module" src="./plus/main.js"></script>
`;
if (!html.includes("./plus/main.js")) {
  html = html.replace("</head>", unionTags + "  </head>");
}
const assets = resolve(root, "assets");
mkdirSync(assets, { recursive: true });
for (const name of readdirSync(assets)) {
  if (name.startsWith("index-") && (name.endsWith(".js") || name.endsWith(".css"))) {
    rmSync(resolve(assets, name));
  }
  // Keep the og:image hero (referenced by the shell meta); other images
  // were items of the retired prebuilt bundle.
  if (/\.(jpg|jpeg|png|webp)$/i.test(name) && !name.startsWith("movies-hero-")) {
    rmSync(resolve(assets, name));
  }
}
cpSync(resolve(dist, "assets"), assets, { recursive: true });
writeFileSync(resolve(root, "index.html"), html);
const ph = resolve(root, "placeholder.svg");
try { rmSync(ph); } catch { /* already gone */ }
console.log("staged apps/curaitor/index.html");
