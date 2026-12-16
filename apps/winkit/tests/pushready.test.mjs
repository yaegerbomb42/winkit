// Fixture tests for scripts/pushready.mjs — run: node --test tests/pushready.test.mjs
// Temp git repo: base commit = simulated origin/main (via refs/remotes/origin/main),
// one ahead commit (optionally planting a fake secret), one dirty tracked file.
// Asserts: ahead count, secret scan naming file+pattern ONLY (planted value must
// be ABSENT from all tool output), verdict logic. Offline: no fetch, no remote.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "pushready.mjs");
const PLANTED = "ghp_" + "A".repeat(24);

function git(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
}
function makeFixture(t, { plantSecret }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pushready94-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, "apps", "winkit");
  fs.mkdirSync(path.join(app, "src"), { recursive: true });
  fs.writeFileSync(path.join(app, "src", "a.ts"), "export const a = 1;\n");
  fs.writeFileSync(path.join(app, "index.html"), "<html><body>export</body></html>\n");
  git(root, ["init", "-q"]);
  git(root, ["add", "-A"]);
  git(root, ["-c", "user.email=t@t.t", "-c", "user.name=t", "commit", "-qm", "base"]);
  const base = git(root, ["rev-parse", "HEAD"]);
  git(root, ["update-ref", "refs/remotes/origin/main", base]); // simulated remote-tracking ref
  // ahead commit
  fs.writeFileSync(
    path.join(app, "src", "b.ts"),
    plantSecret ? `export const k = "${PLANTED}";\n` : "export const b = 2;\n"
  );
  // ahead commit also refreshes the export, so git-log freshness stays clean
  // and the ONLY verdict driver under test is the secret scan.
  fs.writeFileSync(path.join(app, "index.html"), "<html><body>export v2</body></html>\n");
  git(root, ["add", "-A"]);
  git(root, ["-c", "user.email=t@t.t", "-c", "user.name=t", "commit", "-qm", "ahead commit"]);
  // dirty tracked file (unstaged)
  fs.writeFileSync(path.join(app, "src", "a.ts"), "export const a = 99;\n");
  const run = () => {
    const r = spawnSync(process.execPath, [TOOL, "--repo", root, "--app", "apps/winkit", "--upstream", "origin/main", "--json"], {
      cwd: root, encoding: "utf8", timeout: 60_000,
    });
    return r;
  };
  return { root, run };
}

test("planted secret in ahead commit: detected by file+pattern only, NO-GO, value absent from output", (t) => {
  const fx = makeFixture(t, { plantSecret: true });
  const r = fx.run();
  assert.equal(r.status, 1, "NO-GO must exit 1; got: " + r.stdout + r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ahead, 1);
  assert.equal(out.behind, 0);
  assert.equal(out.commitsAhead.length, 1);
  assert.equal(out.secretHits.length, 1);
  assert.equal(out.secretHits[0].patternType, "github-token");
  assert.equal(out.secretHits[0].file, "apps/winkit/src/b.ts");
  assert.equal(out.verdict.verdict, "NO-GO");
  assert.ok(out.verdict.blockers.some((b) => /secret-pattern/.test(b)), JSON.stringify(out.verdict.blockers));
  // THE redaction assertion: the planted value appears NOWHERE in tool output
  assert.ok(!r.stdout.includes(PLANTED), "planted secret leaked into JSON output!");
  assert.ok(!r.stderr.includes(PLANTED), "planted secret leaked into stderr!");
  // dirty tracked src file grouped, not pushed
  assert.ok(out.tree.groups.srcDirty.includes("apps/winkit/src/a.ts"));
});

test("clean ahead commit: no hits, not NO-GO (GO-WITH-NOTES from offline/dirty notes)", (t) => {
  const fx = makeFixture(t, { plantSecret: false });
  const r = fx.run();
  const out = JSON.parse(r.stdout);
  assert.equal(out.ahead, 1);
  assert.equal(out.secretHits.length, 0);
  assert.notEqual(out.verdict.verdict, "NO-GO");
  assert.equal(out.exportFreshness.committedFresh, true);
});
