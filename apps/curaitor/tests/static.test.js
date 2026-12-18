import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(join(appDir, "index.html"), "utf8");

function bridgeBlock(text) {
  const m = text.match(/<!-- YAEGER_API_BRIDGE -->[\s\S]*?<!-- \/YAEGER_API_BRIDGE -->/);
  return m ? m[0] : null;
}

test("index.html carries the YAEGER_API_BRIDGE exactly once, byte-identical to the canonical copy", () => {
  assert.equal(html.split("<!-- YAEGER_API_BRIDGE -->").length - 1, 1);
  assert.equal(html.split("<!-- /YAEGER_API_BRIDGE -->").length - 1, 1);
  const canonicalPath = join(appDir, "..", "drive", "index.html");
  const canonical = bridgeBlock(readFileSync(canonicalPath, "utf8"));
  assert.ok(canonical, "canonical bridge block found in apps/drive/index.html");
  assert.equal(bridgeBlock(html), canonical);
  // Bridge must be the first thing inside <head>.
  const headIdx = html.indexOf("<head>");
  const bridgeIdx = html.indexOf("<!-- YAEGER_API_BRIDGE -->");
  assert.ok(headIdx !== -1 && bridgeIdx > headIdx);
  assert.match(html.slice(headIdx + "<head>".length, bridgeIdx), /^\s*$/);
});

test("index.html has no Lovable leftovers or TODO placeholders", () => {
  assert.ok(!html.includes("lovable.dev"), "no lovable.dev URLs");
  assert.ok(!html.includes("Lovable App"));
  assert.ok(!html.includes("@Lovable"));
  assert.ok(!html.includes('content="Lovable"'));
  assert.ok(!/TODO/.test(html), "no TODO comments");
});

test("index.html metadata is Pulse-specific with a local og:image", () => {
  assert.match(html, /<title>Pulse — Your Personal Feed Curator<\/title>/);
  assert.match(html, /property="og:title" content="Pulse — Your Personal Feed Curator"/);
  assert.match(html, /name="theme-color"/);
  assert.match(html, /rel="icon" href="\.\/favicon\.ico"/);
  const og = html.match(/property="og:image" content="([^"]+)"/);
  assert.ok(og, "og:image present");
  assert.equal(og[1], "https://yaegerbomb42.github.io/apps/curaitor/assets/movies-hero-DJcKT5-k.jpg");
  const local = og[1].replace("https://yaegerbomb42.github.io/apps/curaitor/", "");
  assert.ok(existsSync(join(appDir, local)), `og:image file exists: ${local}`);
  const tw = html.match(/name="twitter:image" content="([^"]+)"/);
  assert.ok(tw && tw[1] === og[1], "twitter:image matches og:image");
});

test("every local src/href in index.html resolves to an existing file", () => {
  const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(refs.length > 0);
  for (const ref of refs) {
    if (/^(https?:|data:|#)/.test(ref)) continue;
    const clean = ref.split(/[?#]/)[0];
    assert.ok(clean, `non-empty local ref ${ref}`);
    assert.ok(
      existsSync(join(appDir, clean)),
      `referenced file exists: ${ref}`
    );
  }
});

test("plus layer script loads after the bundle and package.json is ESM", () => {
  const bundleIdx = html.indexOf("./assets/index-jgoX-sza.js");
  const plusIdx = html.indexOf("./plus/main.js");
  assert.ok(bundleIdx !== -1, "bundle script referenced");
  assert.ok(plusIdx !== -1, "plus/main.js referenced");
  assert.ok(plusIdx > bundleIdx, "plus/main.js loads after the bundle");
  assert.match(html, /<script type="module" src="\.\/plus\/main\.js"><\/script>/);

  const pkg = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8"));
  assert.equal(pkg.type, "module");
  assert.equal(pkg.private, true);
  assert.match(pkg.scripts.test, /node --test/);
  assert.match(pkg.scripts.test, /tests\/\*\*\/\*\.test\.js/);
});

test("apps/curaitor has exactly one .html file (index.html)", () => {
  const htmlFiles = readdirSync(appDir).filter((f) => f.endsWith(".html"));
  assert.deepEqual(htmlFiles, ["index.html"]);
});
