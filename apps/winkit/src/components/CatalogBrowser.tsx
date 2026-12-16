"use client";

import { RefreshCw, Search } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { matchesQuery, sortCatalogEntries, type CatalogEntry, type CatalogSnapshot, type TrustTier } from "@/lib/catalog-schema";
import { getSettings, updateSettings, type Settings } from "@/lib/settings";
import { daemonBase } from "@/lib/daemon";
import { formatErrorForLog } from "@/lib/errorInfo";

const DB = "winkit_catalog_v1";
const TRUST_FILTERS: (TrustTier | "all")[] = ["all", "builtin", "official", "verified", "community"];
const KIND_FILTERS = ["all", "mcp", "tool", "connector"] as const;

export const TRUST_COLORS: Record<TrustTier, string> = {
  builtin: "rgb(94 234 212 / 0.85)",
  official: "rgb(147 197 253 / 0.9)",
  verified: "rgb(167 243 208 / 0.9)",
  community: "rgb(253 224 71 / 0.85)",
  blocked: "rgb(252 165 165 / 0.9)",
};

export function TrustBadge({ trust }: { trust: TrustTier }) {
  return (
    <span className="rounded-full border border-white/10 px-1.5 py-px font-mono text-[9.5px] uppercase tracking-wide" style={{ color: TRUST_COLORS[trust] }}>
      {trust}
    </span>
  );
}

type Cached = { etag: string; snapshot: CatalogSnapshot };

