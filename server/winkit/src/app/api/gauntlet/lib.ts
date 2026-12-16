/**
 * Server-side gauntlet helpers: resolve the scoreboard home and trigger runs.
 * The heavy lifting lives in `@/lib/gauntlet` (isomorphic, testable); this
 * module only bridges it to the Next.js runtime.
 */
import path from "node:path";
import {
  computeDelta,
  freshTmpDir,
  GAUNTLET_DIR,
  latestBaseline,
  listSavedRuns,
  runById,
  runGauntlet,
  type GauntletRun,
  type GauntletMode,
  type RunDelta,
} from "../../../lib/gauntlet";

/** Scoreboard home: override for tests, otherwise the project-local `.winkit`. */
export function gauntletHome(): string {
  return process.env.WINKIT_GAUNTLET_HOME || path.join(process.cwd(), ".winkit");
}

export async function triggerRun(mode?: string): Promise<GauntletRun> {
  const m: GauntletMode = mode === "live" ? "live" : "fast";
  return runGauntlet(
    { mode: m, home: gauntletHome(), tmpDir: freshTmpDir("gauntlet-api-"), deps: {} },
    undefined,
  );
}

export function history(): GauntletRun[] {
  return listSavedRuns(gauntletHome());
}

export function getRun(runId: string): GauntletRun | null {
  return runById(gauntletHome(), runId);
}

export function baseline(): GauntletRun | null {
  return latestBaseline(gauntletHome());
}

export function compareRuns(a: string | null, b: string | null): { a: GauntletRun; b: GauntletRun; delta: RunDelta } | { error: string; status: number } {
  const home = gauntletHome();
  const ra = a ? runById(home, a) : latestBaseline(home);
  const rb = b ? runById(home, b) : ra ? runById(home, ra.runId) : null;
  if (!ra || !rb) return { error: "one or both runs not found", status: 404 };
  return { a: ra, b: rb, delta: computeDelta(ra, rb) };
}

export { GAUNTLET_DIR };
