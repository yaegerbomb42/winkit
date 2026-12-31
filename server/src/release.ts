import { statSync } from "node:fs";
import type { Application } from "express";

// The deployer renews a local lease. An interrupted deploy cannot lock the lobby forever.
export const release = process.env.WINKIT_RELEASE || "";
export function leased(mtime: number | undefined, now: number): boolean {
  return mtime !== undefined && now >= mtime && now - mtime < 60000;
}
let checkAt = 0, paused = false;
export function draining(): boolean {
  if (!release) return false;
  const now = Date.now();
  if (now >= checkAt) {
    paused = leased(statSync("/tmp/winkit-drain", { throwIfNoEntry: false })?.mtimeMs, now);
    checkAt = now + 250;
  }
  return paused;
}
export function releaseRoutes(app: Application, live: () => Promise<number | null>) {
  app.get("/release", async (_q, r) => {
    r.set("Cache-Control", "no-store");
    const pending = draining();
    const count = pending ? await live() : null;
    r.json({ release, pending, live: count });
  });
}
