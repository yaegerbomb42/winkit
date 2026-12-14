import { NextResponse } from "next/server";
import { generateBets, packContext } from "@/lib/tournament";

export async function GET() {
  const ctx = packContext({ repoSummary: "Winkit repo", files: [], referenceBriefs: [], failureTranscripts: [], scoreboardGaps: [] });
  const bets = generateBets(ctx);
  return NextResponse.json({ bets });
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const ctx = packContext(body?.context || { repoSummary: "Winkit repo" });
  const bets = generateBets(ctx);
  return NextResponse.json({ bets, chosen: bets[0] });
}