import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";
import { isDatabaseConfigured } from "@/lib/server/persistence";
import { cleanContextDigest, supervise, type ToolObservation } from "@/lib/focusWatchdog";
import { ownedSession, listGraveyard, buryApproach } from "./store";

export async function GET(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  if (!isDatabaseConfigured) return jsonResponse(503, { error: "database unavailable", mode: "offline" });
  const sessionId = new URL(req.url).searchParams.get("sessionId") ?? "";
  if (!sessionId) return jsonResponse(400, { error: "sessionId is required" });
  try {
    if (!(await ownedSession(o.owner, sessionId))) return jsonResponse(404, { error: "session not found" });
    return jsonResponse(200, { graveyard: await listGraveyard(o.owner, sessionId) });
  } catch { return jsonResponse(503, { error: "database unavailable", mode: "offline" }); }
}
export async function POST(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  if (!isDatabaseConfigured) return jsonResponse(503, { error: "database unavailable", mode: "offline" });
  let body: Record<string, unknown>;
  try { body = await readJson(req, 256 * 1024); } catch { return jsonResponse(400, { error: "invalid request" }); }
  const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
  if (!sessionId) return jsonResponse(400, { error: "sessionId is required" });
  try {
    if (!(await ownedSession(o.owner, sessionId))) return jsonResponse(404, { error: "session not found" });
    if (body.action === "bury") {
      const approach = typeof body.approach === "string" ? body.approach.replace(/\s+/g, " ").trim().slice(0, 500) : "";
      const reason = typeof body.reason === "string" ? body.reason.replace(/\s+/g, " ").trim().slice(0, 500) : "";
      const alternative = typeof body.alternative === "string" ? body.alternative.replace(/\s+/g, " ").trim().slice(0, 500) : "";
      if (!approach || !reason || !alternative) return jsonResponse(400, { error: "approach, reason and alternative are required" });
      await buryApproach(o.owner, sessionId, approach, reason, alternative);
      return jsonResponse(200, { graveyard: await listGraveyard(o.owner, sessionId) });
    }
    if (body.action !== "inspect" || !Array.isArray(body.calls)) return jsonResponse(400, { error: "invalid action" });
    const calls: ToolObservation[] = body.calls.slice(-200).flatMap((value): ToolObservation[] => {
      if (!value || typeof value !== "object") return [];
      const v = value as Record<string, unknown>;
      if (typeof v.tool !== "string" || typeof v.input !== "string") return [];
      return [{ tool: v.tool.slice(0, 80), input: v.input.slice(0, 2000), outcome: typeof v.outcome === "string" ? v.outcome.slice(0, 200) : undefined,
        failed: v.failed === true, progress: v.progress === true, tokens: typeof v.tokens === "number" ? v.tokens : 0,
        kind: v.kind === "edit" || v.kind === "test" || v.kind === "inspect" ? v.kind : "other" }];
    });
    const entries = await listGraveyard(o.owner, sessionId);
    return jsonResponse(200, { ...supervise(calls), digest: cleanContextDigest({ goal: typeof body.goal === "string" ? body.goal : "", calls, graveyard: entries }), graveyard: entries });
  } catch { return jsonResponse(503, { error: "database unavailable", mode: "offline" }); }
}
