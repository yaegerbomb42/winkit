// assets/apps-registry.json schema + sync with server/yaeger-api/wonderid.mjs.
// The registry is the hub's discovery source of truth; server WONDER_APPS must
// mirror the same slug set (and name/cat/tagline) or cross-app search diverges.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import {
  ROOT,
  readJson,
  readText,
  extractWonderAppSlugs,
  extractImportSpecifiers,
} from "./lib/harness.mjs";

const SLUG_RE = /^[a-z0-9-]+$/;
const HEX6_RE = /^#[0-9a-fA-F]{6}$/;

test("apps-registry.json is valid JSON with numeric version and apps array", () => {
  const raw = readText("assets/apps-registry.json");
  let data;
  assert.doesNotThrow(() => {
    data = JSON.parse(raw);
  }, "assets/apps-registry.json must be valid JSON");
  assert.equal(typeof data.version, "number", `version must be a number, got ${typeof data.version}`);
  assert.ok(Number.isInteger(data.version) && data.version > 0, `version must be a positive integer, got ${data.version}`);
  assert.ok(Array.isArray(data.apps), "apps must be an array");
  assert.ok(data.apps.length > 0, "apps must not be empty");
});

test("every registry app matches the schema (slug, name, cat, tagline, emoji, colors, href, direct)", () => {
  const { apps } = readJson("assets/apps-registry.json");
  for (const app of apps) {
    const where = `app ${JSON.stringify(app.slug ?? app.name ?? "?")}`;
    assert.match(String(app.slug), SLUG_RE, `${where}: slug must match ${SLUG_RE}`);
    for (const field of ["name", "cat", "tagline", "emoji"]) {
      assert.equal(typeof app[field], "string", `${where}: ${field} must be a string`);
      assert.ok(app[field].trim().length > 0, `${where}: ${field} must be non-empty`);
    }
    assert.ok(Array.isArray(app.colors), `${where}: colors must be an array`);
    assert.equal(app.colors.length, 2, `${where}: colors must have exactly 2 entries, got ${app.colors.length}`);
    for (const c of app.colors) {
      assert.match(String(c), HEX6_RE, `${where}: color ${JSON.stringify(c)} must be a 6-digit hex color`);
    }
    assert.equal(app.href, `/?app=${app.slug}`, `${where}: href must be /?app=<slug>`);
    assert.equal(app.direct, `/apps/${app.slug}/index.html`, `${where}: direct must be /apps/<slug>/index.html`);
  }
});

test("slugs and names are unique in the registry", () => {
  const { apps } = readJson("assets/apps-registry.json");
  const slugs = apps.map((a) => a.slug);
  const dupSlug = slugs.find((s, i) => slugs.indexOf(s) !== i);
  assert.equal(dupSlug, undefined, `duplicate slug in apps-registry.json: ${JSON.stringify(dupSlug)}`);
  assert.equal(new Set(slugs).size, slugs.length, "slug count must equal unique slug count");
  const names = apps.map((a) => a.name);
  const dupName = names.find((n, i) => names.indexOf(n) !== i);
  assert.equal(dupName, undefined, `duplicate app name in apps-registry.json: ${JSON.stringify(dupName)}`);
  assert.equal(new Set(names).size, names.length, "name count must equal unique name count");
});

test("every direct target file exists in the repo", () => {
  const { apps } = readJson("assets/apps-registry.json");
  const missing = [];
  for (const app of apps) {
    const abs = path.join(ROOT, app.direct.slice(1));
    if (!existsSync(abs) || !statSync(abs).isFile()) missing.push(`${app.slug}: ${app.direct}`);
  }
  assert.deepEqual(missing, [], `registry direct targets missing on disk:\n${missing.join("\n")}`);
});

