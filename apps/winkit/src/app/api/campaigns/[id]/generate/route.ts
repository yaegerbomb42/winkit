import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";
import {
  ANGLE_INFO,
  CHANNEL_IDS,
  anglesAreDistinct,
  buildAnglePrompt,
  campaignStatus,
  campaignSummary,
  checkQuota,
  estimateTokens,
  generateAngles,
  generateChannelAssets,
  mergeAngles,
  parseAngleDrafts,
  quotaSnapshot,
  recordUsage,
  scoreAgainstRubric,
  scoreAngles,
  type Angle,
  type AngleId,
  type Campaign,
  type CampaignAsset,
  type ChannelId,
} from "@/lib/campaigns";
import { callCampaignModel } from "../../_model";
import { getCampaign, saveCampaign, withCampaignStore } from "../../_store";
import { formatErrorForLog } from "@/lib/errorInfo";

type Ctx = { params: Promise<{ id: string }> };

const SYSTEM = "You are a precise, hype-free launch copywriter. You only state product facts given to you, and you answer with the requested JSON and nothing else.";

const clampInt = (v: unknown, lo: number, hi: number, fallback: number): number => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.floor(n))) : fallback;
};

const channelOrder = (c: ChannelId) => CHANNEL_IDS.indexOf(c);

/**
 * POST /api/campaigns/:id/generate
 * Body: { mode?: "auto"|"provider"|"template", channels?, angleIds?, maxTokens? }
 *
 * Generation is quota-checked, rate-limited and serialized per process. The
 * provider may only re-angle grounded capabilities; assets are always built by
 * the deterministic engine. Nothing is posted anywhere.
 */
export async function POST(req: Request, ctx: Ctx) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const { id } = await ctx.params;
  const body = await readJson(req, 64 * 1024).catch((e) => { console.warn("[b3:POST]", formatErrorForLog(e)); return null; });
  if (!body) return jsonResponse(400, { error: "invalid JSON body" });
  const mode = body.mode === "template" || body.mode === "provider" ? body.mode : "auto";

  let channels: ChannelId[] = CHANNEL_IDS;
  if (Array.isArray(body.channels)) {
    const wanted = new Set(body.channels.filter((c): c is string => typeof c === "string"));
    channels = CHANNEL_IDS.filter((c) => wanted.has(c));
    if (!channels.length) return jsonResponse(400, { error: "no known channels requested" });
  }
  let angleIds: Set<AngleId> | null = null;
  if (Array.isArray(body.angleIds)) {
    const wanted = new Set(body.angleIds.filter((a): a is string => typeof a === "string"));
    const known = ANGLE_INFO.map((a) => a.id).filter((a) => wanted.has(a));
    if (!known.length) return jsonResponse(400, { error: "no known angle ids requested" });
    angleIds = new Set(known);
  }
  const maxTokens = clampInt(body.maxTokens, 256, 2000, 900);

  const result = await withCampaignStore(async () => {
    let campaign = getCampaign(o.owner, id);
    if (!campaign) return jsonResponse(404, { error: "campaign not found" });

    const warnings: string[] = [];
    const prompt = buildAnglePrompt(campaign.brief);
    const estimatedTokens = estimateTokens(prompt) + maxTokens;
    let angleList: Angle[] = [];
    let engine: "template" | "provider+template" = "template";
    let provider: { profileId: string; provider: string; model: string; latencyMs: number } | null = null;

    if (mode !== "template") {
      const decision = checkQuota(campaign.usage, campaign.quota, { tokens: estimatedTokens, requests: 1 });
      if (!decision.allowed) {
        if (mode === "provider") {
          return jsonResponse(429, { error: decision.message, reason: decision.reason, retryAfterMs: decision.retryAfterMs, snapshot: quotaSnapshot(campaign.usage, campaign.quota) });
        }
        warnings.push("Quota guardrail skipped the model call: " + decision.message);
      } else {
        const call = await callCampaignModel(o.owner, { system: SYSTEM, prompt, maxTokens, temperature: 0.8 });
        if (call.ok) {
          const tokens = call.usage.inputTokens + call.usage.outputTokens || estimatedTokens;
          campaign = { ...campaign, usage: recordUsage(campaign.usage, { tokens, requests: 1 }) };
          const parsed = parseAngleDrafts(call.text, campaign.brief);
          angleList = mergeAngles(generateAngles(campaign.brief), parsed.angles);
          engine = "provider+template";
          provider = { profileId: call.profileId, provider: call.provider, model: call.model, latencyMs: call.latencyMs };
          warnings.push(...parsed.rejected.map((r) => "Rejected provider angle: " + r));
        } else {
          if (call.attempts.length) campaign = { ...campaign, usage: recordUsage(campaign.usage, { tokens: estimatedTokens, requests: 1 }) };
          if (mode === "provider") {
            await saveCampaign(o.owner, campaign);
            return jsonResponse(call.status ?? 502, { error: call.error, attempts: call.attempts, snapshot: quotaSnapshot(campaign.usage, campaign.quota) });
          }
          warnings.push("Free/low-cost provider unavailable; used the deterministic engine. " + call.error);
        }
      }
    }

    if (!angleList.length) angleList = generateAngles(campaign.brief);
    if (angleIds) angleList = angleList.filter((a) => angleIds?.has(a.id));
    const scored = scoreAngles(campaign.brief, angleList);
    const now = Date.now();
    const existing = new Map(campaign.assets.map((a) => [a.id, a]));
    const generated: CampaignAsset[] = [];
    for (const angle of scored) {
      for (const g of generateChannelAssets(campaign.brief, angle, channels)) {
        const assetId = `${angle.id}:${g.channel}`;
        const old = existing.get(assetId);
        const rubric = scoreAgainstRubric(g.body, campaign.brief, { channel: g.channel });
        if (!old) {
          generated.push({ ...g, id: assetId, state: "draft", createdAt: now, updatedAt: now, history: [], rubric });
          continue;
        }
        existing.delete(assetId);
        if (old.state === "exported") {
          generated.push(old); // exported is immutable: never rewrite it
        } else if (old.body === g.body && old.title === g.title) {
          generated.push({ ...old, rubric });
        } else {
          generated.push({
            ...g,
            id: assetId,
            rubric,
            state: "draft",
            createdAt: old.createdAt,
            updatedAt: now,
            history: [...old.history, { action: "edit", from: old.state, to: "draft", at: now, actor: "generator", note: "Regenerated content; re-review required." }],
          });
        }
      }
    }
    const assets = [...generated, ...existing.values()].sort((a, b) => channelOrder(a.channel) - channelOrder(b.channel) || a.angleId.localeCompare(b.angleId));
    const next: Campaign = { ...campaign, angles: scored, assets, updatedAt: now };
    const saved = saveCampaign(o.owner, { ...next, status: campaignStatus(next) });
    return jsonResponse(200, {
      campaign: saved,
      summary: campaignSummary(saved),
      engine,
      provider,
      warnings,
      anglesDistinct: anglesAreDistinct(saved.angles),
      quota: quotaSnapshot(saved.usage, saved.quota),
    });
  });
  return result;
}
