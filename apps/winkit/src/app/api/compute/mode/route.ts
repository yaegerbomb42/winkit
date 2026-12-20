import { canUseVps, toPublicUser, updateUser, type ComputeMode } from "@/lib/server/auth";
import { HOSTED_ADMIN_ONLY_REASON, acquireVpsSlot, decideComputeMode, releaseVpsSlot, vpsConfig, vpsSlotUsage } from "@/lib/server/compute";
import { crossSiteBlocked, currentUser, jsonResponse, readJson } from "@/lib/server/http";
import { cancelResponseBody, readBodyCapped } from "@/lib/providers/probe";


/** Best-effort warm-pool + hosted status from the hosted daemon (admin only). */
async function vpsDaemonStatus(): Promise<{ pool?: unknown; hosted?: unknown }> {
  const vps = vpsConfig();
  if (!vps.configured) return {};
  try {
    const r = await fetch(vps.url + "/state", {
      headers: { authorization: "Bearer " + vps.token },
      signal: AbortSignal.timeout(2500),
    });
    if (!r.ok) { await cancelResponseBody(r); return {}; }
    // Capped streaming read (256 KiB estimate: pool/hosted status only).
    const text = await readBodyCapped(r, 256 * 1024);
    if (!text) return {};
    const state = JSON.parse(text) as { pool?: unknown; hosted?: unknown };
    return { pool: state.pool, hosted: state.hosted };
  } catch {
    return {};
  }
}

export async function GET(req: Request) {
  const user = await currentUser(req);
  const vps = vpsConfig();
  const decision = decideComputeMode(user);
  const isAdmin = user?.role === "admin";
  const daemon = isAdmin ? await vpsDaemonStatus() : {};
  return jsonResponse(200, {
    mode: decision.mode,
    // Non-admin users default to (and are pinned to) local BYO compute, even
    // if a stale preference says "vps" from before hosted went admin-only.
    preferred: isAdmin ? (user?.computeMode ?? "local") : "local",
    adminOnly: true,
    vpsAllowed: canUseVps(user),
    vpsConfigured: vps.configured,
    vpsHost: vps.displayHost,
    reason: decision.reason,
    quota: isAdmin ? vpsSlotUsage() : undefined,
    pool: isAdmin ? daemon.pool : undefined,
    hostedSlots: isAdmin ? daemon.hosted : undefined,
  });
}

export async function POST(req: Request) {
  if (crossSiteBlocked(req)) return jsonResponse(403, { error: "cross-site request blocked" });
  const user = await currentUser(req);
  if (!user) return jsonResponse(401, { error: "sign in required" });
  const body = await readJson(req, 4096).catch(() => ({}) as Record<string, unknown>);
  const want: ComputeMode | null = body.mode === "vps" ? "vps" : body.mode === "local" ? "local" : null;
  if (!want) return jsonResponse(400, { error: "mode must be 'local' or 'vps'" });
  if (want === "vps" && !canUseVps(user)) return jsonResponse(403, { error: HOSTED_ADMIN_ONLY_REASON, code: "hosted_admin_only", adminOnly: true });
  const updated = await updateUser(user.id, { computeMode: want });
  if (want === "local") releaseVpsSlot(user.id);
  const decision = decideComputeMode(updated);
  let slot: unknown;
  if (decision.mode === "vps" && updated) slot = acquireVpsSlot(updated.id, typeof body.workspaceId === "string" ? body.workspaceId : "default");
  const vps = vpsConfig();
  return jsonResponse(200, { user: updated ? toPublicUser(updated) : null, mode: decision.mode, preferred: want, adminOnly: true, vpsAllowed: canUseVps(updated), reason: decision.reason, vpsConfigured: vps.configured, vpsHost: vps.displayHost, slot });
}