test("registry slugs exactly match the apps/ directories that contain index.html", () => {
  const { apps } = readJson("assets/apps-registry.json");
  const dirs = readdirSync(path.join(ROOT, "apps"), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((slug) => existsSync(path.join(ROOT, "apps", slug, "index.html")))
    .sort();
  assert.deepEqual(
    apps.map((a) => a.slug).sort(),
    dirs,
    "registry slug set must equal apps/ dirs with index.html (add/remove app in both places)"
  );
});

test("server wonderid.mjs imports only Node.js built-ins (so it is importable with zero deps)", () => {
  const source = readText("server/yaeger-api/wonderid.mjs");
  const specs = extractImportSpecifiers(source);
  assert.ok(specs.length > 0, "expected wonderid.mjs to import node:crypto");
  for (const spec of specs) {
    assert.ok(
      spec.startsWith("node:"),
      `wonderid.mjs must only import Node built-ins for zero-dependency tests; found ${JSON.stringify(spec)}`
    );
  }
});

test("WONDER_APPS slugs in wonderid.mjs (static parse) match the registry slug set", () => {
  const source = readText("server/yaeger-api/wonderid.mjs");
  const staticSlugs = extractWonderAppSlugs(source);
  assert.ok(staticSlugs.length > 0, "could not statically find any slug in WONDER_APPS — literal shape changed?");
  const { apps } = readJson("assets/apps-registry.json");
  assert.deepEqual(
    [...staticSlugs].sort(),
    apps.map((a) => a.slug).sort(),
    "WONDER_APPS slug set (static) must equal apps-registry.json slug set"
  );
  const dup = staticSlugs.find((s, i) => staticSlugs.indexOf(s) !== i);
  assert.equal(dup, undefined, `duplicate slug inside WONDER_APPS: ${JSON.stringify(dup)}`);
});

test("imported WONDER_APPS matches registry on slug set, name, cat and tagline", async () => {
  const mod = await import("../../server/yaeger-api/wonderid.mjs");
  assert.ok(Array.isArray(mod.WONDER_APPS), "wonderid.mjs must export WONDER_APPS array");
  const { apps } = readJson("assets/apps-registry.json");
  const bySlug = new Map(apps.map((a) => [a.slug, a]));
  assert.deepEqual(
    mod.WONDER_APPS.map((a) => a.slug).sort(),
    apps.map((a) => a.slug).sort(),
    "imported WONDER_APPS slug set must equal registry slug set"
  );
  for (const serverApp of mod.WONDER_APPS) {
    const reg = bySlug.get(serverApp.slug);
    assert.ok(reg, `server app ${serverApp.slug} missing from registry`);
    assert.equal(serverApp.name, reg.name, `${serverApp.slug}: server name must match registry name`);
    assert.equal(serverApp.cat, reg.cat, `${serverApp.slug}: server cat must match registry cat`);
    assert.equal(serverApp.tagline, reg.tagline, `${serverApp.slug}: server tagline must match registry tagline`);
    assert.equal(serverApp.app, serverApp.slug, `${serverApp.slug}: server 'app' field must equal its slug`);
  }
});

test("every registry app is reachable via the WonderID server apps + cross-app search", async () => {
  const { invokeWonder, nextIp } = await import("./lib/harness.mjs");
  const mod = await import("../../server/yaeger-api/wonderid.mjs");
  const { apps } = readJson("assets/apps-registry.json");
  const state = {};
  const reg = await invokeWonder(mod, {
    method: "POST",
    path: "/api/wonder/auth/register",
    body: { email: `registry-${Date.now()}@example.com`, password: "correct-horse-1", name: "Registry" },
    state,
    ip: nextIp(),
  });
  assert.equal(reg.status, 201, `register failed: ${reg.text}`);
  const token = reg.json.token;
  const list = await invokeWonder(mod, { path: "/api/wonder/apps", state, ip: nextIp() });
  assert.equal(list.status, 200);
  for (const app of apps) {
    const hit = list.json.apps.find((a) => a.slug === app.slug);
    assert.ok(hit, `${app.slug} must be served by /api/wonder/apps`);
    assert.equal(hit.tagline, app.tagline, `${app.slug} tagline must match the registry`);
    assert.equal(hit.app, app.slug, `${app.slug} app field must equal its slug`);
    // Cross-app search finds the app by its slug and deep-links correctly.
    const res = await invokeWonder(mod, {
      path: "/api/wonder/search",
      url: "/api/wonder/search?q=" + encodeURIComponent(app.slug),
      token,
      state,
      ip: nextIp(),
    });
    assert.equal(res.status, 200);
    assert.ok(res.json.apps.some((x) => x.slug === app.slug), `search q=${app.slug} must find ${app.slug}`);
  }
});
