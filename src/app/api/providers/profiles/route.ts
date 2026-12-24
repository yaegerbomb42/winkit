import { activeProfileId, deleteProfile, listProfiles, setActiveProfile, transferProfiles, upsertProfile, type ProfileInput } from "@/lib/server/profiles";
import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";


export async function GET(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  // Profiles saved before signing in belong to the "local" owner; an admin adopts them on first view.
  if (o.user?.role === "admin" && o.owner !== "local") transferProfiles("local", o.owner);
  return jsonResponse(200, { profiles: listProfiles(o.owner), activeProfileId: activeProfileId(o.owner), owner: o.user ? "account" : "local" });
}

export async function POST(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  let body: Record<string, unknown>;
  try {
    body = await readJson(req);
  } catch {
    return jsonResponse(400, { error: "invalid body" });
  }
  if (body.action === "activate") {
    if (typeof body.id !== "string" || !setActiveProfile(o.owner, body.id)) return jsonResponse(404, { error: "profile not found" });
    return jsonResponse(200, { activeProfileId: body.id });
  }
  try {
    const profile = upsertProfile(o.owner, body as ProfileInput);
    if (body.activate === true) setActiveProfile(o.owner, profile.id);
    return jsonResponse(200, { profile, activeProfileId: activeProfileId(o.owner) });
  } catch (e) {
    return jsonResponse(400, { error: (e as Error).message });
  }
}

export async function DELETE(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const id = new URL(req.url).searchParams.get("id") || "";
  if (!deleteProfile(o.owner, id)) return jsonResponse(404, { error: "profile not found" });
  return jsonResponse(200, { ok: true, activeProfileId: activeProfileId(o.owner) });
}
