import { NextResponse, type NextRequest } from "next/server";
import { compareRuns } from "../lib";
import { hostOperatorBlocked, readJson, resolveOwner } from "@/lib/server/http";

const runIdRe = /^[0-9A-Za-z._:-]{1,120}$/;

/**
 * POST /api/gauntlet/compare — delta between two saved runs.
 * Body: { a?: runId, b?: runId } (either may be omitted to default to baseline/current).
 */
export async function POST(req: NextRequest) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const blocked = hostOperatorBlocked(o.user);
  if (blocked) return blocked;
  const body = (await readJson(req, 16 * 1024).catch(() => ({}))) as { a?: string; b?: string };
  if (body.a !== undefined && !runIdRe.test(body.a)) return NextResponse.json({ error: "invalid run id" }, { status: 400 });
  if (body.b !== undefined && !runIdRe.test(body.b)) return NextResponse.json({ error: "invalid run id" }, { status: 400 });
  const out = compareRuns(body.a ?? null, body.b ?? null);
  if ("error" in out) return NextResponse.json({ error: out.error }, { status: out.status });
  return NextResponse.json(out);
}
