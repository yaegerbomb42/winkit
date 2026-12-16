import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";
import { campaignSummary, normalizeBrief, normalizeQuota, rescoreCampaign } from "@/lib/campaigns";
import { deleteCampaign, getCampaign, saveCampaign, withCampaignStore } from "../_store";
import { campaignRow } from "../_shared";
import { formatErrorForLog } from "@/lib/errorInfo";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/campaigns/:id */
export async function GET(req: Request, ctx: Ctx) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const { id } = await ctx.params;
  const campaign = getCampaign(o.owner, id);
  if (!campaign) return jsonResponse(404, { error: "campaign not found" });
  return jsonResponse(200, { campaign, summary: campaignSummary(campaign) });
}

/**
 * PATCH /api/campaigns/:id — updates the brief, name or quota.
 * A changed brief re-runs the rubric over every angle and asset.
 */
export async function PATCH(req: Request, ctx: Ctx) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const { id } = await ctx.params;
  const body = await readJson(req, 512 * 1024).catch((e) => { console.warn("[b3:PATCH]", formatErrorForLog(e)); return null; });
  if (!body) return jsonResponse(400, { error: "invalid JSON body" });
  const campaign = getCampaign(o.owner, id);
  if (!campaign) return jsonResponse(404, { error: "campaign not found" });

  let next = campaign;
  let rescore = false;
  if (body.brief !== undefined) {
    const brief = normalizeBrief(body.brief);
    next = { ...next, brief, name: brief.name };
    rescore = true;
  }
  if (typeof body.name === "string" && body.name.trim() && body.brief === undefined) next = { ...next, name: body.name.trim().slice(0, 80) };
  if (body.quota !== undefined) next = { ...next, quota: normalizeQuota(body.quota) };
  next = { ...next, updatedAt: Date.now() };
  if (rescore) next = rescoreCampaign(next);
  const saved = await withCampaignStore(() => saveCampaign(o.owner, next));
  return jsonResponse(200, { campaign: saved, summary: campaignSummary(saved), row: campaignRow(saved) });
}

/** DELETE /api/campaigns/:id */
export async function DELETE(req: Request, ctx: Ctx) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const { id } = await ctx.params;
  const removed = await withCampaignStore(() => deleteCampaign(o.owner, id));
  return removed ? jsonResponse(200, { deleted: true, id }) : jsonResponse(404, { error: "campaign not found" });
}
