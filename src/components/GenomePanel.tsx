"use client";

import { GitBranch, Layers, Play, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { ArchiveEntryView, ArchiveSummary, BlendContributor, LineageResult } from "@/lib/evolutionArchive";
import type { AgentGenome, GenomeDiffEntry, GenomeValidation } from "@/lib/genome";

const API = "/api/genomes";

type ApiResult<T> = { data: T | null; error: string | null };

async function apiRequest<T>(url: string, init?: RequestInit): Promise<ApiResult<T>> {
  try {
    const res = await fetch(url, init);
    const body = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) return { data: null, error: body?.error ?? `Request failed (${res.status})` };
    return { data: body, error: null };
  } catch (e) {
    return { data: null, error: e instanceof Error ? e.message : "Network error" };
  }
}

const post = <T,>(url: string, body: unknown) =>
  apiRequest<T>(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

function EntryRow({ entry, selected, onSelect }: { entry: ArchiveEntryView; selected: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${selected ? "bg-white/[0.08]" : "hover:bg-white/[0.035]"}`}
      title={entry.summary}
    >
      <span className={`h-1.5 w-1.5 flex-none rounded-full ${entry.steppingStone ? "bg-amber-300/70" : "bg-emerald-300/80"}`} />
      <span className="min-w-0 flex-1 truncate text-[11.5px] text-white/70">{entry.name}</span>
      <span className="flex-none font-mono text-[9.5px] tabular-nums text-white/30">
        g{entry.generation} · {entry.cell}
      </span>
      <span className="w-7 flex-none text-right font-mono text-[10px] tabular-nums text-white/50">{entry.fitness.toFixed(0)}</span>
    </button>
  );
}

/**
 * Genome Archive & Lineage: the MAP-Elites niche grid, stepping stones, lineage breadcrumbs and
 * the 2D blend picker that maps a coordinate on the topographic plane onto archive champions.
 * Everything talks to /api/genomes; the panel never touches the filesystem.
 */
export function GenomePanel({ workspaceId }: { workspaceId: string }) {
  const [summary, setSummary] = useState<ArchiveSummary | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [lineage, setLineage] = useState<LineageResult | null>(null);
  const [child, setChild] = useState<{ genome: AgentGenome; validation: GenomeValidation; diff: GenomeDiffEntry[] } | null>(null);
  const [point, setPoint] = useState({ x: 0.5, y: 0.5 });
  const [fitness, setFitness] = useState(50);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [active, setActive] = useState<{ genomeId: string; genomeName: string; source: string; contributors?: BlendContributor[] } | null>(null);

  const applyArchive = useCallback((archive: ArchiveSummary) => {
    setSummary(archive);
    setSelectedId((prev) => prev ?? archive.champions[0]?.id ?? archive.steppingStones[0]?.id ?? null);
    setNotice("");
  }, []);

  useEffect(() => {
    let cancelled = false;
    void apiRequest<{ archive: ArchiveSummary }>(`${API}?workspaceId=${encodeURIComponent(workspaceId)}`).then(({ data, error }) => {
      if (cancelled) return;
      if (data) applyArchive(data.archive);
      else if (error) setNotice(error);
    });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, applyArchive]);

  const refresh = async () => {
    setBusy(true);
    const { data, error } = await apiRequest<{ archive: ArchiveSummary }>(`${API}?workspaceId=${encodeURIComponent(workspaceId)}`);
    if (data) applyArchive(data.archive);
    else if (error) setNotice(error);
    setBusy(false);
  };

  useEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    void apiRequest<{ lineage: LineageResult }>(`${API}/${encodeURIComponent(selectedId)}?workspaceId=${encodeURIComponent(workspaceId)}`).then(({ data }) => {
      if (!cancelled && data) setLineage(data.lineage);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedId, workspaceId]);

  const entries = useMemo(() => (summary ? [...summary.champions, ...summary.steppingStones] : []), [summary]);
  const selected = useMemo(() => entries.find((e) => e.id === selectedId) ?? null, [entries, selectedId]);

  const seed = async () => {
    setBusy(true);
    const { data, error } = await post<{ seeded: boolean; reason?: string; archive?: ArchiveSummary }>(API, { workspaceId, action: "seed" });
    if (data?.seeded && data.archive) {
      setSummary(data.archive);
      setNotice("Seeded from the topographic anchors");
    } else if (data?.reason) setNotice(data.reason);
    else if (error) setNotice(error);
    setBusy(false);
  };

  const runMutation = async (mode: "mutate" | "crossover") => {
    if (!selectedId) return;
    setBusy(true);
    const partnerId = [...(summary?.champions ?? []), ...(summary?.steppingStones ?? [])].find((e) => e.id !== selectedId)?.id;
    const { data, error } = await post<{ child: AgentGenome; validation: GenomeValidation; diff: GenomeDiffEntry[] }>(`${API}/mutate`, {
      workspaceId,
      mode,
      genomeId: selectedId,
      ...(mode === "crossover" && partnerId ? { partnerId } : {}),
      seed: String(Date.now()),
    });
    if (data) setChild({ genome: data.child, validation: data.validation, diff: data.diff });
    else if (error) setNotice(error);
    setBusy(false);
  };

  const archiveChild = async () => {
    if (!child) return;
    setBusy(true);
    const { data, error } = await post<{ outcome: string; archive: ArchiveSummary }>(API, {
      workspaceId,
      action: "record",
      genome: child.genome,
      fitness,
      noveltyThreshold: 0.15,
    });
    if (data) {
      setSummary(data.archive);
      if (data.outcome !== "rejected") setSelectedId(child.genome.id);
      setChild(null);
      setNotice(`Archived as ${data.outcome}`);
    } else if (error) setNotice(error);
    setBusy(false);
  };

  const activate = async (payload: { genomeId?: string; genome?: AgentGenome; point?: { x: number; y: number } }) => {
    setBusy(true);
    const { data, error } = await post<{ genomeId: string; genomeName: string; source: string; contributors?: BlendContributor[] }>(`${API}/activate`, {
      workspaceId,
      ...payload,
    });
    if (data) {
      setActive({ genomeId: data.genomeId, genomeName: data.genomeName, source: data.source, contributors: data.contributors });
      setNotice(`Activated ${data.genomeName}`);
    } else if (error) setNotice(error);
    setBusy(false);
  };

  const movePoint = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    setPoint({ x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)), y: Math.min(1, Math.max(0, 1 - (e.clientY - rect.top) / rect.height)) });
  };

  const empty = !summary?.champions.length && !summary?.steppingStones.length;

  return (
    <div className="space-y-3">
      <header className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[12px] font-medium text-white/80">Genome Archive</div>
          <div className="truncate font-mono text-[10px] tabular-nums text-white/30">
            {summary ? `${summary.stats.champions} niches · ${summary.stats.steppingStonesKept} stepping stones · ${summary.stats.evaluations} evals` : "Darwin · MAP-Elites"}
          </div>
        </div>
        <div className="flex flex-none gap-1">
          <button type="button" className="neo-btn h-7 rounded-lg px-2 text-[11px]" onClick={() => void refresh()} disabled={busy}>
            <Layers size={11} /> Refresh
          </button>
          {empty && (
            <button type="button" className="neo-btn h-7 rounded-lg px-2 text-[11px]" onClick={() => void seed()} disabled={busy}>
              <Plus size={11} /> Seed
            </button>
          )}
        </div>
      </header>

      <div className="rounded-2xl border border-white/[0.06] bg-black/20 p-3">
        <div className="mb-2 flex items-baseline justify-between">
          <span className="text-[10px] uppercase tracking-[0.14em] text-white/30">Behavior map</span>
          <span className="font-mono text-[10px] tabular-nums text-white/30">
            x {point.x.toFixed(2)} · y {point.y.toFixed(2)}
          </span>
        </div>
        <div
          role="presentation"
          onPointerDown={movePoint}
          className="relative aspect-square w-full cursor-crosshair touch-none overflow-hidden rounded-xl border border-white/[0.06] bg-[radial-gradient(circle_at_50%_45%,rgba(255,255,255,0.05),transparent_62%)]"
        >
          <div className="absolute inset-0 grid grid-cols-4 grid-rows-4 opacity-25" aria-hidden>
            {Array.from({ length: 16 }, (_, i) => (
              <div key={i} className="border border-white/[0.06]" />
            ))}
          </div>
          {entries.map((e) => (
            <button
              key={e.id}
              type="button"
              aria-label={e.name}
              title={`${e.name} · fit ${e.fitness.toFixed(0)} · nov ${e.novelty.toFixed(2)}`}
              onPointerDown={(ev) => {
                ev.stopPropagation();
                setSelectedId(e.id);
              }}
              className={`absolute h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full ${e.steppingStone ? "bg-amber-300/70" : "bg-emerald-300/80"}`}
              style={{ left: `${e.descriptor.pace * 100}%`, top: `${(1 - e.descriptor.independence) * 100}%` }}
            />
          ))}
          <div
            className="pointer-events-none absolute h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/70"
            style={{ left: `${point.x * 100}%`, top: `${(1 - point.y) * 100}%` }}
            aria-hidden
          />
        </div>
        <div className="mt-1 flex justify-between font-mono text-[9px] uppercase tracking-wide text-white/25">
          <span>rigor</span>
          <span>speed</span>
        </div>
        <button
          type="button"
          className="neo-btn mt-2 h-7 w-full rounded-lg text-[11px]"
          disabled={busy || !entries.length}
          onClick={() => void activate({ point })}
          title="Blend the archive champions nearest this coordinate and activate the result"
        >
          Blend &amp; activate at point
        </button>
      </div>

      <div className="max-h-44 space-y-0.5 overflow-y-auto pr-0.5">
        {(summary?.champions ?? []).map((e) => (
          <EntryRow key={e.id} entry={e} selected={e.id === selectedId} onSelect={() => setSelectedId(e.id)} />
        ))}
        {(summary?.steppingStones ?? []).map((e) => (
          <EntryRow key={e.id} entry={e} selected={e.id === selectedId} onSelect={() => setSelectedId(e.id)} />
        ))}
        {!entries.length && <div className="px-2 py-3 text-center text-[11px] text-white/30">No genomes yet. Seed the archive to start evolution.</div>}
      </div>

      {selected && (
        <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-2.5">
          <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.14em] text-white/30">
            <GitBranch size={10} /> Lineage
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1 font-mono text-[10px] text-white/45">
            {(lineage?.target.id === selected.id ? lineage.ancestors : [])
              .slice()
              .reverse()
              .slice(-4)
              .map((a) => (
                <span key={a.id} className="rounded bg-white/[0.05] px-1.5 py-0.5">
                  {a.name}
                </span>
              ))}
            <span className="rounded bg-white/[0.1] px-1.5 py-0.5 text-white/75">{selected.name}</span>
            {(lineage?.target.id === selected.id ? lineage.descendants : []).slice(0, 3).map((d) => (
              <span key={d.id} className="rounded bg-white/[0.05] px-1.5 py-0.5">
                {d.name}
              </span>
            ))}
            {lineage && lineage.depth > 0 && <span className="text-white/25">depth {lineage.depth}</span>}
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-1">
        <button type="button" className="neo-btn h-7 rounded-lg px-2 text-[11px]" disabled={!selectedId || busy} onClick={() => void runMutation("mutate")}>
          Mutate
        </button>
        <button type="button" className="neo-btn h-7 rounded-lg px-2 text-[11px]" disabled={!selectedId || busy || entries.length < 2} onClick={() => void runMutation("crossover")}>
          Crossover
        </button>
        <button type="button" className="neo-btn h-7 rounded-lg px-2 text-[11px]" disabled={!selectedId || busy} onClick={() => void activate({ genomeId: selectedId ?? undefined })}>
          <Play size={11} /> Activate
        </button>
      </div>

      {child && (
        <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate text-[11.5px] text-white/75">{child.genome.name}</span>
            <span className={`flex-none font-mono text-[9.5px] ${child.validation.ok ? "text-emerald-300/80" : "text-red-300/80"}`}>
              {child.validation.ok ? "valid" : "invalid"}
            </span>
          </div>
          <div className="mt-1 truncate font-mono text-[9.5px] text-white/30">
            {child.genome.id} · gen {child.genome.generation} · {child.diff.length} changes
          </div>
          <div className="mt-2 flex items-center gap-1">
            <input
              type="number"
              min={0}
              max={100}
              value={fitness}
              onChange={(e) => setFitness(Math.min(100, Math.max(0, Number(e.target.value) || 0)))}
              className="h-7 w-14 rounded-lg border border-white/10 bg-black/20 px-1.5 font-mono text-[11px] text-white/70 outline-none"
              aria-label="Fitness"
            />
            <button type="button" className="neo-btn h-7 rounded-lg px-2 text-[11px]" disabled={busy} onClick={() => void archiveChild()}>
              Archive
            </button>
            <button type="button" className="neo-btn h-7 rounded-lg px-2 text-[11px]" disabled={busy} onClick={() => void activate({ genome: child.genome })}>
              Activate
            </button>
          </div>
        </div>
      )}

      {active && (
        <div className="truncate font-mono text-[10px] text-emerald-200/70">
          Active · {active.genomeName} · {active.source}
          {active.contributors?.length ? ` · ${active.contributors.map((c) => `${c.name} ${(c.weight * 100).toFixed(0)}%`).join(", ")}` : ""}
        </div>
      )}
      {notice && <div className="text-[10.5px] leading-relaxed text-amber-200/70">{notice}</div>}
    </div>
  );
}
