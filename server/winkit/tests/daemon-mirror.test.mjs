// apps/winkit/daemon holds byte-identical mirrors of a subset of
// server/winkit/daemon (Pages export / install tree). Drift shipped
// twice: atomic-files missed the exclusive-create + temp-cleanup fix
// and scheduler missed the claimed-job attempts cap, so the apps tree
// ran older, buggier code than the daemon. Every file present in both
// trees must stay byte-identical; server/ is the source of truth.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDaemon = path.join(here, "..", "daemon");
const appsDaemon = path.join(here, "..", "..", "..", "apps", "winkit", "daemon");

function walk(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p, base) : [path.relative(base, p)];
  });
}

test("apps daemon mirrors are byte-identical to server daemon", (t) => {
  if (!fs.existsSync(appsDaemon)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const mirrored = walk(appsDaemon);
  assert.ok(mirrored.length > 0, "apps daemon tree is not empty");
  const drifted = mirrored.filter((rel) => {
    const serverFile = path.join(serverDaemon, rel);
    return !fs.existsSync(serverFile)
      || !fs.readFileSync(serverFile).equals(fs.readFileSync(path.join(appsDaemon, rel)));
  });
  assert.deepEqual(drifted, [], `mirror drift (sync from server/winkit/daemon): ${drifted.join(", ")}`);
});
