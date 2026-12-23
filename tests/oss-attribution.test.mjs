/* Step 98 — OSS adoption and attribution. Measured gap on origin/main
   486833ba: no THIRD_PARTY_NOTICES anywhere, 520+ locked packages per tree
   with license fields nobody scanned, 28 weak-copyleft (LGPL/MPL/CC-BY)
   packages shipped without attribution or a recorded review, and nothing
   fails if a GPL/AGPL/unknown-license package enters the lockfile. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  REVIEWED_EXCEPTIONS, classifyLicense, collectPackages, evaluatePolicy,
  mergePackages, renderNotices,
} from "../ops/scripts/lib/oss-attribution.mjs";

const lock = (pkgs) => ({ lockfileVersion: 3, packages: { "": { name: "winkit" }, ...pkgs } });

test("collectPackages reads pinned version/license/integrity, skips root and links", () => {
  const out = collectPackages(lock({
    "node_modules/react": { version: "19.2.6", license: "MIT", integrity: "sha512-x", resolved: "https://registry.npmjs.org/react/-/react-19.2.6.tgz" },
    "node_modules/a/node_modules/react": { version: "18.0.0", license: "MIT", dev: true },
    "node_modules/local": { resolved: "../local", link: true },
  }), "server");
  assert.equal(out.length, 2);
  assert.deepEqual(out.map((p) => `${p.name}@${p.version}`), ["react@18.0.0", "react@19.2.6"]);
  assert.equal(out[1].integrity, "sha512-x");
  assert.equal(out[1].dev, false);
  assert.equal(out[0].dev, true);
});

test("mergePackages dedupes across trees; prod in any tree is prod", () => {
  const a = collectPackages(lock({ "node_modules/x": { version: "1.0.0", license: "MIT", dev: true } }), "apps");
  const b = collectPackages(lock({ "node_modules/x": { version: "1.0.0", license: "MIT" } }), "server");
  const merged = mergePackages([a, b]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].dev, false);
  assert.deepEqual(merged[0].trees, ["apps", "server"]);
});

test("classifyLicense: permissive allow, weak-copyleft review, strong deny, unknown never passes", () => {
  assert.equal(classifyLicense("MIT").verdict, "allow");
  assert.equal(classifyLicense("Apache-2.0").verdict, "allow");
  assert.equal(classifyLicense("LGPL-3.0-or-later").verdict, "review");
  assert.equal(classifyLicense("MPL-2.0").verdict, "review");
  assert.equal(classifyLicense("GPL-3.0-only").verdict, "deny");
  assert.equal(classifyLicense("AGPL-3.0-only").verdict, "deny");
  assert.equal(classifyLicense("SSPL-1.0").verdict, "deny");
  assert.equal(classifyLicense("").verdict, "unknown");
  assert.equal(classifyLicense(undefined).verdict, "unknown");
  assert.equal(classifyLicense("LicenseRef-Proprietary").verdict, "unknown");
  assert.equal(classifyLicense("SEE LICENSE IN LICENSE.md").verdict, "unknown");
});

test("classifyLicense honours SPDX AND/OR semantics", () => {
  // OR: recipient may choose the permissive branch.
  assert.equal(classifyLicense("(MIT OR GPL-2.0-only)").verdict, "allow");
  assert.equal(classifyLicense("MIT OR Apache-2.0").verdict, "allow");
  // AND: every obligation applies; worst verdict wins.
  assert.equal(classifyLicense("Apache-2.0 AND LGPL-3.0-or-later AND MIT").verdict, "review");
  assert.equal(classifyLicense("MIT AND GPL-3.0-only").verdict, "deny");
  assert.equal(classifyLicense("MIT AND LicenseRef-X").verdict, "unknown");
  assert.equal(classifyLicense("(MIT OR LicenseRef-X) AND Apache-2.0").verdict, "allow");
  assert.equal(classifyLicense("Apache-2.0 WITH LLVM-exception").verdict, "allow");
});

test("evaluatePolicy: deny/unknown/unreviewed-review are violations; exact exception clears review only", () => {
  const pkgs = mergePackages([collectPackages(lock({
    "node_modules/ok": { version: "1.0.0", license: "MIT" },
    "node_modules/weak": { version: "2.0.0", license: "MPL-2.0" },
    "node_modules/strong": { version: "3.0.0", license: "GPL-3.0-only" },
    "node_modules/mystery": { version: "4.0.0" },
  }), "server")]);
  const bare = evaluatePolicy(pkgs, {});
  assert.equal(bare.ok, false);
  assert.deepEqual(bare.violations.map((v) => v.name).sort(), ["mystery", "strong", "weak"]);
  const exc = { "weak@2.0.0": "reviewed", "strong@3.0.0": "cannot clear deny", "mystery@4.0.0": "cannot clear unknown" };
  const withExc = evaluatePolicy(pkgs, exc);
  assert.equal(withExc.ok, false);
  assert.deepEqual(withExc.violations.map((v) => v.name).sort(), ["mystery", "strong"]);
  // A version bump expires the exception: re-review is forced.
  const bumped = mergePackages([collectPackages(lock({
    "node_modules/weak": { version: "2.0.1", license: "MPL-2.0" },
  }), "server")]);
  assert.equal(evaluatePolicy(bumped, exc).ok, false);
});

test("renderNotices is deterministic, sorted, and carries counts + manifest hash", () => {
  const pkgs = mergePackages([collectPackages(lock({
    "node_modules/b": { version: "1.0.0", license: "ISC", integrity: "sha512-b" },
    "node_modules/a": { version: "2.0.0", license: "MIT", dev: true },
  }), "server")]);
  const one = renderNotices(pkgs);
  assert.equal(one, renderNotices([...pkgs].reverse()));
  assert.match(one, /2 packages/);
  assert.match(one, /\| a \| 2\.0\.0 \| MIT \| dev \|/);
  assert.match(one, /manifest-sha256: [0-9a-f]{64}/);
  assert.ok(one.indexOf("| a |") < one.indexOf("| b |"));
});

test("real lockfiles: policy passes only via recorded exceptions, notices file is fresh", () => {
  const pkgs = mergePackages(["apps", "server"].map((tree) =>
    collectPackages(JSON.parse(readFileSync(new URL(`../${tree}/winkit/package-lock.json`, import.meta.url), "utf8")), tree)));
  assert.ok(pkgs.length > 500, `expected >500 locked packages, got ${pkgs.length}`);
  const result = evaluatePolicy(pkgs, REVIEWED_EXCEPTIONS);
  assert.deepEqual(result.violations, []);
  assert.ok(result.counts.review > 0, "weak-copyleft packages must be counted, not hidden");
  const onDisk = readFileSync(new URL("../THIRD_PARTY_NOTICES.md", import.meta.url), "utf8");
  assert.equal(onDisk, renderNotices(pkgs), "THIRD_PARTY_NOTICES.md stale: run node ops/scripts/oss-notices.mjs --write");
});

test("CLI --check exits 0 on the real repo and reports counts", () => {
  const out = execFileSync("node", ["ops/scripts/oss-notices.mjs", "--check"], {
    cwd: new URL("..", import.meta.url), encoding: "utf8",
  });
  assert.match(out, /oss-attribution: \d+ packages/);
  assert.match(out, /violations 0/);
});

test("adopted source entries carry license evidence, a pinned SHA, and existing files", async () => {
  const { ADOPTED_SOURCES } = await import("../ops/scripts/lib/oss-attribution.mjs");
  const { existsSync, readFileSync } = await import("node:fs");
  assert.ok(ADOPTED_SOURCES.length >= 1);
  for (const a of ADOPTED_SOURCES) {
    assert.match(a.pinned, /^[0-9a-f]{40}$/, `${a.name}: pin a full commit SHA`);
    assert.ok(["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC"].includes(a.license), `${a.name}: license not permissive`);
    const licensePath = new URL(`../${a.licenseText}`, import.meta.url);
    assert.ok(existsSync(licensePath), `${a.name}: license text missing`);
    for (const f of a.files) assert.ok(existsSync(new URL(`../${f}`, import.meta.url)), `${a.name}: missing ${f}`);
    const header = readFileSync(new URL(`../${a.files[0]}`, import.meta.url), "utf8").slice(0, 600);
    assert.ok(header.includes(a.pinned) && header.includes(a.license), `${a.name}: source file lacks attribution header`);
  }
});
