// Pages-export smoke test: static-serve apps/winkit, assert index + referenced
// assets resolve, and the export references no missing local files.
// Usage: node apps/winkit/smoke/smoke.mjs [dir]   (default: apps/winkit)
// No deps. Exit 0 = pass. Does not execute JS (no browser); pair with a
// manual load for console errors. Offline degradation: export is fully
// static; daemon/API calls are runtime fetches that must fail soft in-app.
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize } from "node:path";

const root = process.argv[2] || new URL("..", import.meta.url).pathname;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".txt": "text/plain" };
const server = createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (p.endsWith("/")) p += "index.html";
  const file = normalize(join(root, p));
  if (!file.startsWith(normalize(root))) { res.writeHead(403); return res.end(); }
  try { const body = await readFile(file); res.writeHead(200, { "content-type": types[extname(file)] || "application/octet-stream" }); res.end(body); }
  catch { res.writeHead(404); res.end("not found"); }
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
let failures = 0;
const check = async (path, label) => {
  const r = await fetch(base + path);
  console.log(`${r.status === 200 ? "ok" : "FAIL"} ${label} ${path} -> ${r.status}`);
  if (r.status !== 200) failures++;
  return r;
};
const index = await (await check("/", "index")).text();
if (!/<html/i.test(index)) { console.log("FAIL index has no <html>"); failures++; }
const refs = [...index.matchAll(/(?:src|href)="([^"]+)"/g)].map(m => m[1])
  .filter(u => !/^(https?:|data:|#|mailto:)/.test(u));
const seen = new Set();
for (const ref of refs) {
  const path = ref.startsWith("/") ? ref.replace(/^\/apps\/winkit/, "") : "/" + ref.replace(/^\.\//, "");
  if (seen.has(path)) continue; seen.add(path);
  await check(path.split("?")[0], "asset");
}
await check("/404.html", "404 page");
server.close();
console.log(failures ? `SMOKE_FAIL ${failures} failure(s), ${seen.size} assets checked` : `SMOKE_PASS ${seen.size} assets checked`);
process.exit(failures ? 1 : 0);
