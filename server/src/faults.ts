/*
 * What goes wrong, written where `docker compose logs winkit` shows it. Game processes share the front's output,
 * so each line says which process it comes from.
 */
export function logFault(what: string, e: unknown): void {
  console.error(`${new Date().toISOString()} [error] [${process.env.WORKER === "1" ? `game process ${process.pid}` : "main"}] ${what}:`, e);
}

/** For the whole process. After an exception nobody caught its state is unknown, so it ends and whatever runs it starts a new one. */
export function watchProcess(): void {
  process.on("uncaughtException", (e) => { logFault("Uncaught exception, this process ends", e); process.exit(1); });
  process.on("unhandledRejection", (e) => { logFault("Unhandled rejection", e); });
}
