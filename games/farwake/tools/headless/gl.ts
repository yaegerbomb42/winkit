// Draws the real renderer without a browser: WebGL 2 from headless-gl (ANGLE), pictures from @napi-rs/canvas.
// Neither is a dependency of the game. Set FARWAKE_TOOLS to a folder whose node_modules has gl@10 and @napi-rs/canvas.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as THREE from "three";
import { files } from "../../client/src/render/files.ts";

const need = createRequire(`${process.env.FARWAKE_TOOLS ?? "/home/claude/tools"}/x.js`), createGL = need("gl") as (w: number, h: number, a: object, o: object) => WebGL2RenderingContext, canvas = need("@napi-rs/canvas") as { createCanvas(w: number, h: number): { getContext(k: "2d"): CanvasRenderingContext2D; toBuffer(t: string, q?: number): Buffer }; loadImage(b: Buffer): Promise<{ width: number; height: number }> };
const PUB = new URL("../../client/public/", import.meta.url);
files.bytes = async (p) => { const b = readFileSync(new URL(p, PUB)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; };
files.pixels = async (p, size) => { const im = await canvas.loadImage(readFileSync(new URL(p, PUB))), w = size ?? im.width, h = size ?? im.height, c = canvas.createCanvas(w, h), g = c.getContext("2d"); g.drawImage(im as never, 0, 0, w, h); const d = g.getImageData(0, 0, w, h); return { width: w, height: h, data: d.data }; };

export function renderer(w: number, h: number): THREE.WebGLRenderer {
  const gl = createGL(w, h, { antialias: false, alpha: false }, { contextType: "webgl2" }); if (!gl) throw new Error("No WebGL 2 here"); const el = { width: w, height: h, style: {}, addEventListener() {}, removeEventListener() {}, getContext: () => gl, clientWidth: w, clientHeight: h };
  const r = new THREE.WebGLRenderer({ canvas: el as unknown as HTMLCanvasElement, context: gl, antialias: false }); r.debug.onShaderError = (g, p, vs, fs) => { const log = (s: WebGLShader): string => g.getShaderInfoLog(s) ?? "", src = (g.getShaderSource(fs) ?? "").split("\n"), l = log(fs), at = Number(/0:(\d+)/.exec(l)?.[1] ?? 0); console.error("SHADER", g.getProgramInfoLog(p), log(vs).slice(0, 600), l.slice(0, 900), "\n", src.slice(Math.max(0, at - 3), at + 2).join("\n").slice(0, 1500)); process.exitCode = 1; }; return r;
}
/** Reads a finished target back and writes it as a picture. */
export function save(r: THREE.WebGLRenderer, t: THREE.WebGLRenderTarget, file: string): void {
  const w = t.width, h = t.height, px = new Uint8Array(w * h * 4); r.readRenderTargetPixels(t, 0, 0, w, h, px); const c = canvas.createCanvas(w, h), g = c.getContext("2d"), im = g.createImageData(w, h); for (let j = 0; j < h; j++) im.data.set(px.subarray((h - 1 - j) * w * 4, (h - j) * w * 4), j * w * 4); for (let i = 3; i < im.data.length; i += 4) im.data[i] = 255; g.putImageData(im, 0, 0); writeFileSync(file, file.endsWith(".png") ? c.toBuffer("image/png") : c.toBuffer("image/jpeg", 88));
}
