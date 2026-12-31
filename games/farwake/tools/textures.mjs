// Packs scanned materials for the game: one picture with colour, one with normal (red, green) and roughness (blue).
// node tools/textures.mjs            reads assets/manifest.json, writes client/public/tex
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import sharp from "sharp";
const root = new URL("../", import.meta.url), man = JSON.parse(readFileSync(new URL("assets/manifest.json", root))), out = new URL("client/public/tex/", root), SIZE = 1024; mkdirSync(out, { recursive: true });
const list = man.assets.filter((a) => a.kind === "material"), index = []; let total = 0;
for (const a of list) {
  const f = (s) => new URL(`assets/${a.source}${s}`, root).pathname, raw = (p, ch) => sharp(p).resize(SIZE, SIZE).removeAlpha().toColourspace(ch === 1 ? "b-w" : "srgb").raw().toBuffer(), id = a.id.split("/")[1];
  const [c, n, r] = await Promise.all([raw(f("_1024.webp"), 3), raw(f("_n_1024.webp"), 3), raw(f("_r.webp"), 1)]), nr = Buffer.alloc(SIZE * SIZE * 3); for (let i = 0; i < SIZE * SIZE; i++) { nr[i * 3] = n[i * 3]; nr[i * 3 + 1] = n[i * 3 + 1]; nr[i * 3 + 2] = r.length >= SIZE * SIZE * 3 ? r[i * 3] : r[i]; }
  const o = { raw: { width: SIZE, height: SIZE, channels: 3 } }, A = await sharp(c, o).webp({ quality: 82 }).toBuffer(), B = await sharp(nr, o).webp({ quality: 88, smartSubsample: true }).toBuffer(); writeFileSync(new URL(`${id}.webp`, out), A); writeFileSync(new URL(`${id}_nr.webp`, out), B); total += A.length + B.length; index.push({ id, metres: a.metres });
}
writeFileSync(new URL("index.json", out), JSON.stringify(index)); console.log(`${index.length} materials, ${(total / 1048576).toFixed(1)} MB`);
