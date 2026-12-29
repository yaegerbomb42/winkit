import { fileURLToPath } from "node:url";
import { matchMaker } from "@colyseus/core";
import { startServer } from "./app";
import { startFront } from "./front";
import { MAX_ROOMS } from "./room";

const port = Number(process.env.PORT ?? 2567), host = process.env.HOST ?? "0.0.0.0", staticDir = process.env.STATIC_DIR || undefined, metrics = process.env.METRICS === "1";
const workers = Math.min(MAX_ROOMS, Math.max(1, Math.floor(Number(process.env.WORKERS)) || 1)), worker = process.env.WORKER === "1";
const onStop = (stop: () => void) => { for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, stop); };
if (worker) process.on("disconnect", () => process.exit(0)); // Never outlives the front, not even while starting

async function run(): Promise<void> {
  if (workers > 1) {
    const front = await startFront({ port, host, staticDir, metrics, workers, maxRooms: MAX_ROOMS, entry: fileURLToPath(import.meta.url) });
    console.log(`Winkit server on :${port}, ${workers} game processes`);
    onStop(() => { void front.stop().then(() => process.exit(0)); }); return;
  }
  const server = await startServer({ port, host, staticDir, metrics, worker });
  if (worker) process.send?.({ id: matchMaker.processId }); else console.log(`Winkit server on :${port}`);
  onStop(() => { void server.gracefullyShutdown(true); });
}
// Something keeps a half-started server alive, so say goodbye explicitly: whatever runs this can then try again
run().catch((e: unknown) => { console.error("The server could not start", e); process.exit(1); });
