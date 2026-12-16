"use client";

import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Download,
  FileText,
  Gauge,
  Globe,
  Loader2,
  Megaphone,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  Shield,
  Sparkles,
  Trash2,
  Video,
  X,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  ANGLE_INFO,
  ASSET_STATE_INFO,
  CHANNEL_INFO,
  TONE_INFO,
  type AngleId,
  type AssetAction,
  type AssetState,
  type Campaign,
  type CampaignAsset,
  type CampaignStatus,
  type CampaignSummary,
  type ChannelId,
  type ExportBundle,
  type ExportFormat,
  type QuotaSnapshot,
  type RubricResult,
  type Tone,
} from "@/lib/campaigns";

/* ───────────────────────── API shapes ───────────────────────── */

type CampaignRow = {
  id: string;
  name: string;
  tagline: string;
  status: CampaignStatus;
  assets: number;
  approved: number;
  exported: number;
  bestAngle: { id: AngleId; label: string; score: number } | null;
  averageScore: number;
  quota: QuotaSnapshot;
  updatedAt: number;
  createdAt: number;
};
type ListResponse = { campaigns: CampaignRow[]; quotaDefaults: { maxTokens: number; maxRequests: number } };
type CampaignResponse = { campaign: Campaign; summary: CampaignSummary };
type GenerateResponse = CampaignResponse & { engine: string; provider: { provider: string; model: string; latencyMs: number } | null; warnings: string[]; anglesDistinct: boolean };
type ChannelCritique = { channel: ChannelId; bestId: string | null; bestScore: number; runnerUpScore: number; delta: number; pass: boolean; variants: { assetId: string; angleId: string; score: number; grade: string; pass: boolean }[] };
type CritiqueResponse = CampaignResponse & { channels: ChannelCritique[]; angles: { distinct: boolean; similarity: { a: AngleId; b: AngleId; similarity: number }[] }; hookSuggestions: { channel: ChannelId; assetId: string; suggestion: string }[] };
type AssetResponse = { asset: CampaignAsset; summary: CampaignSummary; campaign: Campaign };
type ExportResponse = { committed: boolean; bundle: ExportBundle; summary: CampaignSummary; campaign?: Campaign; note?: string };

export type CampaignStudioProps = { apiBase?: string; initialCampaignId?: string; className?: string };

/* ───────────────────────── small visual atoms ───────────────────────── */

const scoreTone = (score: number) => (score >= 85 ? "text-emerald-300" : score >= 70 ? "text-teal-200" : score >= 55 ? "text-amber-200" : "text-red-300");
const scoreBar = (score: number) => (score >= 85 ? "bg-emerald-300/80" : score >= 70 ? "bg-teal-300/80" : score >= 55 ? "bg-amber-300/80" : "bg-red-300/70");

const STATE_TONE: Record<AssetState, string> = {
  draft: "border-white/[0.14] text-white/45",
  reviewed: "border-sky-300/30 text-sky-200/80",
  approved: "border-emerald-300/30 text-emerald-200/80",
  exported: "border-teal-300/40 text-teal-200/90",
};

const STATUS_TONE: Record<CampaignStatus, string> = {
  drafting: "border-white/[0.14] text-white/45",
  critiquing: "border-sky-300/25 text-sky-200/80",
  ready: "border-emerald-300/30 text-emerald-200/85",
  exported: "border-teal-300/40 text-teal-200/90",
};

