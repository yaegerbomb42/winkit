import * as THREE from "three";
import { WEAPONS, WP } from "@winkit/shared";
import { NUT } from "./oddities";
import { held } from "./weapons";

/** Photographs of the actual models for the weapon menu, so nothing has to be drawn twice. */
export function portraits(r: THREE.WebGLRenderer, env: THREE.Texture | null, pbr: boolean): string[] {
  const W = 360, H = 170, rt = new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType, samples: 4 }), scene = new THREE.Scene(), cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 10), px = new Uint16Array(W * H * 4), was = r.getClearAlpha();
  scene.environment = env; const key = new THREE.DirectionalLight(0xfff0dc, 3.4), rim = new THREE.DirectionalLight(0x9fc4e8, 2.2); key.position.set(2, 3, 1.5); rim.position.set(1, 1, -3); scene.add(key, rim, new THREE.HemisphereLight(0xdfe8f0, 0x6a6258, 1.6)); cam.position.set(3, 0, 0); r.setClearAlpha(0);
  const out = WEAPONS.map((_, i) => {
    const h = held(i, pbr), old = h.root.parent, g = new THREE.Group(); h.string?.(i === WP.crossbow || i === WP.quarrel ? NUT : -0.34); g.add(h.root); g.rotation.set(0, 0.35, 0); if (h.axe) g.rotation.set(-0.9, 0.35, 0); if (i === 2) g.rotation.set(-1.15, 0.2, 0); scene.add(g); g.updateMatrixWorld(true); // Forward points left on screen
    const b = new THREE.Box3().setFromObject(g), c = b.getCenter(new THREE.Vector3()), s = b.getSize(new THREE.Vector3()), k = Math.max(s.z / W, s.y / H) * 0.54; cam.left = -W * k; cam.right = W * k; cam.top = H * k; cam.bottom = -H * k; cam.position.set(3, c.y, c.z); cam.lookAt(0, c.y, c.z); cam.updateProjectionMatrix();
    r.setRenderTarget(rt); r.clear(); r.render(scene, cam); r.readRenderTargetPixels(rt, 0, 0, W, H, px); scene.remove(g); old?.add(h.root);
    const cv = document.createElement("canvas"); cv.width = W; cv.height = H; const x = cv.getContext("2d")!, im = x.createImageData(W, H), f = THREE.DataUtils.fromHalfFloat;
    for (let y = 0; y < H; y++) for (let q = 0; q < W; q++) { const a = ((H - 1 - y) * W + q) * 4, o = (y * W + q) * 4, al = Math.min(1, f(px[a + 3]!)); for (let n = 0; n < 3; n++) { const v = f(px[a + n]!) / Math.max(al, 0.05); im.data[o + n] = 255 * Math.min(1, v / (1 + v * 0.35)) ** (1 / 2.2); } im.data[o + 3] = al * 255; }
    x.putImageData(im, 0, 0); return cv.toDataURL();
  });
  r.setRenderTarget(null); r.setClearAlpha(was); rt.dispose(); return out;
}
