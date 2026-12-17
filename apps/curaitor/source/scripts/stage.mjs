import { cpSync, mkdirSync, readdirSync, rmSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const dist = resolve(here, "../dist");
const html = readFileSync(resolve(dist, "index.html"), "utf8");
if (!html.includes("<!-- YAEGER_API_BRIDGE -->") || !html.includes("<!-- /YAEGER_API_BRIDGE -->")) {
  throw new Error("staged index is missing YAEGER_API_BRIDGE");
}
const assets = resolve(root, "assets");
mkdirSync(assets, { recursive: true });
for (const name of readdirSync(assets)) {
  if (name.startsWith("index-") && (name.endsWith(".js") || name.endsWith(".css"))) {
    rmSync(resolve(assets, name));
  }
  if (/\.(jpg|jpeg|png|webp)$/i.test(name)) rmSync(resolve(assets, name));
}
cpSync(resolve(dist, "assets"), assets, { recursive: true });
cpSync(resolve(dist, "index.html"), resolve(root, "index.html"));
const ph = resolve(root, "placeholder.svg");
try { rmSync(ph); } catch { /* already gone */ }
console.log("staged apps/curaitor/index.html");
