import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";
import { deleteCustomSkill, listCustomSkills, safeWorkspaceId, saveCustomSkill } from "@/lib/server/skills-store";
import { STARTER_SKILLS } from "@/lib/skills";
import { userNamespace } from "@/lib/vps-proxy";

/**
 * Skills Studio API. Custom skills are written to
 * <workspace>/.winkit/skills/<slug>/SKILL.md, where the daemon's
 * winkit-library MCP discovers workspace skills automatically.
 *
 * Ownership: a signed-in non-admin is pinned to their account namespace
 * (same scoping as preview/swarm), so they can never read, plant, or delete
 * skills in another tenant's workspace — a planted SKILL.md is prompt
 * injection into that tenant's agent. Admin/local keep the requested id.
 */
function scopedWorkspace(requested: unknown, user: { id: string; role: string } | null): string {
  const id = safeWorkspaceId(requested);
  if (!user || user.role === "admin") return id;
  const ns = userNamespace(user.id);
  const bare = id.startsWith(ns) ? id.slice(ns.length) : id;
  const scoped = (ns + safeWorkspaceId(bare)).slice(0, 48);
  return safeWorkspaceId(scoped) === scoped ? scoped : ns + "default";
}

export async function GET(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const workspaceId = scopedWorkspace(new URL(req.url).searchParams.get("workspaceId"), o.user);
  return jsonResponse(200, { workspaceId, custom: listCustomSkills(workspaceId), starters: STARTER_SKILLS });
}

export async function POST(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const body = await readJson(req, 128 * 1024).catch(() => null);
  if (!body) return jsonResponse(400, { error: "invalid JSON body" });
  const workspaceId = scopedWorkspace(body.workspaceId, o.user);
  const result = saveCustomSkill(workspaceId, body.skill, {
    previousSlug: typeof body.previousSlug === "string" ? body.previousSlug : undefined,
  });
  if (!result.ok) return jsonResponse(422, { error: result.errors.join("; "), errors: result.errors });
  return jsonResponse(200, { ok: true, workspaceId, skill: result.skill, custom: listCustomSkills(workspaceId) });
}

export async function DELETE(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const body = await readJson(req, 16 * 1024).catch(() => null);
  if (!body || typeof body.slug !== "string") return jsonResponse(400, { error: "slug is required" });
  const workspaceId = scopedWorkspace(body.workspaceId, o.user);
  const removed = deleteCustomSkill(workspaceId, body.slug);
  return jsonResponse(200, { ok: true, workspaceId, removed, custom: listCustomSkills(workspaceId) });
}
