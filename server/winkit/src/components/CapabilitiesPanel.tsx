"use client";

import { AlertTriangle, RefreshCw, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import type { Settings } from "@/lib/settings";

type Installed = {
  id: string; kind: string; name: string; version: string; publisher: string;
  hash: string; signed: boolean; riskTier: string; authScope: string;
  sandbox: { declared: boolean; network: { egress: string; hosts: string[] }; fs: { read: string[]; write: string[] } };
  credentials: string[]; installedBy: string; installedAt: string; reason: string;
};
type JournalEntry = { t: string; event: string; capabilityId: string; version?: string; reason?: string };
type State = { installed: Installed[]; journal: JournalEntry[] };

const chip = "rounded-full border px-1.5 py-px font-mono text-[9.5px] leading-4";

/**
 * Read-only installed-capabilities provenance. Capabilities are agent-managed:
 * the agent auto-installs what a task needs and journals why; this panel only
 * reports what is installed, its signed version/hash, sandbox scope, and the
 * recorded reason. There is deliberately no browse/install shopping UX here.
 */
export function CapabilitiesPanel({ s }: { s: Settings }) {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    fetch(`/api/capabilities?workspaceId=${encodeURIComponent(s.workspaceId || "default")}`, {
      credentials: "same-origin", cache: "no-store",
    })
      .then(async (r) => {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return (await r.json()) as State;
      })
      .then((next) => { if (alive) { setState(next); setError(""); } })
      .catch((e: Error) => { if (alive) setError(e.message || "unreachable"); });
    return () => { alive = false; };
  }, [s.workspaceId, reloadKey]);

  return (
    <div className="space-y-3">
      <header className="flex items-baseline gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-[13px] font-medium text-white/85">Installed capabilities</h3>
          <p className="text-[11.5px] leading-relaxed text-white/40">
            Agent-managed: Winkit installs what a task needs (signed, sandbox-scoped) and journals why.
            You are only asked when a credential is missing from the vault.
          </p>
        </div>
        <button onClick={() => setReloadKey((n) => n + 1)} className="neo-btn h-8 flex-none gap-1.5 rounded-lg px-2.5 text-[11.5px]" title="Reload">
          <RefreshCw size={12} /> Reload
        </button>
      </header>

      {error && !state && (
        <p className="flex items-start gap-2 rounded-xl border border-red-300/20 bg-red-300/[0.04] px-3 py-2.5 text-[11.5px] leading-relaxed text-red-200/80">
          <AlertTriangle size={13} className="mt-0.5 flex-none" /> Couldn’t load capabilities ({error}).
        </p>
      )}
      {!state && !error && <p className="text-[11.5px] text-white/35">Loading…</p>}

      {state && state.installed.length === 0 && (
        <p className="rounded-2xl border border-white/[0.07] bg-white/[0.02] px-4 py-3 text-[11.5px] leading-relaxed text-white/40">
          Nothing installed yet. When a task needs a skill, workflow or MCP server, the agent installs it and it appears here with its reason.
        </p>
      )}

      {state?.installed.map((c) => (
        <article key={c.id} className="rounded-2xl border border-white/[0.07] bg-white/[0.02] px-4 py-3">
          <header className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <h4 className="text-[13px] font-medium text-white/85">{c.name}</h4>
            <span className="font-mono text-[10.5px] text-white/35">{c.id} · {c.kind} · v{c.version} · {c.publisher}</span>
            <span className="flex-1" />
            <span className={`${chip} inline-flex items-center gap-1 border-emerald-300/25 text-emerald-300/80`} title={c.hash}>
              <ShieldCheck size={10} /> {c.signed ? "signed" : "unsigned"} sha256:{c.hash.slice(0, 12)}…
            </span>
          </header>
          <dl className="mt-2 space-y-1 text-[11.5px] text-white/50">
            <div className="flex flex-wrap gap-x-2">
              <dt className="w-20 shrink-0 text-[10px] uppercase tracking-[0.12em] text-white/30">Scope</dt>
              <dd>risk <span className="font-mono text-white/70">{c.riskTier}</span> · auth <span className="font-mono text-white/70">{c.authScope}</span>
                {" "}· egress <span className="font-mono text-white/70">{c.sandbox.network.egress}</span>
                {c.sandbox.network.hosts.length > 0 && <span className="text-white/35"> ({c.sandbox.network.hosts.join(", ")})</span>}
                {c.credentials.length > 0 && <span className="text-white/35"> · vault: {c.credentials.join(", ")}</span>}
              </dd>
            </div>
            <div className="flex flex-wrap gap-x-2">
              <dt className="w-20 shrink-0 text-[10px] uppercase tracking-[0.12em] text-white/30">Why</dt>
              <dd>{c.reason || "—"} <span className="text-white/30">· by {c.installedBy} · {c.installedAt.slice(0, 10)}</span></dd>
            </div>
          </dl>
        </article>
      ))}

      {state && state.journal.length > 0 && (
        <section className="rounded-2xl border border-white/[0.07] bg-white/[0.02] px-4 py-3">
          <h4 className="pb-1 text-[12px] font-medium text-white/75">Journal</h4>
          {[...state.journal].reverse().slice(0, 12).map((j, i) => (
            <p key={i} className="font-mono text-[10.5px] leading-relaxed text-white/45">
              {j.t.slice(0, 19).replace("T", " ")} · {j.event} {j.capabilityId}{j.version ? " v" + j.version : ""}{j.reason ? " — " + j.reason : ""}
            </p>
          ))}
        </section>
      )}
    </div>
  );
}
