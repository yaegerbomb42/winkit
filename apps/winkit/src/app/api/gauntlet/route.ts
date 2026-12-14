import { NextResponse, type NextRequest } from "next/server";
import { triggerRun, history, baseline } from "./lib";

/**
 * POST /api/gauntlet — trigger a gauntlet run (body: { mode?: "fast" | "live" }).
 * GET  /api/gauntlet — list saved scoreboards + latest baseline.
 */
export async function GET() {
  const runs = history();
  const bl = baseline();
  return NextResponse.json({
    runs: runs.map((r) => ({ runId: r.runId, startedAt: r.startedAt, mode: r.mode, gauntletScore: r.gauntletScore, metrics: r.metrics })),
    baseline: bl ? { runId: bl.runId, gauntletScore: bl.gauntletScore } : null,
  });
}

export async function POST(req: NextRequest) {
  let body: { mode?: string } = {};
  try {
    body = (await req.json()) as { mode?: string };
  } catch {
    body = {};
  }
  try {
    const run = await triggerRun(body.mode);
    return NextResponse.json({ run }, { status: 201 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ error: "gauntlet run failed: " + msg }, { status: 500 });
  }
}
