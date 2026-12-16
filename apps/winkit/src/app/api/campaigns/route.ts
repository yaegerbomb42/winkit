import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";
import { ANGLE_INFO, CHANNEL_INFO, DEFAULT_QUOTA, campaignStatus, campaignSummary, createCampaign, generateCampaignContent, normalizeBrief, type QuotaConfig } from "@/lib/campaigns";
import { campaignRow, extractBrief, repoBriefInput } from "./_shared";
import { listCampaigns, saveCampaign, withCampaignStore } from "./_store";
import { formatErrorForLog } from "@/lib/errorInfo";

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** GET /api/campaigns — the owner's campaigns plus the Studio's static catalogs. */
export async function GET(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  return jsonResponse(200, {
    campaigns: listCampaigns(o.owner).map(campaignRow),
    channels: CHANNEL_INFO,
    angles: ANGLE_INFO,
    quotaDefaults: DEFAULT_QUOTA,
  });
}

/**
 * POST /api/campaigns — creates a campaign from a brief and/or a repo.
 * Body: { name?, audience?, tone?, brief?, repo?: { readme?, packageJson?, path? }, quota?, generate? }
 * Nothing is generated or sent anywhere unless `generate` is explicitly true.
 */
export async function POST(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const body = await readJson(req, 1024 * 1024).catch((e) => { console.warn("[b3:POST]", formatErrorForLog(e)); return null; });
  if (!body) return jsonResponse(400, { error: "invalid JSON body" });

  const repo = repoBriefInput(body);
  const extraction = extractBrief(repo);
  const explicit = body.brief ? normalizeBrief(body.brief) : null;
  const explicitCaps = body.brief && typeof body.brief === "object" && Array.isArray((body.brief as Record<string, unknown>).capabilities) ? ((body.brief as Record<string, unknown>).capabilities as unknown[]) : [];
  const explicitName = explicit && explicit.name !== "Untitled project" ? explicit.name : "";
  const brief = normalizeBrief({
    name: str(body.name) || explicitName || extraction?.brief.name || "",
    tagline: explicit?.tagline || extraction?.brief.tagline || "",
    audience: str(body.audience) || (explicit && explicit.audience !== "developers and technical teams" ? explicit.audience : "") || extraction?.brief.audience || "",
    tone: body.tone ?? explicit?.tone ?? extraction?.brief.tone,
    capabilities: explicitCaps.length ? explicit?.capabilities ?? [] : extraction?.brief.capabilities ?? [],
  });
  if (!brief.tagline && !brief.capabilities.length) {
    return jsonResponse(400, { error: "Provide a brief (name/tagline/capabilities) or repo README/package.json content." });
  }

  let campaign = createCampaign({ brief, quota: body.quota as Partial<QuotaConfig> | undefined });
  if (body.generate === true) {
    const generated = generateCampaignContent(campaign.brief);
    campaign = { ...campaign, angles: generated.angles, assets: generated.assets, updatedAt: Date.now() };
    campaign = { ...campaign, status: campaignStatus(campaign) };
  }
  const saved = await withCampaignStore(() => saveCampaign(o.owner, campaign));
  return jsonResponse(201, {
    campaign: saved,
    summary: campaignSummary(saved),
    warnings: [...repo.warnings, ...(extraction?.warnings ?? [])],
  });
}
