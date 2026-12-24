// apps/winkit/daemon holds byte-identical mirrors of a subset of
// server/winkit/daemon (Pages export / install tree). Drift shipped
// twice: atomic-files missed the exclusive-create + temp-cleanup fix
// and scheduler missed the claimed-job attempts cap, so the apps tree
// ran older, buggier code than the daemon. Every file present in both
// trees must stay byte-identical; server/ is the source of truth.
//
// 2026-12-23 full mirror audit (lane/mirror-guard-0552): daemon,
// shared and src common files were at zero drift, but only daemon
// was guarded — shared/src could drift green the same way. The
// guard now covers all three. Remaining known drift is deliberate
// or separately owned: public/winkit.mjs (server is the superset
// gateway), vm/* (sync PR), tests/* and scripts/* (26 + 8 files,
// mixed direction — union per file, do not blanket-copy).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.join(here, "..");
const appsRoot = path.join(here, "..", "..", "..", "apps", "winkit");

function walk(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p, base) : [path.relative(base, p)];
  });
}

// strict: every apps file must exist byte-identical in server (daemon).
// common-only: files present in both must be byte-identical; tree-only
// files are allowed (server-only shared modules, apps-only export src).
function drift(tree, { strict }) {
  const serverTree = path.join(serverRoot, tree);
  const appsTree = path.join(appsRoot, tree);
  const mirrored = walk(appsTree);
  assert.ok(mirrored.length > 0, `apps ${tree} tree is not empty`);
  return mirrored.filter((rel) => {
    const serverFile = path.join(serverTree, rel);
    if (!fs.existsSync(serverFile)) return strict;
    return !fs.readFileSync(serverFile).equals(fs.readFileSync(path.join(appsTree, rel)));
  });
}

test("apps daemon mirrors are byte-identical to server daemon", (t) => {
  if (!fs.existsSync(path.join(appsRoot, "daemon"))) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const drifted = drift("daemon", { strict: true });
  assert.deepEqual(drifted, [], `mirror drift (sync from server/winkit/daemon): ${drifted.join(", ")}`);
});

for (const tree of ["shared", "src"]) {
  test(`apps ${tree} common files are byte-identical to server ${tree}`, (t) => {
    if (!fs.existsSync(path.join(appsRoot, tree))) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
    const drifted = drift(tree, { strict: false });
    assert.deepEqual(drifted, [], `mirror drift (sync from server/winkit/${tree}): ${drifted.join(", ")}`);
  });
}