function Chip({ children, tone = "border-white/[0.12] text-white/50", title }: { children: ReactNode; tone?: string; title?: string }) {
  return (
    <span title={title} className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.1em] ${tone}`}>
      {children}
    </span>
  );
}

function ChannelIcon({ channel, size = 13 }: { channel: ChannelId; size?: number }) {
  if (channel === "landing-page") return <Globe size={size} />;
  if (channel === "show-hn" || channel === "reddit") return <FileText size={size} />;
  if (channel === "product-hunt") return <Megaphone size={size} />;
  if (channel === "demo-video") return <Video size={size} />;
  return <MessageSquare size={size} />;
}

function ScoreBlock({ rubric, compact = false }: { rubric: RubricResult; compact?: boolean }) {
  return (
    <div className="min-w-0">
      <div className="flex items-baseline gap-1.5">
        <span className={`font-mono text-[22px] leading-none tabular-nums ${scoreTone(rubric.total)}`}>{rubric.total}</span>
        <span className="font-mono text-[10px] text-white/30">/100</span>
        <span className={`ml-auto font-mono text-[10px] ${rubric.pass ? "text-emerald-300/80" : "text-amber-200/80"}`}>
          {rubric.grade}
          {rubric.pass ? " · pass" : " · revise"}
        </span>
      </div>
      <div className="mt-2 flex gap-1">
        {Object.entries(rubric.dimensions).map(([k, v]) => (
          <div key={k} className="group relative flex-1" title={`${k}: ${v}`}>
            <div className="h-1 overflow-hidden rounded-full bg-white/[0.07]">
              <div className={`h-full rounded-full ${scoreBar(v)}`} style={{ width: `${Math.max(3, v)}%` }} />
            </div>
          </div>
        ))}
      </div>
      {!compact && (
        <div className="mt-1.5 flex flex-wrap gap-x-2.5 gap-y-0.5 font-mono text-[9px] text-white/25">
          <span>{rubric.stats.words} words</span>
          <span>{rubric.stats.capabilitiesMentioned} grounded</span>
          <span className={rubric.stats.hypeHits ? "text-amber-200/70" : ""}>{rubric.stats.hypeHits} hype</span>
          <span className={rubric.stats.unverifiedClaims ? "text-red-300/80" : ""}>{rubric.stats.unverifiedClaims} unverified</span>
        </div>
      )}
    </div>
  );
}

function MiniBar({ used, max, label, suffix, tone }: { used: number; max: number; label: string; suffix?: string; tone?: string }) {
  const pct = max > 0 ? Math.min(100, (used / max) * 100) : 0;
  const color = tone ?? (pct >= 100 ? "bg-red-300/80" : pct >= 80 ? "bg-amber-300/80" : "bg-teal-300/70");
  return (
    <div className="min-w-0 flex-1">
      <div className="mb-1 flex items-baseline justify-between gap-2 font-mono text-[9.5px] text-white/35">
        <span className="uppercase tracking-[0.12em]">{label}</span>
        <span className="tabular-nums text-white/50">
          {Math.round(used).toLocaleString()}
          <span className="text-white/25">/{Math.round(max).toLocaleString()}{suffix}</span>
        </span>
      </div>
      <div className="h-1 overflow-hidden rounded-full bg-white/[0.07]">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${Math.max(2, pct)}%` }} />
      </div>
    </div>
  );
}

function Empty({ icon, title, body }: { icon: ReactNode; title: string; body: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-[18px] border border-dashed border-white/[0.1] px-6 py-12 text-center">
      <div className="text-teal-200/70">{icon}</div>
      <div className="text-[13px] font-medium text-white/70">{title}</div>
      <div className="max-w-sm text-[12px] leading-relaxed text-white/35">{body}</div>
    </div>
  );
}

/* ───────────────────────── the studio ───────────────────────── */

