import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";
import { deleteCustomSkill, listCustomSkills, safeWorkspaceId, saveCustomSkill } from "@/lib/server/skills-store";
import { STARTER_SKILLS } from "@/lib/skills";
import { formatErrorForLog } from "@/lib/errorInfo";

/**
 * Skills Studio API. Custom skills are written to
 * <workspace>/.winkit/skills/<slug>/SKILL.md, where the daemon's
 * winkit-library MCP discovers workspace skills automatically.
 */

export async function GET(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const workspaceId = safeWorkspaceId(new URL(req.url).searchParams.get("workspaceId"));
  return jsonResponse(200, { workspaceId, custom: listCustomSkills(workspaceId), starters: STARTER_SKILLS });
}

export async function POST(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const body = await readJson(req, 128 * 1024).catch((e) => { console.warn("[b3:POST]", formatErrorForLog(e)); return null; });
  if (!body) return jsonResponse(400, { error: "invalid JSON body" });
  const workspaceId = safeWorkspaceId(body.workspaceId);
  const result = saveCustomSkill(workspaceId, body.skill, {
    previousSlug: typeof body.previousSlug === "string" ? body.previousSlug : undefined,
  });
  if (!result.ok) return jsonResponse(422, { error: result.errors.join("; "), errors: result.errors });
  return jsonResponse(200, { ok: true, skill: result.skill, custom: listCustomSkills(workspaceId) });
}

export async function DELETE(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const body = await readJson(req, 16 * 1024).catch((e) => { console.warn("[b3:DELETE]", formatErrorForLog(e)); return null; });
  if (!body || typeof body.slug !== "string") return jsonResponse(400, { error: "slug is required" });
  const workspaceId = safeWorkspaceId(body.workspaceId);
  const removed = deleteCustomSkill(workspaceId, body.slug);
  return jsonResponse(200, { ok: true, removed, custom: listCustomSkills(workspaceId) });
}
