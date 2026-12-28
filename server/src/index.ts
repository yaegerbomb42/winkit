import { startServer } from "./app";

const port = Number(process.env.PORT ?? 2567);
const server = await startServer({
  port, host: process.env.HOST ?? "0.0.0.0", staticDir: process.env.STATIC_DIR, metrics: process.env.METRICS === "1",
});
console.log(`Winkit server on :${port}`);
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { void server.gracefullyShutdown(true); });
