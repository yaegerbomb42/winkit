// Sanity tests for assets/apps-registry.json (the hub's app registry).
// Hard failure ONLY for broken links: a registry `direct` path that does not
// exist on disk. App directories missing from the registry are reported as
// informational output, never failures (several apps are in flight on other
// branches), and entries without a `direct` path are treated as intentional
// hub-only/non-app entries.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const REGISTRY_PATH = join(ROOT, "assets", "apps-registry.json");
const registry = JSON.parse(readFileSync(REGISTRY_PATH, "utf8"));

function repoPath(p) {
  return join(ROOT, String(p).replace(/^\//, "").split(/[?#]/)[0]);
}

test("registry parses with a version and a non-empty apps list", () => {
  assert.equal(registry.version, 1);
  assert.ok(Array.isArray(registry.apps), "apps is an array");
  assert.ok(registry.apps.length > 0, "registry lists at least one app");
  const slugs = registry.apps.map((a) => a.slug);
  assert.equal(new Set(slugs).size, slugs.length, "slugs are unique");
});

test("every registry direct link points at an existing file (broken link = failure)", () => {
  let checked = 0;
  for (const app of registry.apps) {
    if (!app.direct) {
      console.log(`[apps-registry] ${app.slug}: no direct path (treated as non-app/hub-only entry)`);
      continue;
    }
    assert.ok(existsSync(repoPath(app.direct)), `${app.slug}: registry direct link is broken: ${app.direct}`);
    checked++;
  }
  assert.ok(checked > 0, "at least one direct link was checked");
});

test("informational: app directories missing from the registry are listed, not failed", () => {
  const appsDir = join(ROOT, "apps");
  const dirs = readdirSync(appsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  const slugs = new Set(registry.apps.map((a) => a.slug));
  const missing = dirs.filter((d) => !slugs.has(d));
  console.log(`[apps-registry] app dirs not in registry (informational): ${missing.length ? missing.join(", ") : "(none)"}`);
  // Deliberately no assertion on `missing`: new apps land before they are registered.
  assert.ok(Array.isArray(missing));
});
