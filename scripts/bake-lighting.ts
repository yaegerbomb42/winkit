/* Works out how much sun and sky reaches every vertex of every map, one process per CPU core. */
import { fork } from "node:child_process";
import { writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { WorldPhysics, bakeLighting, buildMapMeshes, initPhysics, mapById, MAP_IDS, type MapId } from "@winkit/shared";

const SKY_RAYS = 24;
/** Splits the meshes into runs with about the same number of vertices. */
function split(sizes: number[], parts: number) { const total = sizes.reduce((a, b) => a + b, 0), out: number[][] = Array.from({ length: parts }, () => []); let n = 0; sizes.forEach((s, i) => { out[Math.min(parts - 1, Math.floor((n / total) * parts))]!.push(i); n += s; }); return out; }

const prepare = (id: MapId) => { const map = mapById(id), meshes = buildMapMeshes(map); return { map, meshes, sizes: meshes.map((m) => m.position.length / 3) }; };

if (process.argv.length > 4 && process.send) { // ---- One share of the work
  await initPhysics(); const [part, parts] = process.argv.slice(3).map(Number) as [number, number], { map, meshes, sizes } = prepare(process.argv[2] as MapId);
  process.send(bakeLighting(map, split(sizes, parts)[part]!.map((i) => meshes[i]!), new WorldPhysics(map), SKY_RAYS), () => process.exit(0));
} else for (const id of MAP_IDS) {
  const { map, sizes } = prepare(id), cores = Math.max(1, availableParallelism()), t = performance.now(), verts = sizes.reduce((a, b) => a + b, 0);
  const parts = await Promise.all(Array.from({ length: cores }, (_, k) => new Promise<Uint8Array>((ok, no) => { let got: Uint8Array | null = null; const c = fork(fileURLToPath(import.meta.url), [id, k, cores].map(String), { serialization: "advanced" }); c.on("message", (b) => (got = b as Uint8Array)); c.on("exit", (code) => (got ? ok(got) : no(new Error(`Baking stopped with code ${code}`)))); })));
  const data = Buffer.concat(parts); if (data.length !== verts * 2) throw new Error("The parts do not add up");
  writeFileSync(new URL(`../client/public/${map.id}.light`, import.meta.url), data);
  console.log(`${map.name}: ${verts} vertices, ${sizes.length} meshes, ${map.boxes.length} boxes in ${((performance.now() - t) / 1000).toFixed(1)} s (${(data.length / 1024).toFixed(0)} KB)`);
}
