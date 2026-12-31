// Takes the recordings Farwake uses out of Winkit's own CC0 pack: node tools/sounds.mjs
// Layout of a pack: u32 header length, JSON [name, rate, samples][], then 16-bit mono samples in that order.
import { readFileSync, writeFileSync } from "node:fs";
const b = readFileSync(new URL("../../../client/public/sounds.bin", import.meta.url)), h = b.readUInt32LE(0), list = JSON.parse(b.subarray(4, 4 + h)); let at = 4 + h; const seen = {}, out = [], data = [];
const KEEP = process.env.ALL ? null : new Set(["shot", "shotFar", "sniper", "sniperFar", "magOut", "magIn", "bolt", "dry", "step_concrete", "step_dirt", "step_wood", "step_metal", "hit_concrete", "hit_dirt", "hit_wood", "hit_metal", "wind", "land", "flesh", "bounce"]);
for (const [n, r, l] of list) { seen[n] = (seen[n] ?? 0) + l / r; if (!KEEP || KEEP.has(n)) { out.push([n, r, l]); data.push(b.subarray(at, at + l * 2)); } at += l * 2; }
if (process.env.LIST) console.log(Object.entries(seen).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(", "));
let head = Buffer.from(JSON.stringify(out)); head = Buffer.concat([head, Buffer.alloc((4 - (head.length % 4)) % 4, 32)]); const n = Buffer.alloc(4); n.writeUInt32LE(head.length); const all = Buffer.concat([n, head, ...data]); writeFileSync(new URL("../client/public/sounds.bin", import.meta.url), all); console.log(out.length, "sounds,", (all.length / 1024).toFixed(0), "KB");
