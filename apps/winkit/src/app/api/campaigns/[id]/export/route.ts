import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";
import { campaignSummary, exportBundle, markCampaignExported, type Campaign, type ExportFormat } from "@/lib/campaigns";
import { getCampaign, saveCampaign, withCampaignStore } from "../../_store";
import { formatErrorForLog } from "@/lib/errorInfo";

type Ctx = { params: Promise<{ id: string }> };

const formatOf = (v: unknown): ExportFormat => (v === "json" ? "json" : "markdown");

/**
 * GET /api/campaigns/:id/export?format=markdown|json&includeUnapproved=1
 * Read-only preview: nothing changes state.
 */
export async function GET(req: Request, ctx: Ctx) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const { id } = await ctx.params;
  const url = new URL(req.url);
  const format = formatOf(url.searchParams.get("format"));
  const includeUnapproved = url.searchParams.get("includeUnapproved") === "1";
  const campaign = getCampaign(o.owner, id);
  if (!campaign) return jsonResponse(404, { error: "campaign not found" });
  const bundle = exportBundle(campaign, format, { includeUnapproved });
  return jsonResponse(200, { committed: false, bundle, summary: campaignSummary(campaign) });
}

/**
 * POST /api/campaigns/:id/export
 * Body: { format?: "markdown"|"json", confirm?: true, includeUnapproved?: false }
 *
 * Without `confirm` this is the same read-only preview. With `confirm: true`
 * every Approved asset moves to Exported (locked) and the bundle is returned.
 * This is the ONLY terminal action, and it still posts nothing anywhere.
 */
export async function POST(req: Request, ctx: Ctx) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const { id } = await ctx.params;
  const body = await readJson(req, 32 * 1024).catch((e) => { console.warn("[b3:POST]", formatErrorForLog(e)); return null; });
  if (!body) return jsonResponse(400, { error: "invalid JSON body" });
  const format = formatOf(body.format);
  const includeUnapproved = body.includeUnapproved === true;
  if (body.confirm !== true) {
    const campaign = getCampaign(o.owner, id);
    if (!campaign) return jsonResponse(404, { error: "campaign not found" });
    const bundle = exportBundle(campaign, format, { includeUnapproved });
    return jsonResponse(200, {
      committed: false,
      bundle,
      summary: campaignSummary(campaign),
      note: "Preview only. Send confirm:true to lock approved assets as Exported. Nothing is ever posted automatically.",
    });
  }
  if (includeUnapproved) return jsonResponse(400, { error: "A committed export can only contain human-approved assets." });

  const result = await withCampaignStore(() => {
    const campaign = getCampaign(o.owner, id);
    if (!campaign) return jsonResponse(404, { error: "campaign not found" });
    const approved = campaign.assets.filter((a) => a.state === "approved");
    if (!approved.length) return jsonResponse(409, { error: "Nothing is approved yet. Review and approve at least one asset first." });
    const now = Date.now();
    const exported = markCampaignExported(campaign, now);
    const saved: Campaign = saveCampaign(o.owner, exported);
    const bundle = exportBundle(saved, format, { exportedAt: now });
    return jsonResponse(200, {
      committed: true,
      bundle,
      campaign: saved,
      summary: campaignSummary(saved, now),
      note: "Bundle ready. Assets are locked as Exported; nothing was posted to any external account.",
    });
  });
  return result;
}