function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore("snapshots");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function readCached(): Promise<Cached | null> {
  try {
    const db = await idb();
    return await new Promise((resolve) => {
      const r = db.transaction("snapshots").objectStore("snapshots").get("latest");
      r.onsuccess = () => resolve((r.result as Cached) ?? null);
      r.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function writeCached(c: Cached) {
  try {
    const db = await idb();
    db.transaction("snapshots", "readwrite").objectStore("snapshots").put(c, "latest");
  } catch {}
}

export async function loadCatalog(): Promise<{ snapshot: CatalogSnapshot; source: string }> {
  const cached = await readCached();
  try {
    const r = await fetch("/api/catalog", { headers: cached ? { "if-none-match": cached.etag } : {}, cache: "no-store" });
    if (r.status === 304 && cached) return { snapshot: cached.snapshot, source: "cached" };
    if (!r.ok) throw new Error("catalog " + r.status);
    const snapshot = (await r.json()) as CatalogSnapshot;
    await writeCached({ etag: snapshot.etag, snapshot });
    return { snapshot, source: r.headers.get("x-winkit-catalog-source") ?? "live" };
  } catch {
    if (cached) return { snapshot: cached.snapshot, source: "offline-cache" };
    throw new Error("catalog unavailable");
  }
}

export async function refreshCatalog(): Promise<void> {
  const r = await fetch("/api/catalog/refresh", { method: "POST", credentials: "same-origin" });
  if (!r.ok && r.status !== 429) throw new Error("refresh failed");
}

type InstallState = { id: string; text: string; tone: "ok" | "warn" | "err" } | null;

export type InstalledMcp = {
  version?: string;
  health?: { status: "ok" | "failed"; toolCount?: number; checkedAt?: string; error?: string };
};

export function HealthBadge({ health }: { health?: InstalledMcp["health"] }) {
  if (!health) return null;
  const ok = health.status === "ok";
  return (
    <span
      className="rounded-full border border-white/10 px-1.5 py-px font-mono text-[9.5px] uppercase tracking-wide"
      style={{ color: ok ? "rgb(167 243 208 / 0.9)" : "rgb(252 165 165 / 0.9)" }}
      title={ok ? "Health probe passed" + (health.checkedAt ? " · " + new Date(health.checkedAt).toLocaleString() : "") : health.error || "Health probe failed"}
    >
      {ok ? "healthy" + (typeof health.toolCount === "number" ? " · " + health.toolCount + " tools" : "") : "unhealthy"}
    </span>
  );
}

export function CatalogBrowser({ s, compact = false }: { s: Settings; compact?: boolean }) {
  const [snapshot, setSnapshot] = useState<CatalogSnapshot | null>(null);
  const [source, setSource] = useState("");
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query);
  const [trust, setTrust] = useState<(typeof TRUST_FILTERS)[number]>("all");
  const [kind, setKind] = useState<(typeof KIND_FILTERS)[number]>("mcp");
  const [category, setCategory] = useState("all");
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [install, setInstall] = useState<InstallState>(null);
  const [pendingApproval, setPendingApproval] = useState<CatalogEntry | null>(null);
  const baseLimit = compact ? 8 : 40;
  const filterKey = [deferred, trust, kind, category, compact].join("|");
  const [page, setPage] = useState({ key: filterKey, limit: baseLimit });
  // Changing a filter resets pagination by derivation (no setState-in-effect cascade).
  const limit = page.key === filterKey ? page.limit : baseLimit;
  const [installed, setInstalled] = useState<Record<string, InstalledMcp>>({});

  useEffect(() => {
    let alive = true;
    const cur = getSettings();
    if (!cur.daemonToken) return;
    const q = new URLSearchParams({ workspaceId: cur.workspaceId || "default", daemonUrl: daemonBase(cur) });
    fetch("/api/vm/mcp/install?" + q.toString(), {
      credentials: "same-origin",
      headers: { "x-winkit-daemon-token": cur.daemonToken },
    })
      .then((r) => r.json().catch(() => ({})))
      .then((j: { servers?: Record<string, InstalledMcp> }) => {
        if (alive && j.servers) setInstalled(j.servers);
      })
      .catch((e) => { console.warn("[b3:CatalogBrowser]", formatErrorForLog(e)); });
    return () => {
      alive = false;
    };
  }, []);

  const reload = async () => {
    try {
      const r = await loadCatalog();
      setSnapshot(r.snapshot);
      setSource(r.source);
      setLoadError("");
    } catch (e) {
      setSource("unavailable");
      setLoadError(e instanceof Error ? e.message : "catalog unavailable");
    }
  };

  useEffect(() => {
    let alive = true;
    loadCatalog()
      .then((r) => {
        if (!alive) return;
        setSnapshot(r.snapshot);
        setSource(r.source);
        setLoadError("");
      })
      .catch((e) => {
        if (!alive) return;
        setSource("unavailable");
        setLoadError(e instanceof Error ? e.message : "catalog unavailable");
      });
    return () => {
      alive = false;
    };
  }, []);

  const counts = useMemo(() => {
    const all = (snapshot?.entries ?? []).filter((e) => e.trust !== "blocked");
    const trustCounts: Record<string, number> = { all: all.length };
    for (const t of TRUST_FILTERS) if (t !== "all") trustCounts[t] = all.filter((e) => e.trust === t).length;
    const kindCounts: Record<string, number> = { all: all.length };
    for (const k of KIND_FILTERS) if (k !== "all") kindCounts[k] = all.filter((e) => e.kind === k).length;
    const categories = new Map<string, number>();
    for (const e of all) categories.set(e.category, (categories.get(e.category) ?? 0) + 1);
    return { trust: trustCounts, kind: kindCounts, categories: [...categories.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])) };
  }, [snapshot]);

  const results = useMemo(() => {
    const all = snapshot?.entries ?? [];
    const filtered = all.filter(
      (e) => e.trust !== "blocked" && (trust === "all" || e.trust === trust) && (kind === "all" || e.kind === kind) && (category === "all" || e.category === category) && matchesQuery(e, deferred),
    );
    // Snapshots cached before trust-first ordering (or a live search merge) may arrive A–Z.
    return sortCatalogEntries(filtered);
  }, [snapshot, trust, kind, category, deferred]);

  const doRefresh = async () => {
    setBusy(true);
    setLoadError("");
    try {
      await refreshCatalog();
      await reload();
    } catch (e) {
      setSource("refresh failed");
      setLoadError(e instanceof Error ? e.message : "refresh failed");
    } finally {
      setBusy(false);
    }
  };

  const installEntry = async (entry: CatalogEntry, approveCommunity = false) => {
    setInstall({ id: entry.id, text: "Preparing pinned install…", tone: "warn" });
    const cur = getSettings();
    try {
      const r = await fetch("/api/vm/mcp/install", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", "x-winkit-daemon-token": cur.daemonToken },
        body: JSON.stringify({ id: entry.id, workspaceId: cur.workspaceId || "default", approveCommunity, secrets: cur.connectors, daemonUrl: cur.daemonToken ? daemonBase(cur) : undefined }),
      });
      const j = (await r.json().catch(() => ({}))) as {
        state?: string;
        error?: string;
        missingSecrets?: string[];
        plan?: { package?: { version?: string } };
        daemon?: { lock?: InstalledMcp; health?: InstalledMcp["health"] };
      };
      if (j.state === "approval-required") {
        setPendingApproval(entry);
        setInstall({ id: entry.id, text: "Community server: approval required", tone: "warn" });
        return;
      }
      if (j.state === "missing-secrets") {
        setInstall({ id: entry.id, text: "Missing secrets: " + (j.missingSecrets ?? []).join(", "), tone: "warn" });
        return;
      }
      if (!r.ok) {
        setInstall({ id: entry.id, text: j.error ?? "install failed", tone: "err" });
        return;
      }
      const localId = entry.id.replace(/^mcp:/, "");
      if (s.mcpEnabled && entry.trust === "builtin" && !localId.includes("/")) updateSettings({ mcpEnabled: [...new Set([...s.mcpEnabled, localId])] });
      setPendingApproval(null);
      if (j.state === "installed" && j.daemon?.lock) {
        setInstalled((prev) => ({ ...prev, [entry.id]: j.daemon!.lock! }));
      }
      const health = j.daemon?.health;
      const healthText = health ? (health.status === "ok" ? " · healthy, " + (health.toolCount ?? 0) + " tools" : " · health probe failed") : "";
      setInstall({
        id: entry.id,
        text: (j.state === "installed" ? "Installed in VM" : "Pinned plan ready") + (j.plan?.package?.version ? " · v" + j.plan.package.version : "") + healthText,
        tone: health && health.status !== "ok" ? "warn" : "ok",
      });
    } catch {
      setInstall({ id: entry.id, text: "install request failed", tone: "err" });
    }
  };

  const uninstallEntry = async (entry: CatalogEntry) => {
    setInstall({ id: entry.id, text: "Uninstalling…", tone: "warn" });
    const cur = getSettings();
    try {
      const q = new URLSearchParams({ id: entry.id, workspaceId: cur.workspaceId || "default", daemonUrl: daemonBase(cur) });
      const r = await fetch("/api/vm/mcp/install?" + q.toString(), {
        method: "DELETE",
        credentials: "same-origin",
        headers: { "x-winkit-daemon-token": cur.daemonToken },
      });
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) {
        setInstall({ id: entry.id, text: j.error ?? "uninstall failed", tone: "err" });
        return;
      }
      setInstalled((prev) => {
        const next = { ...prev };
        delete next[entry.id];
        return next;
      });
      setInstall({ id: entry.id, text: "Uninstalled", tone: "ok" });
    } catch {
      setInstall({ id: entry.id, text: "uninstall request failed", tone: "err" });
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <label className="relative min-w-0 flex-1">
          <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-white/35" />
          <input className="field !h-8 !pl-7 text-[12px]" placeholder="Search catalog…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search catalog" />
        </label>
        <button onClick={doRefresh} disabled={busy} className="neo-btn h-8 gap-1.5 rounded-lg px-2.5 text-[11.5px] disabled:opacity-40" title="Refresh catalog">
          <RefreshCw size={12} className={busy ? "animate-spin" : ""} />
          {!compact && <span>Refresh Catalog</span>}
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {KIND_FILTERS.map((k) => (
          <button key={k} className="seg !h-6 !px-2 text-[10.5px]" data-on={kind === k} onClick={() => setKind(k)}>
            {k} <span className="text-white/30">{counts.kind[k] ?? 0}</span>
          </button>
        ))}
        <span className="mx-1 w-px bg-white/10" />
        {TRUST_FILTERS.map((t) => (
          <button key={t} className="seg !h-6 !px-2 text-[10.5px]" data-on={trust === t} onClick={() => setTrust(t)}>
            {t} <span className="text-white/30">{counts.trust[t] ?? 0}</span>
          </button>
        ))}
        <select className="field !h-6 !w-auto !px-2 text-[10.5px]" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Filter by category">
          <option value="all">all categories ({counts.trust.all ?? 0})</option>
          {counts.categories.map(([c, n]) => (
            <option key={c} value={c}>
              {c} ({n})
            </option>
          ))}
        </select>
      </div>
      <div className="font-mono text-[10.5px] text-white/35">
        {results.length} results · showing {Math.min(limit, results.length)}
        {source ? " · " + source : ""}
        {snapshot && (
          <span title={new Date(snapshot.generatedAt).toLocaleString()}> · last synced {new Date(snapshot.generatedAt).toLocaleTimeString()}</span>
        )}
      </div>
      {loadError && (
        <div className="flex items-center gap-2 rounded-lg border border-red-300/20 bg-red-400/[0.06] px-2 py-1 text-[11px] text-red-200/80">
          <span className="min-w-0 flex-1 truncate" title={loadError}>
            {loadError}
          </span>
          <button className="text-teal-100/80 hover:text-white" onClick={() => void reload()}>
            Retry
          </button>
        </div>
      )}
      <div className={"scroll space-y-1 overflow-y-auto " + (compact ? "max-h-64" : "max-h-[420px]")}>
        {results.slice(0, limit).map((e) => (
          <div key={e.id} className="rounded-xl px-2 py-1.5 hover:bg-white/[0.03]">
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-[12.5px] text-white/80" title={e.name}>
                {e.title}
              </span>
              <TrustBadge trust={e.trust} />
              {installed[e.id] && <HealthBadge health={installed[e.id].health} />}
              {e.kind === "mcp" &&
                (installed[e.id] ? (
                  <span className="flex items-center gap-2">
                    <button className="text-[11px] text-teal-100/70 hover:text-white" onClick={() => installEntry(e)}>
                      reinstall
                    </button>
                    <button className="text-[11px] text-red-200/70 hover:text-white" onClick={() => uninstallEntry(e)}>
                      uninstall
                    </button>
                  </span>
                ) : (
                  <button className="text-[11px] text-teal-100/70 hover:text-white" onClick={() => installEntry(e)}>
                    install
                  </button>
                ))}
            </div>
            {!compact && e.description && <div className="mt-0.5 line-clamp-2 text-[11px] text-white/40">{e.description}</div>}
            {install?.id === e.id && <div className={"mt-0.5 text-[11px] " + (install.tone === "err" ? "text-red-300/80" : install.tone === "warn" ? "text-amber-200/80" : "text-emerald-200/80")}>{install.text}</div>}
            {pendingApproval?.id === e.id && (
              <div className="mt-1 flex gap-2">
                <button className="neo-btn h-7 rounded-lg px-2 text-[11px]" onClick={() => installEntry(e, true)}>
                  Approve &amp; install
                </button>
                <button className="h-7 px-2 text-[11px] text-white/45" onClick={() => { setPendingApproval(null); setInstall(null); }}>
                  Cancel
                </button>
              </div>
            )}
          </div>
        ))}
        {results.length > limit && (
          <button className="w-full py-1 text-[11px] text-white/40 hover:text-white" onClick={() => setPage({ key: filterKey, limit: limit + 40 })}>
            Load more ({results.length - limit} remaining)
          </button>
        )}
      </div>
    </div>
  );
}
