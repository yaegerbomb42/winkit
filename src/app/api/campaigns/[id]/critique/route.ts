import { jsonResponse, resolveOwner } from "@/lib/server/http";
import { CHANNEL_IDS, angleSimilarity, anglesAreDistinct, campaignStatus, campaignSummary, scoreAgainstRubric, scoreAngles, type Campaign, type ChannelId } from "@/lib/campaigns";
import { getCampaign, saveCampaign, withCampaignStore } from "../../_store";

type Ctx = { params: Promise<{ id: string }> };

type ChannelCritique = {
  channel: ChannelId;
  bestId: string | null;
  bestScore: number;
  runnerUpScore: number;
  delta: number;
  pass: boolean;
  variants: { assetId: string; angleId: string; score: number; grade: string; pass: boolean }[];
};

/**
 * POST /api/campaigns/:id/critique
 * Re-scores every angle and asset with the strict anti-hype rubric, ranks the
 * A/B variants per channel and returns concrete hook improvements. Pure and
 * offline: no provider call, no quota use.
 */
export async function POST(req: Request, ctx: Ctx) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const { id } = await ctx.params;

  const result = await withCampaignStore(() => {
    const campaign = getCampaign(o.owner, id);
    if (!campaign) return jsonResponse(404, { error: "campaign not found" });
    const now = Date.now();
    const assets = campaign.assets.map((a) => ({ ...a, rubric: scoreAgainstRubric(a.body, campaign.brief, { channel: a.channel }) }));
    const angles = scoreAngles(campaign.brief, campaign.angles);

    const channels: ChannelCritique[] = CHANNEL_IDS.map((channel) => {
      const variants = assets
        .filter((a) => a.channel === channel)
        .sort((a, b) => b.rubric.total - a.rubric.total)
        .map((a) => ({ assetId: a.id, angleId: a.angleId, score: a.rubric.total, grade: a.rubric.grade, pass: a.rubric.pass }));
      const best = variants[0];
      return { channel, bestId: best?.assetId ?? null, bestScore: best?.score ?? 0, runnerUpScore: variants[1]?.score ?? 0, delta: best ? best.score - (variants[1]?.score ?? 0) : 0, pass: !!best?.pass, variants };
    });

    const bestHooks = CHANNEL_IDS.flatMap((channel) => {
      const top = assets.filter((a) => a.channel === channel).sort((a, b) => b.rubric.total - a.rubric.total)[0];
      return top ? top.rubric.hookSuggestions.map((s) => ({ channel, assetId: top.id, suggestion: s })) : [];
    });

    const similarity = angles.flatMap((a, i) => angles.slice(i + 1).map((b) => ({ a: a.id, b: b.id, similarity: angleSimilarity(a, b) })));
    const next: Campaign = { ...campaign, assets, angles, updatedAt: now };
    const saved = saveCampaign(o.owner, { ...next, status: campaignStatus(next) });
    return jsonResponse(200, {
      campaign: saved,
      summary: campaignSummary(saved),
      channels,
      angles: { scored: saved.angles.map((a) => ({ id: a.id, rank: a.rank, score: a.rubric.total, grade: a.rubric.grade })), similarity, distinct: anglesAreDistinct(saved.angles) },
      hookSuggestions: bestHooks,
    });
  });
  return result;
}
