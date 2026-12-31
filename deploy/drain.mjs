// Run with docker exec in the OLD container. Missing workers never count as an empty server.
import { writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
const base = "http://127.0.0.1:" + (process.env.PORT || 2567);
async function get(path) {
  const r = await fetch(base + path, { signal: AbortSignal.timeout(5000) });
  if (path === "/release" && r.status === 404) return null;
  if (!r.ok) throw new Error("Cannot confirm game state: " + r.status);
  return r.json();
}
const legacy = !(await get("/release"))?.release;
if (legacy) console.log("First upgrade: waiting for a quiet public server.");
let clearSince = 0, last = -1;
while (true) {
  let live;
  if (legacy) {
    await get("/health");
    const status = await get("/status");
    live = status.matches.length;
  } else {
    writeFileSync("/tmp/winkit-drain", "1");
    const state = await get("/release");
    live = state?.pending ? state.live : null;
  }
  if (last !== live) console.log("Public rooms still running:", live ?? "checking");
  last = live;
  if (live === 0) {
    clearSince ||= Date.now();
    if (Date.now() - clearSince >= 12000) break;
  } else clearSince = 0;
  await sleep(2000);
}
