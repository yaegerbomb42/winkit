/* Works out how much sun and sky reaches every vertex of both maps, one process per CPU core. */
import { fork } from "node:child_process";
import { writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { mapAt, WorldPhysics, bakeLighting, buildMapMeshes, initPhysics } from "@winkit/shared";

const size = (i: number) => buildMapMeshes(mapAt(i)).map((m) => m.position.length / 3);
/** Splits the meshes into runs with about the same number of vertices. */
function split(sizes: number[], parts: number) { const total = sizes.reduce((a, b) => a + b, 0), out: number[][] = Array.from({ length: parts }, () => []); let n = 0; sizes.forEach((s, i) => { out[Math.min(parts - 1, Math.floor((n / total) * parts))]!.push(i); n += s; }); return out; }

if (process.argv.length > 4 && process.send) { // ---- One share of the work
  await initPhysics(); const [map, part, parts] = process.argv.slice(2).map(Number) as [number, number, number], m = mapAt(map), meshes = buildMapMeshes(m);
  const mine = split(meshes.map((x) => x.position.length / 3), parts)[part]!; process.send(bakeLighting(m, mine.map((i) => meshes[i]!), new WorldPhysics(m), m.large ? 24 : 48), () => process.exit(0));
} else {
  const cores = Math.max(1, availableParallelism());
  for (let i = 0; i < 2; i++) {
    const t = performance.now(), sizes = size(i), verts = sizes.reduce((a, b) => a + b, 0);
    const parts = await Promise.all(Array.from({ length: cores }, (_, k) => new Promise<Uint8Array>((ok, no) => { let got: Uint8Array | null = null; const c = fork(fileURLToPath(import.meta.url), [i, k, cores].map(String), { serialization: "advanced" }); c.on("message", (b) => (got = b as Uint8Array)); c.on("exit", (code) => (got ? ok(got) : no(new Error(`Baking stopped with code ${code}`)))); })));
    const data = Buffer.concat(parts); if (data.length !== verts * 2) throw new Error("The parts do not add up");
    writeFileSync(new URL(`../client/public/${mapAt(i).id}.light`, import.meta.url), data);
    console.log(`${mapAt(i).name}: ${verts} vertices, ${sizes.length} meshes, ${mapAt(i).boxes.length} boxes in ${((performance.now() - t) / 1000).toFixed(1)} s (${(data.length / 1024).toFixed(0)} KB)`);
  }
}
