import { NextResponse, type NextRequest } from "next/server";
import { triggerRun, history, baseline } from "./lib";
import { hostOperatorBlocked, readJson, resolveOwner } from "@/lib/server/http";

/**
 * POST /api/gauntlet — trigger a gauntlet run (body: { mode?: "fast" | "live" }).
 * GET  /api/gauntlet — list saved scoreboards + latest baseline.
 */
export async function GET(req: NextRequest) {
  // Same owner gate as sibling routes: triggering a run spawns a daemon and
  // writes scoreboards, so neither read nor trigger is anonymous when
  // accounts exist (resolveOwner also blocks cross-site POSTs).
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const blocked = hostOperatorBlocked(o.user);
  if (blocked) return blocked;
  const runs = history();
  const bl = baseline();
  return NextResponse.json({
    runs: runs.map((r) => ({ runId: r.runId, startedAt: r.startedAt, mode: r.mode, gauntletScore: r.gauntletScore, metrics: r.metrics })),
    baseline: bl ? { runId: bl.runId, gauntletScore: bl.gauntletScore } : null,
  });
}

export async function POST(req: NextRequest) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const blocked = hostOperatorBlocked(o.user);
  if (blocked) return blocked;
  const body = (await readJson(req, 16 * 1024).catch(() => ({}))) as { mode?: string };
  try {
    const run = await triggerRun(body.mode);
    return NextResponse.json({ run }, { status: 201 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ error: "gauntlet run failed: " + msg }, { status: 500 });
  }
}