export function CampaignStudio({ apiBase = "/api/campaigns", initialCampaignId, className = "" }: CampaignStudioProps) {
  const [rows, setRows] = useState<CampaignRow[]>([]);
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [summary, setSummary] = useState<CampaignSummary | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [tab, setTab] = useState<ChannelId>("landing-page");
  const [editing, setEditing] = useState<{ id: string; title: string; body: string } | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [showAngles, setShowAngles] = useState(true);
  const [critique, setCritique] = useState<CritiqueResponse | null>(null);
  const [exportFormat, setExportFormat] = useState<ExportFormat>("markdown");
  const [bundle, setBundle] = useState<ExportBundle | null>(null);
  const [exportArmed, setExportArmed] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [draft, setDraft] = useState({ name: "", tagline: "", audience: "developers", tone: "technical" as Tone, readme: "", packageJson: "", maxTokens: 150000, maxRequests: 80 });

  const api = useCallback(
    async <T,>(path: string, init: RequestInit = {}): Promise<T> => {
      const r = await fetch(apiBase + path, { headers: { "content-type": "application/json" }, cache: "no-store", ...init });
      const j = (await r.json().catch(() => ({}))) as T & { error?: string };
      if (!r.ok) throw new Error(j?.error || `Request failed (${r.status})`);
      return j;
    },
    [apiBase],
  );

  const applyCampaign = useCallback((next: Campaign, nextSummary?: CampaignSummary) => {
    setCampaign(next);
    if (nextSummary) setSummary(nextSummary);
  }, []);

  const loadList = useCallback(async () => {
    setListLoading(true);
    try {
      const j = await api<ListResponse>("");
      setRows(j.campaigns);
      setShowNew((prev) => (j.campaigns.length ? prev : true));
      return j.campaigns;
    } catch (e) {
      setError((e as Error).message);
      return [];
    } finally {
      setListLoading(false);
    }
  }, [api]);

  const loadCampaign = useCallback(
    async (id: string) => {
      try {
        const j = await api<CampaignResponse>(`/${encodeURIComponent(id)}`);
        applyCampaign(j.campaign, j.summary);
        setBundle(null);
        setExportArmed(false);
        setEditing(null);
        setNotice("");
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [api, applyCampaign],
  );

  useEffect(() => {
    void (async () => {
      const list = await loadList();
      const target = initialCampaignId ?? list[0]?.id;
      if (target) await loadCampaign(target);
    })();
  }, [initialCampaignId, loadList, loadCampaign]);

  const act = useCallback(async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }, []);

  const createCampaign = (generate: boolean) =>
    act("create", async () => {
      const j = await api<CampaignResponse & { warnings: string[] }>("", {
        method: "POST",
        body: JSON.stringify({
          name: draft.name,
          audience: draft.audience,
          tone: draft.tone,
          brief: { name: draft.name, tagline: draft.tagline, audience: draft.audience, tone: draft.tone, capabilities: [] },
          repo: { readme: draft.readme, packageJson: draft.packageJson },
          quota: { maxTokens: Number(draft.maxTokens) || undefined, maxRequests: Number(draft.maxRequests) || undefined },
          generate,
        }),
      });
      applyCampaign(j.campaign, j.summary);
      setShowNew(false);
      setNotice(j.warnings?.length ? j.warnings.join(" ") : generate ? "Campaign created and generated." : "Campaign created.");
      await loadList();
    });

  const generate = (mode: "auto" | "provider" | "template" = "auto") =>
    act("generate", async () => {
      if (!campaign) return;
      const j = await api<GenerateResponse>(`/${encodeURIComponent(campaign.id)}/generate`, { method: "POST", body: JSON.stringify({ mode }) });
      applyCampaign(j.campaign, j.summary);
      setCritique(null);
      setBundle(null);
      setExportArmed(false);
      const provider = j.provider ? ` via ${j.provider.provider}/${j.provider.model}` : "";
      setNotice(`Generated with ${j.engine}${provider}.${j.anglesDistinct ? "" : " Warning: angles overlap; review them."}${j.warnings.length ? " " + j.warnings.join(" ") : ""}`);
    });

  const critiqueCampaign = () =>
    act("critique", async () => {
      if (!campaign) return;
      const j = await api<CritiqueResponse>(`/${encodeURIComponent(campaign.id)}/critique`, { method: "POST", body: "{}" });
      applyCampaign(j.campaign, j.summary);
      setCritique(j);
      setNotice(j.angles.distinct ? "Re-scored. The three angles are distinct." : "Re-scored. The angles overlap: tighten the hooks.");
    });

  const assetAction = (asset: CampaignAsset, action: AssetAction, patch?: { title?: string; body?: string; note?: string }) =>
    act(`asset-${asset.id}-${action}`, async () => {
      if (!campaign) return;
      const j = await api<AssetResponse>(`/${encodeURIComponent(campaign.id)}/assets/${encodeURIComponent(asset.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ action, ...(patch ?? {}) }),
      });
      applyCampaign(j.campaign, j.summary);
      setEditing(null);
      setBundle(null);
      setExportArmed(false);
      setNotice(`${asset.channel} asset ${action === "edit" ? "edited and returned to draft" : action + "d"}.`);
    });

  const removeCampaign = () =>
    act("delete", async () => {
      if (!campaign) return;
      await api(`/${encodeURIComponent(campaign.id)}`, { method: "DELETE" });
      setCampaign(null);
      setSummary(null);
      setBundle(null);
      const list = await loadList();
      if (list[0]) await loadCampaign(list[0].id);
    });

  const runExport = (confirm: boolean) =>
    act(confirm ? "export-commit" : "export-preview", async () => {
      if (!campaign) return;
      const j = await api<ExportResponse>(`/${encodeURIComponent(campaign.id)}/export`, {
        method: "POST",
        body: JSON.stringify({ format: exportFormat, confirm }),
      });
      setBundle(j.bundle);
      if (j.campaign) applyCampaign(j.campaign, j.summary);
      setExportArmed(false);
      setNotice(confirm ? j.note ?? "Bundle exported. Approved assets are locked." : "Preview ready. Review it, then lock and export.");
    });

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice("Copied to clipboard.");
    } catch {
      setError("Clipboard is unavailable in this browser context.");
    }
  };

  const download = (b: ExportBundle) => {
    const blob = new Blob([b.content], { type: b.mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = b.filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const channelCounts = useMemo(() => {
    const counts: Partial<Record<ChannelId, number>> = {};
    for (const a of campaign?.assets ?? []) counts[a.channel] = (counts[a.channel] ?? 0) + 1;
    return counts;
  }, [campaign]);

  const channelAssets = useMemo(() => {
    if (!campaign) return [];
    const order = new Map(ANGLE_INFO.map((a, i) => [a.id, i]));
    return campaign.assets.filter((a) => a.channel === tab).sort((a, b) => (order.get(a.angleId) ?? 9) - (order.get(b.angleId) ?? 9));
  }, [campaign, tab]);

  const channelCritique = useMemo(() => critique?.channels.find((c) => c.channel === tab) ?? null, [critique, tab]);

  if (listLoading && !campaign) {
    return (
      <div className={`flex items-center justify-center rounded-[18px] border border-white/[0.08] bg-white/[0.02] py-24 text-white/40 ${className}`}>
        <Loader2 size={16} className="mr-2 animate-spin" /> Loading Campaign Studio…
      </div>
    );
  }

  return (
    <div className={`flex min-h-0 flex-col gap-3 ${className}`}>
      {/* header */}
      <header className="flex flex-wrap items-center gap-2 rounded-[18px] border border-white/[0.08] bg-white/[0.025] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="grid h-8 w-8 place-items-center rounded-[10px] border border-teal-300/25 bg-teal-300/[0.08] text-teal-200">
            <Sparkles size={15} />
          </div>
          <div className="min-w-0">
            <div className="truncate text-[13.5px] font-medium text-white/85">Growth & Campaign Studio</div>
            <div className="truncate text-[10.5px] text-white/35">Draft → Reviewed → Approved → Exported · human-approved, never auto-posted</div>
          </div>
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {campaign && summary && (
            <>
              <Chip tone={STATUS_TONE[summary.status]}>{summary.status}</Chip>
              <Chip title="Assets by state">
                {summary.byState.draft}D · {summary.byState.reviewed}R · {summary.byState.approved}A · {summary.byState.exported}E
              </Chip>
            </>
          )}
          {rows.length > 0 && (
            <select
              value={campaign?.id ?? ""}
              onChange={(e) => void loadCampaign(e.target.value)}
              className="h-8 max-w-[220px] rounded-[9px] border border-white/[0.1] bg-white/[0.04] px-2 text-[11.5px] text-white/70 outline-none focus:border-teal-300/40"
              aria-label="Switch campaign"
            >
              {rows.map((r) => (
                <option key={r.id} value={r.id} className="bg-[#0b0d10]">
                  {r.name} · {r.status}
                </option>
              ))}
            </select>
          )}
          <button type="button" className="neo-btn" onClick={() => setShowNew((v) => !v)}>
            <Plus size={12} /> New
          </button>
        </div>
      </header>

      {(error || notice) && (
        <div className={`flex items-start gap-2 rounded-[12px] border px-3 py-2 text-[11.5px] ${error ? "border-red-300/25 bg-red-300/[0.06] text-red-200/90" : "border-teal-300/20 bg-teal-300/[0.05] text-teal-100/80"}`}>
          {error ? <AlertTriangle size={13} className="mt-0.5 flex-none" /> : <Check size={13} className="mt-0.5 flex-none" />}
          <span className="min-w-0 flex-1">{error || notice}</span>
          <button type="button" className="text-white/30 hover:text-white/60" onClick={() => { setError(""); setNotice(""); }} aria-label="Dismiss">
            <X size={12} />
          </button>
        </div>
      )}

      {/* new campaign */}
      {(showNew || !campaign) && (
        <section className="rounded-[18px] border border-white/[0.08] bg-white/[0.025] p-4">
          <div className="mb-3 flex items-center gap-2">
            <Plus size={13} className="text-teal-200/80" />
            <h2 className="text-[12px] font-medium uppercase tracking-[0.14em] text-white/45">New campaign</h2>
            {rows.length > 0 && (
              <button type="button" className="ml-auto text-white/30 hover:text-white/60" onClick={() => setShowNew(false)} aria-label="Close">
                <X size={13} />
              </button>
            )}
          </div>
          <div className="grid gap-2.5 md:grid-cols-2 xl:grid-cols-4">
            <label className="flex flex-col gap-1">
              <span className="text-[10px] uppercase tracking-[0.12em] text-white/30">Product name</span>
              <input className="field" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Winkit" />
            </label>
            <label className="flex flex-col gap-1 md:col-span-2">
              <span className="text-[10px] uppercase tracking-[0.12em] text-white/30">One-liner</span>
              <input className="field" value={draft.tagline} onChange={(e) => setDraft({ ...draft, tagline: e.target.value })} placeholder="An agent workspace that runs local models without giving up your keys" />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] uppercase tracking-[0.12em] text-white/30">Tone</span>
              <select className="field h-[34px]" value={draft.tone} onChange={(e) => setDraft({ ...draft, tone: e.target.value as Tone })}>
                {TONE_INFO.map((t) => (
                  <option key={t.id} value={t.id} className="bg-[#0b0d10]">{t.label}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 md:col-span-2">
              <span className="text-[10px] uppercase tracking-[0.12em] text-white/30">Audience</span>
              <input className="field" value={draft.audience} onChange={(e) => setDraft({ ...draft, audience: e.target.value })} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] uppercase tracking-[0.12em] text-white/30">Token cap</span>
              <input className="field" type="number" min={0} value={draft.maxTokens} onChange={(e) => setDraft({ ...draft, maxTokens: Number(e.target.value) })} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] uppercase tracking-[0.12em] text-white/30">Request cap</span>
              <input className="field" type="number" min={0} value={draft.maxRequests} onChange={(e) => setDraft({ ...draft, maxRequests: Number(e.target.value) })} />
            </label>
          </div>
          <div className="mt-2.5 grid gap-2.5 md:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span className="text-[10px] uppercase tracking-[0.12em] text-white/30">README.md (optional · grounds capabilities)</span>
              <textarea className="field min-h-[74px] resize-y font-mono text-[11px]" value={draft.readme} onChange={(e) => setDraft({ ...draft, readme: e.target.value })} placeholder="# My project&#10;&#10;What it does…&#10;&#10;## Features&#10;- …" />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] uppercase tracking-[0.12em] text-white/30">package.json (optional)</span>
              <textarea className="field min-h-[74px] resize-y font-mono text-[11px]" value={draft.packageJson} onChange={(e) => setDraft({ ...draft, packageJson: e.target.value })} placeholder='{ "name": "my-project", "description": "…" }' />
            </label>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" className="neo-btn" data-on="true" disabled={busy === "create"} onClick={() => void createCampaign(false)}>
              {busy === "create" ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />} Create campaign
            </button>
            <button type="button" className="neo-btn" disabled={busy === "create"} onClick={() => void createCampaign(true)}>
              <Zap size={12} /> Create & generate
            </button>
            <span className="text-[10.5px] text-white/30">Generation only runs on your free/low-cost provider routes; nothing leaves this machine except that model call.</span>
          </div>
        </section>
      )}

      {!campaign ? (
        <Empty icon={<Megaphone size={22} />} title="No campaign selected" body="Create a campaign from a brief or paste a README to ground the copy in real capabilities." />
      ) : (
        <>
          {/* campaign bar */}
          <section className="rounded-[18px] border border-white/[0.08] bg-white/[0.025] px-4 py-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h1 className="truncate text-[15px] font-medium text-white/85">{campaign.name}</h1>
                  <Chip tone={STATUS_TONE[summary?.status ?? campaign.status]}>{summary?.status ?? campaign.status}</Chip>
                </div>
                <p className="truncate text-[11.5px] text-white/40">{campaign.brief.tagline || "No one-liner yet"}</p>
              </div>
              <div className="ml-auto flex flex-wrap items-center gap-1.5">
                <button type="button" className="neo-btn" data-on="true" disabled={!!busy} onClick={() => void generate("auto")}>
                  {busy === "generate" ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />} Generate
                </button>
                <button type="button" className="neo-btn" disabled={!!busy} onClick={() => void generate("template")} title="Deterministic engine: no provider call, no quota use">
                  <RefreshCw size={12} /> Template
                </button>
                <button type="button" className="neo-btn" disabled={!!busy || !campaign.assets.length} onClick={() => void critiqueCampaign()}>
                  {busy === "critique" ? <Loader2 size={12} className="animate-spin" /> : <Gauge size={12} />} Critique A/B
                </button>
                <button type="button" className="neo-btn" disabled={!!busy} onClick={() => { setBundle(null); setExportArmed(false); }}>
                  <Download size={12} /> Export
                </button>
                <button type="button" className="icon-btn text-red-300/60 hover:text-red-200" disabled={!!busy} onClick={removeCampaign} title="Delete campaign" aria-label="Delete campaign">
                  <Trash2 size={13} />
                </button>
              </div>
            </div>

            {summary && (
              <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-white/[0.06] pt-2.5">
                <MiniBar used={summary.quota.tokensUsed} max={summary.quota.maxTokens} label="Tokens" />
                <MiniBar used={summary.quota.requestsUsed} max={summary.quota.maxRequests} label="Requests" />
                <div className="min-w-[120px] flex-none font-mono text-[9.5px] text-white/35">
                  <span className="uppercase tracking-[0.12em]">Rate </span>
                  <span className="tabular-nums text-white/50">{summary.quota.rateUsed}/{summary.quota.rateUsed + summary.quota.rateRemaining}</span>
                  <span className="text-white/25"> this window</span>
                </div>
                <div className="flex flex-none items-center gap-1.5 font-mono text-[9.5px] text-white/35">
                  <Shield size={11} className="text-teal-300/60" />
                  {summary.approvedOrExported} approved · {summary.assets} assets · avg {summary.averageScore}
                </div>
              </div>
            )}
          </section>

          {/* angle comparison */}
          <section className="rounded-[18px] border border-white/[0.08] bg-white/[0.02]">
            <button type="button" className="flex w-full items-center gap-2 px-4 py-2.5 text-left" onClick={() => setShowAngles((v) => !v)}>
              {showAngles ? <ChevronDown size={13} className="text-white/30" /> : <ChevronRight size={13} className="text-white/30" />}
              <span className="text-[11px] font-medium uppercase tracking-[0.14em] text-white/45">A/B positioning angles</span>
              <span className="ml-auto flex items-center gap-1.5 font-mono text-[9.5px] text-white/30">
                {campaign.angles.length} scored
                {critique && (critique.angles.distinct ? <Chip tone="border-emerald-300/25 text-emerald-200/70">distinct</Chip> : <Chip tone="border-amber-300/30 text-amber-200/80">overlap</Chip>)}
              </span>
            </button>
            {showAngles && (
              <div className="grid gap-2 px-3 pb-3 lg:grid-cols-3">
                {campaign.angles.length === 0 && <div className="col-span-full px-2 py-6 text-center text-[11.5px] text-white/30">No angles yet. Generate to create the three positioning variants.</div>}
                {campaign.angles.map((a) => (
                  <article key={a.id} className="flex min-w-0 flex-col rounded-[14px] border border-white/[0.07] bg-white/[0.02] p-3">
                    <div className="mb-2 flex items-center gap-1.5">
                      <Chip tone="border-white/[0.12] text-white/50">#{a.rank}</Chip>
                      <span className="truncate text-[11.5px] font-medium text-white/70">{a.label}</span>
                    </div>
                    <ScoreBlock rubric={a.rubric} compact />
                    <p className="mt-2.5 text-[12.5px] leading-snug text-white/75">{a.hook}</p>
                    <p className="mt-1.5 text-[11px] leading-relaxed text-white/35">{a.thesis}</p>
                    <ul className="mt-2 space-y-1">
                      {a.proof.map((p) => (
                        <li key={p} className="flex gap-1.5 text-[10.5px] leading-snug text-white/40">
                          <Check size={10} className="mt-0.5 flex-none text-teal-300/60" />
                          <span>{p}</span>
                        </li>
                      ))}
                    </ul>
                    {a.rubric.hookSuggestions.length > 0 && (
                      <details className="mt-2 border-t border-white/[0.06] pt-1.5">
                        <summary className="cursor-pointer text-[10px] uppercase tracking-[0.1em] text-white/30">Hook fixes</summary>
                        <ul className="mt-1 space-y-1">
                          {a.rubric.hookSuggestions.map((h) => (
                            <li key={h} className="text-[10.5px] leading-snug text-teal-100/60">→ {h}</li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </article>
                ))}
              </div>
            )}
          </section>

          {/* channels */}
          <section className="flex min-h-0 flex-col rounded-[18px] border border-white/[0.08] bg-white/[0.02]">
            <div className="scroll flex items-center gap-1 overflow-x-auto border-b border-white/[0.06] px-2 py-1.5">
              {CHANNEL_INFO.map((c) => {
                const on = tab === c.id;
                const count = channelCounts[c.id] ?? 0;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setTab(c.id)}
                    className={`flex flex-none items-center gap-1.5 rounded-[9px] px-2.5 py-1.5 text-[11px] transition-colors ${on ? "bg-white/[0.08] text-white/85" : "text-white/40 hover:bg-white/[0.04] hover:text-white/65"}`}
                    title={c.blurb}
                  >
                    <ChannelIcon channel={c.id} />
                    {c.label}
                    {count > 0 && <span className="font-mono text-[9px] text-white/25">{count}</span>}
                  </button>
                );
              })}
              {channelCritique && (
                <span className="ml-auto flex flex-none items-center gap-1.5 pr-1 font-mono text-[9.5px] text-white/30">
                  best <span className={scoreTone(channelCritique.bestScore)}>{channelCritique.bestScore}</span>
                  {channelCritique.delta > 0 && <span className="text-white/20">+{channelCritique.delta} over next</span>}
                </span>
              )}
            </div>

            <div className="grid gap-2 p-2.5 xl:grid-cols-3">
              {channelAssets.length === 0 && (
                <div className="col-span-full">
                  <Empty icon={<ChannelIcon channel={tab} size={20} />} title={`No ${CHANNEL_INFO.find((c) => c.id === tab)?.label ?? tab} assets`} body="Generate this campaign to create one asset per positioning angle, or switch channels." />
                </div>
              )}
              {channelAssets.map((asset) => {
                const isEditing = editing?.id === asset.id;
                const isBest = channelCritique?.bestId === asset.id;
                return (
                  <article key={asset.id} className={`flex min-w-0 flex-col rounded-[14px] border bg-white/[0.02] ${isBest ? "border-teal-300/25" : "border-white/[0.07]"}`}>
                    <header className="flex items-start gap-2 px-3 pt-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[11.5px] font-medium text-white/70">{ANGLE_INFO.find((a) => a.id === asset.angleId)?.label ?? asset.angleId}</span>
                          {isBest && <Chip tone="border-teal-300/30 text-teal-200/80">best</Chip>}
                        </div>
                        <div className="mt-1 flex items-center gap-1.5">
                          <Chip tone={STATE_TONE[asset.state]}>{ASSET_STATE_INFO[asset.state].label}</Chip>
                          <Chip tone="border-white/[0.1] text-white/35" title="Channel">{CHANNEL_INFO.find((c) => c.id === asset.channel)?.short}</Chip>
                        </div>
                      </div>
                      <div className="w-[92px] flex-none">
                        <ScoreBlock rubric={asset.rubric} compact />
                      </div>
                    </header>

                    <div className="mt-2 px-3">
                      {isEditing ? (
                        <div className="flex flex-col gap-1.5">
                          <input className="field text-[11.5px]" value={editing.title} onChange={(e) => setEditing({ ...editing, title: e.target.value })} />
                          <textarea className="field min-h-[220px] resize-y font-mono text-[10.5px] leading-relaxed" value={editing.body} onChange={(e) => setEditing({ ...editing, body: e.target.value })} />
                          <div className="flex items-center gap-1.5">
                            <button type="button" className="neo-btn" data-on="true" disabled={!!busy} onClick={() => void assetAction(asset, "edit", { title: editing.title, body: editing.body })}>
                              {busy?.startsWith(`asset-${asset.id}`) ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />} Save → draft
                            </button>
                            <button type="button" className="neo-btn" onClick={() => setEditing(null)}>
                              <X size={11} /> Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className={`scroll relative max-h-[300px] overflow-auto whitespace-pre-wrap pr-1 text-[11.5px] leading-relaxed text-white/65 ${expanded[asset.id] ? "max-h-none" : ""}`}>{asset.body}</div>
                          {asset.body.length > 800 && (
                            <button type="button" className="mt-1 text-[10px] text-teal-200/60 hover:text-teal-200" onClick={() => setExpanded((x) => ({ ...x, [asset.id]: !x[asset.id] }))}>
                              {expanded[asset.id] ? "Collapse" : "Expand full asset"}
                            </button>
                          )}
                        </>
                      )}
                    </div>

                    {asset.rubric.issues.length > 0 && (
                      <details className="mx-3 mt-2 rounded-[9px] border border-amber-300/15 bg-amber-300/[0.03] px-2 py-1.5">
                        <summary className="cursor-pointer text-[10px] uppercase tracking-[0.1em] text-amber-200/60">{asset.rubric.issues.length} rubric notes</summary>
                        <ul className="mt-1 space-y-1">
                          {asset.rubric.issues.slice(0, 4).map((i, n) => (
                            <li key={n} className="text-[10.5px] leading-snug text-white/40">
                              <span className={`font-mono text-[9px] uppercase ${i.severity === 3 ? "text-red-300/80" : "text-amber-200/70"}`}>{i.kind}</span>{" "}
                              {i.fix}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}

                    <footer className="mt-auto flex flex-wrap items-center gap-1 border-t border-white/[0.05] px-2.5 py-2">
                      <button type="button" className="icon-btn" title="Copy asset" onClick={() => void copy(asset.body)}>
                        <Copy size={12} />
                      </button>
                      {(asset.state === "draft" || asset.state === "reviewed" || asset.state === "approved") && (
                        <button type="button" className="icon-btn" title="Edit (returns to draft)" onClick={() => setEditing({ id: asset.id, title: asset.title, body: asset.body })}>
                          <Pencil size={12} />
                        </button>
                      )}
                      {asset.state === "draft" && (
                        <button type="button" className="neo-btn !h-6 !px-2 !text-[10px]" disabled={!!busy} onClick={() => void assetAction(asset, "review")}>
                          <Clock size={10} /> Review
                        </button>
                      )}
                      {asset.state === "reviewed" && (
                        <>
                          <button type="button" className="neo-btn !h-6 !px-2 !text-[10px]" data-on="true" disabled={!!busy} onClick={() => void assetAction(asset, "approve")}>
                            <Check size={10} /> Approve
                          </button>
                          <button type="button" className="neo-btn !h-6 !px-2 !text-[10px]" disabled={!!busy} onClick={() => void assetAction(asset, "reject", { note: "Rejected in studio" })}>
                            <X size={10} /> Reject
                          </button>
                        </>
                      )}
                      {asset.state === "approved" && (
                        <button type="button" className="neo-btn !h-6 !px-2 !text-[10px]" disabled={!!busy} onClick={() => void assetAction(asset, "reject", { note: "Approval withdrawn" })}>
                          <X size={10} /> Withdraw
                        </button>
                      )}
                      {asset.state === "exported" && <span className="ml-auto flex items-center gap-1 font-mono text-[9px] uppercase tracking-wide text-teal-200/50"><Shield size={10} /> locked</span>}
                    </footer>
                  </article>
                );
              })}
            </div>
          </section>

          {/* export */}
          <section className="rounded-[18px] border border-white/[0.08] bg-white/[0.02] px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <Download size={13} className="text-teal-200/70" />
              <h2 className="text-[11px] font-medium uppercase tracking-[0.14em] text-white/45">Launch bundle</h2>
              <div className="ml-auto flex items-center gap-1 rounded-[9px] border border-white/[0.08] p-0.5">
                {(["markdown", "json"] as ExportFormat[]).map((f) => (
                  <button key={f} type="button" onClick={() => setExportFormat(f)} className={`rounded-[7px] px-2 py-1 font-mono text-[10px] uppercase ${exportFormat === f ? "bg-white/[0.08] text-white/80" : "text-white/35 hover:text-white/60"}`}>
                    {f}
                  </button>
                ))}
              </div>
              <button type="button" className="neo-btn" disabled={!!busy} onClick={() => void runExport(false)}>
                {busy === "export-preview" ? <Loader2 size={11} className="animate-spin" /> : <FileText size={11} />} Preview
              </button>
              {exportArmed ? (
                <span className="flex items-center gap-1.5">
                  <button type="button" className="neo-btn" data-on="true" disabled={!!busy} onClick={() => void runExport(true)}>
                    {busy === "export-commit" ? <Loader2 size={11} className="animate-spin" /> : <Shield size={11} />} Confirm lock & export
                  </button>
                  <button type="button" className="icon-btn" onClick={() => setExportArmed(false)} aria-label="Cancel export">
                    <X size={12} />
                  </button>
                </span>
              ) : (
                <button type="button" className="neo-btn" disabled={!!busy || !summary?.approvedOrExported} onClick={() => setExportArmed(true)} title="Locks approved assets as Exported">
                  <Send size={11} /> Lock & export
                </button>
              )}
            </div>
            <p className="mt-1.5 text-[10.5px] text-white/30">
              Only <span className="text-white/50">Approved</span> assets enter the bundle. Exporting locks them as <span className="text-white/50">Exported</span>; it never posts to X, Reddit, HN, email or any other account.
            </p>
            {bundle && (
              <div className="mt-2.5">
                <div className="mb-1 flex flex-wrap items-center gap-2 font-mono text-[9.5px] text-white/30">
                  <Chip tone={bundle.included.length ? "border-teal-300/25 text-teal-200/70" : "border-white/[0.12] text-white/40"}>{bundle.included.length} included</Chip>
                  <Chip tone={bundle.excluded ? "border-amber-300/25 text-amber-200/70" : "border-white/[0.12] text-white/40"}>{bundle.excluded} excluded</Chip>
                  <span>{bundle.filename}</span>
                  <span className="ml-auto flex items-center gap-1">
                    <button type="button" className="icon-btn" title="Copy bundle" onClick={() => void copy(bundle.content)}>
                      <Copy size={12} />
                    </button>
                    <button type="button" className="icon-btn" title="Download bundle" onClick={() => download(bundle)}>
                      <Download size={12} />
                    </button>
                  </span>
                </div>
                <pre className="scroll max-h-[300px] overflow-auto rounded-[10px] border border-white/[0.07] bg-black/30 p-3 font-mono text-[10.5px] leading-relaxed text-white/55">{bundle.content}</pre>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

export default CampaignStudio;
