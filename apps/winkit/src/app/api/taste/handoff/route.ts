import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";
import { freshSlateHandoff } from "@/lib/contextEngine";
import { isSteeringTasteRule, rankTasteRules } from "@/lib/tasteLedger";
import { listGraveyard as listWorkspaceGraveyard, listTasteRules } from "../store";
import { isDatabaseConfigured, listMemories } from "../../memory/store";
import { listGraveyard, ownedSession } from "../watchdog/store";

export async function POST(req: Request) {
  const owner = await resolveOwner(req);
  if ("response" in owner) return owner.response;
  let body: Record<string, unknown>;
  try { body = await readJson(req, 64 * 1024); } catch { return jsonResponse(400, { error: "invalid request" }); }
  if (typeof body.goal !== "string") return jsonResponse(400, { error: "goal is required" });
  const strings = (v: unknown) => Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 100) : [];
  let rules = strings(body.tasteRules), graveyard = strings(body.graveyard);
  if (body.sessionId !== undefined) {
    if (typeof body.sessionId !== "string" || !body.sessionId) return jsonResponse(400, { error: "invalid sessionId" });
    if (!isDatabaseConfigured) return jsonResponse(503, { mode: "offline", error: "database unavailable" });
    try {
      if (!(await ownedSession(owner.owner, body.sessionId))) return jsonResponse(404, { error: "session not found" });
      const [memories, deadEnds, coreRules, workspaceDeadEnds] = await Promise.all([
        listMemories(owner.owner, { bucket: "behavior_rules", limit: 500 }),
        listGraveyard(owner.owner, body.sessionId),
        listTasteRules(owner.owner).catch(() => []),
        listWorkspaceGraveyard(owner.owner).catch(() => []),
      ]);
      rules = [...new Set([...rules, ...coreRules.filter(isSteeringTasteRule).map((r) => r.text), ...rankTasteRules(memories).map((m) => m.text)])];
      graveyard = [
        ...graveyard,
        ...deadEnds.map((e) => `${e.approach} (${e.reason}; alternative: ${e.alternative})`),
        ...workspaceDeadEnds.map((e) => `${e.approach} (${e.whyKilled ?? e.reason ?? "drift"})`),
      ];
    } catch { return jsonResponse(503, { mode: "offline", error: "database unavailable" }); }
  }
  return jsonResponse(200, { handoff: freshSlateHandoff({ goal: body.goal, facts: strings(body.facts), paths: strings(body.paths), tasteRules: rules, graveyard }) });
}
