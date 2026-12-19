// Drift check: apps/winkit (Pages export) vs server/winkit (daemon source).
// Usage: node apps/winkit/smoke/check-drift.mjs [--strict-daemon]
// Exit 1 if src trees differ. Daemon-bundle drift (public/winkit.mjs +
// daemon/ + shared/) is always REPORTED — it was previously invisible,
// which is how the export bundle went stale (missing continuity /
// persistent / library modules) while this check said IN SYNC.
// --strict-daemon also exits 1 on daemon drift, for use once the bundle
// sync + catchgate triage (HIGH 12 -> 145, see PR notes) has landed;
// until then it must not silently pass as "in sync" either.
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
const repo = new URL("../../..", import.meta.url).pathname;
const strictDaemon = process.argv.includes("--strict-daemon");
async function walk(dir, base = dir, out = new Map()) {
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = join(dir, e.name);
    if (e.isDirectory()) await walk(p, base, out);
    else out.set(relative(base, p), await readFile(p, "utf8").catch(() => ""));
  }
  return out;
}
async function diffTrees(rel) {
  const [a, b] = await Promise.all([
    walk(join(repo, "apps/winkit", rel)), walk(join(repo, "server/winkit", rel))]);
  const differing = [];
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    if (a.get(k) !== b.get(k)) differing.push(k);
  }
  return { differing: differing.sort(), exportCount: a.size, daemonCount: b.size };
}
const src = await diffTrees("src");
const daemon = await diffTrees("daemon");
const shared = await diffTrees("shared");
const [exportBundle, daemonBundle] = await Promise.all([
  readFile(join(repo, "apps/winkit/public/winkit.mjs"), "utf8").catch(() => ""),
  readFile(join(repo, "server/winkit/public/winkit.mjs"), "utf8").catch(() => ""),
]);
const bundleDiffers = exportBundle !== daemonBundle;
const daemonDrift = daemon.differing.length + shared.differing.length + (bundleDiffers ? 1 : 0);
const ver = async p => JSON.parse(await readFile(join(repo, p), "utf8")).version;
console.log(`export version ${await ver("apps/winkit/package.json")} · daemon version ${await ver("server/winkit/package.json")}`);
console.log(`src files differing: ${src.differing.length} (export ${src.exportCount}, daemon ${src.daemonCount})`);
console.log(`daemon files differing: ${daemon.differing.length} (export ${daemon.exportCount}, daemon ${daemon.daemonCount})${daemon.differing.length ? " — " + daemon.differing.join(", ") : ""}`);
console.log(`shared files differing: ${shared.differing.length} (export ${shared.exportCount}, daemon ${shared.daemonCount})${shared.differing.length ? " — " + shared.differing.join(", ") : ""}`);
console.log(`public/winkit.mjs bundle: ${bundleDiffers ? `DIFFERS (export ${exportBundle.length} chars, daemon ${daemonBundle.length} chars)` : "identical"}`);
if (src.differing.length) console.log("DRIFT: rebuild Pages export from daemon source");
else if (daemonDrift) console.log("SRC IN SYNC · DAEMON DRIFT: export bundle/modules are stale vs server/winkit — sync requires catchgate triage (do not rubber-stamp --force-new)");
else console.log("IN SYNC");
process.exit(src.differing.length || (strictDaemon && daemonDrift) ? 1 : 0);
