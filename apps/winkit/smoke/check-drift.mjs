// Drift check: apps/winkit (Pages export) vs server/winkit (daemon source).
// Usage: node apps/winkit/smoke/check-drift.mjs   Exit 1 if src trees differ.
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
const repo = new URL("../../..", import.meta.url).pathname;
async function walk(dir, base = dir, out = new Map()) {
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = join(dir, e.name);
    if (e.isDirectory()) await walk(p, base, out);
    else out.set(relative(base, p), await readFile(p, "utf8").catch(() => ""));
  }
  return out;
}
const [a, b] = await Promise.all([
  walk(join(repo, "apps/winkit/src")), walk(join(repo, "server/winkit/src"))]);
let diff = 0;
for (const k of new Set([...a.keys(), ...b.keys()])) if (a.get(k) !== b.get(k)) diff++;
const ver = async p => JSON.parse(await readFile(join(repo, p), "utf8")).version;
console.log(`export version ${await ver("apps/winkit/package.json")} · daemon version ${await ver("server/winkit/package.json")}`);
console.log(`src files differing: ${diff} (export ${a.size}, daemon ${b.size})`);
console.log(diff ? "DRIFT: rebuild Pages export from daemon source" : "IN SYNC");
process.exit(diff ? 1 : 0);
