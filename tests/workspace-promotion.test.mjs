import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("S1: root first paint is the apps/winkit dashboard export", () => {
  const root = read("index.html");
  assert.ok(root.includes("/_next/"), "root loads dashboard chunks from /_next/");
  assert.ok(!root.includes("/apps/winkit/_next/"), "root export is not basePath-prefixed");
});

test("S1: old landing/studio surface preserved at /landing/", () => {
  const landing = read("landing/index.html");
  assert.ok(landing.includes("get work done without staying to watch"));
  assert.ok(landing.includes("../assets/"), "landing asset refs rebased");
});

test("S1: dashboard layout carries root SEO metadata", () => {
  const layout = read("apps/winkit/src/app/layout.tsx");
  assert.ok(layout.includes("https://winkit.live/"), "canonical/OG url");
  assert.ok(layout.includes("og-card.png"), "OG image");
  assert.ok(layout.includes("application/ld+json"), "JSON-LD");
});

test("S1: export basePath is env-driven, deploy paths include promotion", () => {
  assert.ok(read("apps/winkit/next.config.ts").includes("NEXT_EXPORT_BASE_PATH"));
  const vps = read("ops/scripts/vps.mjs");
  assert.ok(vps.includes('"_next"') && vps.includes('"landing"'));
});
