import { NextResponse } from "next/server";
import { getRun } from "../lib";
import { hostOperatorBlocked, readJson, resolveOwner } from "@/lib/server/http";

const runIdRe = /^[0-9A-Za-z._:-]{1,120}$/;

/** GET /api/gauntlet/:runId — a single saved scoreboard. */
export async function GET(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const blocked = hostOperatorBlocked(o.user);
  if (blocked) return blocked;
  const { runId } = await params;
  if (!runIdRe.test(runId)) return NextResponse.json({ error: "invalid run id" }, { status: 400 });
  const run = getRun(runId);
  if (!run) return NextResponse.json({ error: "run not found" }, { status: 404 });
  return NextResponse.json({ run });
}
