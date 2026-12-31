import type { Sheet } from "../ui/sheet.ts";
import type { TileData } from "./ground.ts";
import type { Ask } from "./work.ts";
type Todo = { q: { light: [number, number] } | { tile: [number, number, number] } | { sheet: [number, number, number, number, number] } | { plants: [number, number] } | { under: [number, number] }; ok: (r: never) => void; no: (e: Error) => void };
/** A few workers and one queue. A tile goes first, since somebody is about to stand on it. */
export class Workers {
  private all: Worker[] = []; private idle: Worker[] = []; private todo: Todo[] = []; private open = new Map<number, Todo>(); private n = 0;
  constructor(count = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 2))) { for (let i = 0; i < count; i++) { const w = new Worker(new URL("./work.ts", import.meta.url), { type: "module" }); w.onmessage = (e: MessageEvent<{ n: number; r: never }>) => { const t = this.open.get(e.data.n); this.open.delete(e.data.n); this.idle.push(w); t?.ok(e.data.r); this.next(); }; w.onerror = (e) => { for (const t of this.open.values()) t.no(new Error(e.message || "The map maker stopped.")); this.open.clear(); }; this.all.push(w); this.idle.push(w); } }
  private next(): void { while (this.idle.length && this.todo.length) { const w = this.idle.pop()!, t = this.todo.shift()!, n = ++this.n; this.open.set(n, t); w.postMessage({ n, ...t.q } as Ask); } }
  tile(tx: number, tz: number, size: number): Promise<TileData> { return new Promise((ok, no) => { const i = this.todo.findIndex((t) => !("tile" in t.q)), t: Todo = { q: { tile: [tx, tz, size] }, ok: ok as never, no }; if (i < 0) this.todo.push(t); else this.todo.splice(i, 0, t); this.next(); }); }
  plants(i: number, j: number): Promise<Float32Array> { return new Promise((ok, no) => { this.todo.push({ q: { plants: [i, j] }, ok: ok as never, no }); this.next(); }); }
  light(i: number, j: number): Promise<Uint8Array> { return new Promise((ok, no) => { this.todo.push({ q: { light: [i, j] }, ok: ok as never, no }); this.next(); }); }
  under(i: number, j: number): Promise<Float32Array[]> { return new Promise((ok, no) => { this.todo.push({ q: { under: [i, j] }, ok: ok as never, no }); this.next(); }); }
  sheet(x: number, z: number, step: number, w: number, h: number): Promise<Sheet> { return new Promise((ok, no) => { this.todo.push({ q: { sheet: [x, z, step, w, h] }, ok: ok as never, no }); this.next(); }); }
  stop(): void { for (const w of this.all) w.terminate(); }
}
