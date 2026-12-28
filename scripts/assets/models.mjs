/*
 * Packs the scanned models for the game: node scripts/assets/models.mjs <folder with one folder per Poly Haven model>
 *   <name>.bin         indexed and quantised, for the first-person view and for items on the ground
 *   <name>_world.bin   simplified and coloured per vertex, so it joins the soldier's draw call
 *   <name>_*.webp      colour, normal and roughness/metalness; models with two materials get both side by side
 */
import http from "node:http"; import { readFile, writeFile } from "node:fs/promises"; import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright"), root = new URL("../../", import.meta.url), src = process.argv[2];
const page = `<script type="importmap">{"imports":{"three":"/n/build/three.module.js","three/":"/n/"}}</script><script type="module">
import * as T from "three"; import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js"; import { mergeGeometries, mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js"; import { SimplifyModifier } from "three/examples/jsm/modifiers/SimplifyModifier.js";
const RY = (a) => new T.Matrix4().makeRotationY(a), MV = (x, y, z) => new T.Matrix4().makeTranslation(x, y, z);
// Weapons end up pointing along -Z with the grip at the origin; items keep their feet on the ground.
const MODELS = [
  { file: "bolt_action_rifle_7_62", name: "sniper", size: 1024, m: RY(Math.PI / 2).multiply(MV(0.345, 0.004, 0)), skip: /bullet|glass/, split: { sniper_bolt: /_bolt_[ab](_|$)/ }, far: 0.87 },
  { file: "hatchet", name: "axe", size: 512, m: new T.Matrix4().makeScale(1.35, 1.35, 1.35).multiply(RY(Math.PI)), skip: /^$/, split: {}, far: 0.82 },
  { file: "medical_box", name: "med", size: 512, m: new T.Matrix4(), skip: /^$/, split: {}, far: 0 },
  { file: "ammo_box", name: "armor", size: 512, m: new T.Matrix4().makeScale(1.5, 1.5, 1.5), skip: /^$/, split: {}, far: 0 },
];
const pack = (list) => { const q = mergeVertices(mergeGeometries(list), 1e-5), n = q.attributes.position.count, k = q.index.count; if (n > 65535) throw new Error("too many vertices"); const b = new ArrayBuffer(8 + n * 14 + k * 2), v = new DataView(b); v.setUint32(0, n, true); v.setUint32(4, k, true); let o = 8;
  for (const x of q.attributes.position.array) { v.setInt16(o, Math.round(x * 32000), true); o += 2; } for (const x of q.attributes.uv.array) { v.setUint16(o, Math.round(Math.min(1, Math.max(0, x)) * 65535), true); o += 2; } for (let i = 0; i < n; i++) { for (let j = 0; j < 3; j++) v.setInt8(o++, Math.round(q.attributes.normal.array[i * 3 + j] * 127)); v.setInt8(o++, 0); } for (const x of q.index.array) { v.setUint16(o, x, true); o += 2; } return new Uint8Array(b); };
/** Drops triangles that welding squashed flat. */
const solid = (q) => { const g = q.index ? q : mergeVertices(q, 1e-6), a = g.index.array, k = []; for (let i = 0; i < a.length; i += 3) if (a[i] !== a[i + 1] && a[i + 1] !== a[i + 2] && a[i] !== a[i + 2]) k.push(a[i], a[i + 1], a[i + 2]); g.setIndex(k); return g; };
const files = {}, info = {};
for (const s of MODELS) {
  const g = (await new GLTFLoader().loadAsync("/d/" + s.file + "/" + s.file + ".gltf")).scene; g.updateMatrixWorld(true); const sheets = [], parts = { [s.name]: [] }; for (const k of Object.keys(s.split)) parts[k] = [];
  g.traverse((m) => { if (!m.isMesh || s.skip.test(m.name) || s.skip.test(m.material.name)) return; let i = sheets.indexOf(m.material.name.replace(/_glass$/, "")); if (i < 0) i = sheets.push(m.material.name) - 1; const q = m.geometry.clone().applyMatrix4(m.matrixWorld).applyMatrix4(s.m); for (const k of Object.keys(q.attributes)) if (!["position", "normal", "uv"].includes(k)) q.deleteAttribute(k); const f = q.index ? q.toNonIndexed() : q; f.userData.sheet = i; sheets[i + "m"] = m.material; const to = Object.entries(s.split).find(([, r]) => r.test(m.name)); parts[to ? to[0] : s.name].push(f); });
  const N = sheets.length; for (const l of Object.values(parts)) for (const f of l) { const u = f.attributes.uv; for (let i = 0; i < u.count; i++) u.setXY(i, ((u.getX(i) % 1 + 1) % 1 + f.userData.sheet) / N, (u.getY(i) % 1 + 1) % 1); }
  const draw = (key) => { const c = document.createElement("canvas"); c.width = s.size * N; c.height = s.size; const x = c.getContext("2d", { willReadFrequently: true }); for (let i = 0; i < N; i++) { const im = sheets[i + "m"][key].image; x.drawImage(im, i * s.size, 0, s.size, s.size); } return c; };
  const webp = async (c, q) => new Uint8Array(await (await new Promise((r) => c.toBlob(r, "image/webp", q))).arrayBuffer()), color = draw("map");
  files[s.name + "_color.webp"] = await webp(color, 0.8); files[s.name + "_normal.webp"] = await webp(draw("normalMap"), 0.72); files[s.name + "_orm.webp"] = await webp(draw("roughnessMap"), 0.6);
  for (const [k, l] of Object.entries(parts)) { files[k + ".bin"] = pack(l); const b = new T.Box3(); for (const q of l) { q.computeBoundingBox(); b.union(q.boundingBox); } info[k] = [b.min.toArray(), b.max.toArray()].flat().map((v) => +v.toFixed(3)); }
  if (!s.far) continue;
  // Simplified copy: weld by position, collapse edges, then read each corner's colour from the texture
  const W = 512, cv = document.createElement("canvas"); cv.width = W * N; cv.height = W; const cx = cv.getContext("2d"); cx.drawImage(color, 0, 0, W * N, W); const px = cx.getImageData(0, 0, W * N, W).data;
  const all = mergeGeometries(Object.values(parts).flat()), P = all.attributes.position.array, U = all.attributes.uv.array, w = all.clone(); w.deleteAttribute("uv"); w.deleteAttribute("normal"); const welded = solid(mergeVertices(w, 2.5e-3)), simple = await new SimplifyModifier().modify(welded, Math.floor(welded.attributes.position.count * s.far)), low = solid(simple).toNonIndexed(), L = low.attributes.position.array, tris = L.length / 9, far = new ArrayBuffer(4 + tris * 30), fv = new DataView(far); fv.setUint32(0, tris * 3, true);
  for (let i = 0; i < tris * 3; i++) { let best = 1e9, at = 0; for (let j = 0; j < P.length; j += 3) { const d = (P[j] - L[i * 3]) ** 2 + (P[j + 1] - L[i * 3 + 1]) ** 2 + (P[j + 2] - L[i * 3 + 2]) ** 2; if (d < best) { best = d; at = j / 3; } } const c = (Math.floor(U[at * 2 + 1] * (W - 1)) * W * N + Math.floor(U[at * 2] * (W * N - 1))) * 4; for (let j = 0; j < 3; j++) { fv.setInt16(4 + i * 10 + j * 2, Math.round(L[i * 3 + j] * 32000), true); fv.setUint8(4 + i * 10 + 6 + j, px[c + j]); } }
  files[s.name + "_world.bin"] = new Uint8Array(far); info[s.name + "_world"] = tris;
}
window.out = { files: Object.fromEntries(Object.entries(files).map(([k, a]) => { let s = ""; for (let i = 0; i < a.length; i += 8192) s += String.fromCharCode(...a.subarray(i, i + 8192)); return [k, btoa(s)]; })), info };
</script>`;
const s = http.createServer(async (q, a) => { try { if (q.url === "/") return a.setHeader("content-type", "text/html").end(page); const f = q.url.startsWith("/n/") ? new URL(`node_modules/three/${q.url.slice(3)}`, root) : `${src}/${q.url.slice(3)}`; if (String(f).includes("..")) throw 0; const d = await readFile(f); a.setHeader("content-type", q.url.endsWith("js") ? "text/javascript" : "application/octet-stream"); a.end(d); } catch { a.statusCode = 404; a.end(); } }).listen(0, "127.0.0.1", async () => {
  const b = await chromium.launch(), p = await b.newPage(); p.on("pageerror", (e) => { console.log(e.message); process.exit(1); }); await p.goto(`http://127.0.0.1:${s.address().port}/`); await p.waitForFunction("window.out", null, { timeout: 110000 }); const r = await p.evaluate("window.out");
  for (const [k, v] of Object.entries(r.files)) { const d = Buffer.from(v, "base64"); await writeFile(new URL(`client/public/gun/${k}`, root), d); console.log(k, Math.round(d.length / 1024), "KB"); } console.log(JSON.stringify(r.info)); await b.close(); s.close();
});
