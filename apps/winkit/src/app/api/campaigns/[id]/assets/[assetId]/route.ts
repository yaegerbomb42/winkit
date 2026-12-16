import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";
import { campaignStatus, campaignSummary, scoreAgainstRubric, transitionAsset, type AssetAction, type Campaign, type CampaignAsset } from "@/lib/campaigns";
import { getCampaign, saveCampaign, withCampaignStore } from "../../../_store";
import { formatErrorForLog } from "@/lib/errorInfo";

type Ctx = { params: Promise<{ id: string; assetId: string }> };

const HUMAN_ACTIONS: AssetAction[] = ["review", "approve", "reject", "edit"];

/** GET /api/campaigns/:id/assets/:assetId */
export async function GET(req: Request, ctx: Ctx) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const { id, assetId } = await ctx.params;
  const campaign = getCampaign(o.owner, id);
  if (!campaign) return jsonResponse(404, { error: "campaign not found" });
  const asset = campaign.assets.find((a) => a.id === assetId);
  if (!asset) return jsonResponse(404, { error: "asset not found" });
  return jsonResponse(200, { asset });
}

/**
 * PATCH /api/campaigns/:id/assets/:assetId
 * Body: { action: "review"|"approve"|"reject"|"edit", note?, title?, body? }
 *
 * This is the human approval queue. There is no "publish" action: the only
 * path out of Approved is an explicit bundle export.
 */
export async function PATCH(req: Request, ctx: Ctx) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const { id, assetId } = await ctx.params;
  const body = await readJson(req, 256 * 1024).catch((e) => { console.warn("[b3:PATCH]", formatErrorForLog(e)); return null; });
  if (!body) return jsonResponse(400, { error: "invalid JSON body" });
  const action = HUMAN_ACTIONS.find((a) => a === body.action);
  if (!action) {
    if (body.action === "export") return jsonResponse(409, { error: "Export happens through POST /api/campaigns/:id/export so the whole bundle stays human-approved." });
    return jsonResponse(400, { error: "action must be one of review, approve, reject, edit" });
  }

  const result = await withCampaignStore(() => {
    const campaign = getCampaign(o.owner, id);
    if (!campaign) return jsonResponse(404, { error: "campaign not found" });
    const asset = campaign.assets.find((a) => a.id === assetId);
    if (!asset) return jsonResponse(404, { error: "asset not found" });
    const transition = transitionAsset(asset, action, {
      actor: typeof body.actor === "string" ? body.actor : "human",
      note: typeof body.note === "string" ? body.note : undefined,
      patch: action === "edit" ? { title: typeof body.title === "string" ? body.title : undefined, body: typeof body.body === "string" ? body.body : undefined } : undefined,
    });
    if (!transition.ok) return jsonResponse(409, { error: transition.error, asset: transition.asset });
    const updated: CampaignAsset = { ...transition.asset, rubric: scoreAgainstRubric(transition.asset.body, campaign.brief, { channel: transition.asset.channel }) };
    const assets = campaign.assets.map((a) => (a.id === assetId ? updated : a));
    const next: Campaign = { ...campaign, assets, updatedAt: Date.now() };
    const saved = saveCampaign(o.owner, { ...next, status: campaignStatus(next) });
    return jsonResponse(200, { asset: updated, summary: campaignSummary(saved), campaign: saved });
  });
  return result;
}
