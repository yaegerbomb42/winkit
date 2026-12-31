import { makeWorld } from "../../../shared/src/world.ts";
import { makeTile } from "./ground.ts";
import { sheet } from "../ui/sheet.ts";
/** Ground and map sheets are worked out here, off the thread that draws. */
const w = makeWorld();
export type Ask = { n: number; tile: [number, number, number] } | { n: number; sheet: [number, number, number, number, number] };
onmessage = (e: MessageEvent<Ask>) => {
  const m = e.data; if ("tile" in m) { const t = makeTile(w, ...m.tile); postMessage({ n: m.n, r: t }, { transfer: [t.pos.buffer, t.nor.buffer, t.kind.buffer, t.index.buffer] }); } else { const s = sheet(w.terrain, ...m.sheet); postMessage({ n: m.n, r: s }, { transfer: [s.h.buffer, s.kind.buffer] }); }
};
