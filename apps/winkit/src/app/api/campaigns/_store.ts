/**
 * Campaign Studio store.
 *
 * Campaigns are per-owner JSON at ~/.winkit/campaigns.json (mode 0600, atomic
 * writes). This is host-side state only: provider credentials stay in the
 * SecretVault and never enter a campaign record.
 */
import fs from "node:fs";
import path from "node:path";
import { winkitHome, writePrivateFile } from "@/lib/server/vault";
import { normalizeBrief, normalizeQuota, scoreAgainstRubric, type Campaign, type CampaignAsset, type ChannelId, type QuotaUsage } from "@/lib/campaigns";
import { formatErrorForLog } from "@/lib/errorInfo";

type StoreFile = { v: 1; campaigns: Record<string, Campaign[]> };

const MAX_CAMPAIGNS_PER_OWNER = 40;
const MAX_ASSETS_PER_CAMPAIGN = 200;

function storePath(): string {
  return path.join(winkitHome(), "campaigns.json");
}

function load(): StoreFile {
  try {
    const j = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Partial<StoreFile>;
    const campaigns: Record<string, Campaign[]> = {};
    for (const [owner, list] of Object.entries(j.campaigns ?? {})) {
      if (!Array.isArray(list)) continue;
      campaigns[owner] = list.filter((c): c is Campaign => !!c && typeof c === "object" && typeof c.id === "string");
    }
    return { v: 1, campaigns };
  } catch {
    return { v: 1, campaigns: {} };
  }
}

function save(data: StoreFile) {
  writePrivateFile(storePath(), JSON.stringify(data, null, 2));
}

/** Normalizes a campaign read from disk or written by an older build. */
export function normalizeStoredCampaign(c: Campaign): Campaign {
  const now = Date.now();
  const brief = normalizeBrief(c.brief);
  const channels = new Set<string>(["landing-page", "show-hn", "product-hunt", "x-thread", "reddit", "discord", "demo-video"]);
  const assets: CampaignAsset[] = Array.isArray(c.assets)
    ? c.assets
        .filter((a) => a && typeof a.id === "string" && channels.has(String(a.channel)) && typeof a.body === "string")
        .slice(0, MAX_ASSETS_PER_CAMPAIGN)
        .map((a) => ({
          ...a,
          state: ["draft", "reviewed", "approved", "exported"].includes(a.state) ? a.state : "draft",
          history: Array.isArray(a.history) ? a.history.slice(-100) : [],
          rubric: a.rubric && typeof a.rubric.total === "number" ? a.rubric : scoreAgainstRubric(a.body, brief, { channel: a.channel as ChannelId }),
        }))
    : [];
  return {
    ...c,
    brief,
    quota: normalizeQuota(c.quota),
    usage: (c.usage && typeof c.usage === "object" ? c.usage : { requests: 0, tokens: 0, events: [] }) as QuotaUsage,
    angles: Array.isArray(c.angles) ? c.angles : [],
    assets,
    status: c.status ?? "drafting",
    createdAt: typeof c.createdAt === "number" ? c.createdAt : now,
    updatedAt: typeof c.updatedAt === "number" ? c.updatedAt : now,
    exportedAt: typeof c.exportedAt === "number" ? c.exportedAt : null,
  };
}

// Serialize read-modify-write cycles inside this process so two requests
// cannot drop each other's campaign (and concurrent generations cannot both
// pass the same quota check).
let tail: Promise<unknown> = Promise.resolve();
export function withCampaignStore<T>(fn: () => T | Promise<T>): Promise<T> {
  const run = tail.then(fn, fn);
  tail = run.catch((e) => { console.warn("[b3:usage]", formatErrorForLog(e)); });
  return run;
}

export function listCampaigns(owner: string): Campaign[] {
  return (load().campaigns[owner] ?? []).map(normalizeStoredCampaign).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getCampaign(owner: string, id: string): Campaign | null {
  return listCampaigns(owner).find((c) => c.id === id) ?? null;
}

export function saveCampaign(owner: string, campaign: Campaign): Campaign {
  const data = load();
  const next = normalizeStoredCampaign(campaign);
  const list = (data.campaigns[owner] ?? []).filter((c) => c.id !== next.id);
  data.campaigns[owner] = [next, ...list].slice(0, MAX_CAMPAIGNS_PER_OWNER);
  save(data);
  return next;
}

export function deleteCampaign(owner: string, id: string): boolean {
  const data = load();
  const list = data.campaigns[owner] ?? [];
  const next = list.filter((c) => c.id !== id);
  if (next.length === list.length) return false;
  data.campaigns[owner] = next;
  save(data);
  return true;
}
