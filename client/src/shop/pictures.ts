import * as THREE from "three";
import { FL, type EntitySample } from "@winkit/shared";
import { Soldier } from "../render/soldier";

/** Photographs one soldier in any skin with the game's own renderer, a few for each picture on screen so that nothing stutters. */
const W = 150, H = 220, A_FRAME = 2, STILL: EntitySample = { id: 0, flags: FL.grounded, x: 0, y: 0, z: 0, yaw: 0.35, pitch: 0, eye: 1.64, weapon: 0, size: 1 } as EntitySample;
export interface Painter { /** Paints every canvas in here that names a skin. */ paint(root: ParentNode): void }

export function painter(r: THREE.WebGLRenderer, env: THREE.Texture | null, pbr: boolean): Painter {
  const rt = new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType, samples: 4 }), scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(30, W / H, 0.1, 20), px = new Uint16Array(W * H * 4), s = new Soldier(pbr), f = THREE.DataUtils.fromHalfFloat;
  const key = new THREE.DirectionalLight(0xfff0dc, 2.6); key.position.set(2, 4, -4); scene.environment = env; scene.add(key, new THREE.HemisphereLight(0xdfe8f0, 0x6a6258, 1.2), s.root); cam.position.set(1.15, 1.3, -3.6); cam.lookAt(0, 0.92, 0);
  for (let i = 0; i < 20; i++) s.update(STILL, 0.05); // Into its stance
  const tone = (v: number): number => 255 * Math.min(1, v / (1 + v * 0.35)) ** (1 / 2.2);
  const shoot = (c: HTMLCanvasElement): void => {
    const was = r.getClearAlpha(), before = r.getRenderTarget(), x = c.getContext("2d"); if (!x) return;
    s.setSkin(Number(c.dataset.skin)); r.setClearAlpha(0); r.setRenderTarget(rt); r.clear(); r.render(scene, cam); r.readRenderTargetPixels(rt, 0, 0, W, H, px); r.setRenderTarget(before); r.setClearAlpha(was);
    const im = x.createImageData(W, H); for (let y = 0; y < H; y++) for (let q = 0; q < W; q++) { const a = ((H - 1 - y) * W + q) * 4, o = (y * W + q) * 4, al = Math.min(1, f(px[a + 3]!)); for (let n = 0; n < 3; n++) im.data[o + n] = tone(f(px[a + n]!) / Math.max(al, 0.05)); im.data[o + 3] = al * 255; }
    x.putImageData(im, 0, 0); c.dataset.done = "1";
  };
  let line: HTMLCanvasElement[] = [], running = false;
  const step = (): void => { line = line.filter((c) => c.isConnected && !c.dataset.done); for (const c of line.slice(0, A_FRAME)) shoot(c); running = line.length > A_FRAME; if (running) requestAnimationFrame(step); };
  return { paint: (root) => { line = [...line, ...root.querySelectorAll<HTMLCanvasElement>("canvas[data-skin]:not([data-done])")]; if (!running && line.length) { running = true; requestAnimationFrame(step); } } };
}
