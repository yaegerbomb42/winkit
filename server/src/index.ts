import { fileURLToPath } from "node:url";
import { matchMaker } from "@colyseus/core";
import { startServer } from "./app";
import { logFault, watchProcess } from "./faults";
import { startFront } from "./front";
import { neighbourAt } from "./neighbour";
import { ntfyAddress } from "./reports";
import { LOBBIES, PRIVATE_ROOMS } from "./room";
import { shopSettings } from "./shop/settings";

const port = Number(process.env.PORT ?? 2567), host = process.env.HOST ?? "0.0.0.0", staticDir = process.env.STATIC_DIR || undefined, metrics = process.env.METRICS === "1", dataDir = process.env.DATA_DIR || null;
const workers = Math.min(Math.max(1, LOBBIES + PRIVATE_ROOMS), Math.max(1, Math.floor(Number(process.env.WORKERS)) || 1)), worker = process.env.WORKER === "1";
const ntfyUrl = worker ? null : ntfyAddress(process.env.NTFY_URL);
const neighbour = neighbourAt(process.env.FARWAKE_URL);
const till = shopSettings(process.env); if (!till.settings && till.reason && !worker) console.error(`The shop stays closed: ${till.reason}`);
const onStop = (stop: () => void) => { for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, stop); };
if (worker) process.on("disconnect", () => process.exit(0)); // Never outlives the front, not even while starting

watchProcess();

async function run(): Promise<void> {
  if (workers > 1) {
    const front = await startFront({ port, host, staticDir, metrics, ntfyUrl, dataDir, shop: till.settings, neighbour, workers, lobbies: LOBBIES, privateRooms: PRIVATE_ROOMS, entry: fileURLToPath(import.meta.url) });
    console.log(`Winkit server on :${port}, ${workers} game processes`);
    onStop(() => { void front.stop().then(() => process.exit(0)); }); return;
  }
  const server = await startServer({ port, host, staticDir, metrics, ntfyUrl, worker, dataDir, shop: till.settings, neighbour: worker ? null : neighbour });
  if (worker) process.send?.({ id: matchMaker.processId }); else console.log(`Winkit server on :${port}`);
  onStop(() => { void server.gracefullyShutdown(true); });
}
// Something keeps a half-started server alive, so say goodbye explicitly: whatever runs this can then try again
run().catch((e: unknown) => { logFault("The server could not start", e); process.exit(1); });
