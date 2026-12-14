import { NextResponse, type NextRequest } from "next/server";
import { compareRuns } from "../lib";

const runIdRe = /^[0-9A-Za-z._:-]{1,120}$/;

/**
 * POST /api/gauntlet/compare — delta between two saved runs.
 * Body: { a?: runId, b?: runId } (either may be omitted to default to baseline/current).
 */
export async function POST(req: NextRequest) {
  let body: { a?: string; b?: string } = {};
  try {
    body = (await req.json()) as { a?: string; b?: string };
  } catch {
    body = {};
  }
  if (body.a !== undefined && !runIdRe.test(body.a)) return NextResponse.json({ error: "invalid run id" }, { status: 400 });
  if (body.b !== undefined && !runIdRe.test(body.b)) return NextResponse.json({ error: "invalid run id" }, { status: 400 });
  const out = compareRuns(body.a ?? null, body.b ?? null);
  if ("error" in out) return NextResponse.json({ error: out.error }, { status: out.status });
  return NextResponse.json(out);
}
