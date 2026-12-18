// Hub wheel bundle coverage: the compiled React hub (assets/index-oN6gLQ6r.js)
// renders the main "wheel" and app cards from a literal `gt=[...]` app list.
// That list was rebuilt on 2026-12-18 with only 5 apps, so 9 live apps
// (undercrypt + the 8 newest) vanished from the wheel, app cards and Play
// modal even though the Ctrl+K discovery palette and the JSON-LD still list
// them. This test pins the bundle list to the hub's own FALLBACK_APPS catalog
// (index.html) so the wheel can never silently drop a live app again.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { ROOT, readText, readJson } from "./lib/harness.mjs";

function parseFallbackApps() {
  const html = readText("index.html");
  const m = html.match(/var FALLBACK_APPS = \[([\s\S]*?)\];/);
  assert.ok(m, "index.html must define FALLBACK_APPS");
  return Function("return [" + m[1] + "]")();
}

function parseBundleWheel() {
  const bundle = readText("assets/index-oN6gLQ6r.js");
  const start = bundle.indexOf('gt=[{id:"orig-');
  assert.ok(start >= 0, "hub bundle must define the wheel app list gt=[...]");
  const end = bundle.indexOf("],eh=", start);
  assert.ok(end > start, "wheel app list terminator not found");
  const raw = bundle.slice(start + 3, end + 1);
  return [...raw.matchAll(/\{id:"(orig-[a-z0-9-]+)",slug:"([a-z0-9-]+)",cat:"([a-z0-9-]+)",name:"([^"]+)",tagline:"([^"]*)"/g)].map((m) => ({
    id: m[1], slug: m[2], cat: m[3], name: m[4], tagline: m[5],
  }));
}

test("hub wheel bundle lists every app in the hub's FALLBACK_APPS catalog", () => {
  const fallback = parseFallbackApps();
  const wheel = parseBundleWheel();
  const wheelSlugs = new Set(wheel.map((a) => a.slug));
  const missing = fallback.filter((a) => !wheelSlugs.has(a.slug)).map((a) => a.slug);
  assert.deepEqual(missing, [], "apps missing from the hub wheel bundle gt[] list");
});

test("hub wheel bundle has no entries for app dirs that no longer exist", () => {
  const wheel = parseBundleWheel();
  const dirs = new Set(
    readdirSync(path.join(ROOT, "apps"), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .filter((d) => existsSync(path.join(ROOT, "apps", d.name, "index.html")))
      .map((d) => d.name),
  );
  const ghosts = wheel.filter((a) => !dirs.has(a.slug)).map((a) => a.slug);
  assert.deepEqual(ghosts, [], "hub wheel bundle lists apps with no apps/<slug>/index.html on disk");
});

test("hub wheel bundle entries keep unique ids and point at real app dirs", () => {
  const wheel = parseBundleWheel();
  const ids = wheel.map((a) => a.id);
  assert.equal(new Set(ids).size, ids.length, "wheel app ids must be unique");
  for (const app of wheel) {
    assert.ok(existsSync(path.join(ROOT, "apps", app.slug, "index.html")), `${app.slug}: missing apps/${app.slug}/index.html`);
    assert.equal(app.id, "orig-" + app.slug, `${app.slug}: id must be orig-<slug>`);
  }
});

test("hub wheel bundle covers every registry app (registry may lag the wheel, never lead it)", () => {
  const regPath = path.join(ROOT, "assets", "apps-registry.json");
  if (!existsSync(regPath)) return;
  const reg = readJson("assets/apps-registry.json");
  const wheel = parseBundleWheel();
  const wheelSlugs = new Set(wheel.map((a) => a.slug));
  const missing = reg.apps.map((a) => a.slug).filter((s) => !wheelSlugs.has(s));
  assert.deepEqual(missing, [], "registry apps missing from the hub wheel bundle gt[] list");
});
