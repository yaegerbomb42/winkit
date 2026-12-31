import { makeWorld } from "../../../shared/src/world.ts";
import { makeTile } from "./ground.ts";
import { sheet } from "../ui/sheet.ts";
import { plantChunk } from "./plantdata.ts";
import { underIn } from "../../../shared/src/flora.ts";
/** Ground and map sheets are worked out here, off the thread that draws. */
const w = makeWorld();
export type Ask = { n: number; tile: [number, number, number] } | { n: number; sheet: [number, number, number, number, number] } | { n: number; plants: [number, number] } | { n: number; under: [number, number] };
onmessage = (e: MessageEvent<Ask>) => {
  const m = e.data; if ("tile" in m) { const t = makeTile(w, ...m.tile); postMessage({ n: m.n, r: t }, { transfer: [t.pos.buffer, t.nor.buffer, t.kind.buffer, t.index.buffer] }); } else if ("plants" in m) { const p = plantChunk(w.terrain, ...m.plants); postMessage({ n: m.n, r: p }, { transfer: [p.buffer] }); } else if ("under" in m) { const l = underIn(w.terrain, (x, z) => w.ground.at(x, z), ...m.under); postMessage({ n: m.n, r: l }, { transfer: l.map((q) => q.buffer) }); } else { const s = sheet(w.terrain, ...m.sheet); postMessage({ n: m.n, r: s }, { transfer: [s.h.buffer, s.kind.buffer] }); }
};
