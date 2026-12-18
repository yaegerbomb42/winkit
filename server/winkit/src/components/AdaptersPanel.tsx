"use client";

import { AlertTriangle, RefreshCw, ShieldCheck, ShieldOff } from "lucide-react";
import { useEffect, useState } from "react";
import { adapterProvenanceLabel, adapterRiskGate, resolveAdapterSurface } from "../../shared/app-adapters.mjs";
import { fetchAdapterAudit, fetchAdapters, type AdapterAuditEvent, type AdapterPolicy, type AdapterRegistryState, type AppAdapter } from "@/lib/daemon";
import { adapterApprovalReadout, adapterSandboxReadout } from "@/lib/readout";
import type { Settings } from "@/lib/settings";

const chip = "rounded-full border px-1.5 py-px font-mono text-[9.5px] leading-4";
const SOURCE_TONE: Record<string, string> = {
  company: "border-teal-300/30 bg-teal-300/[0.07] text-teal-200/90",
  workspace: "border-white/[0.14] text-white/60",
  builtin: "border-white/[0.1] text-white/40",
};
const SURFACE_SOURCE_LABEL: Record<string, string> = {
  pin: "explicit pin",
  policy: "policy",
  measured: "measured success",
  default: "default order",
};

function PolicySummary({ policy }: { policy: AdapterPolicy | null }) {
  if (!policy) {
    return (
      <p className="text-[11.5px] leading-relaxed text-white/40">
        No <span className="font-mono text-white/55">.winkit/adapter-policy.json</span> in this workspace — surfaces resolve in the
        default Plugin &gt; Code &gt; DOM &gt; Vision order.
      </p>
    );
  }
  const apps = Object.entries(policy.apps ?? {});
  return (
    <div className="space-y-1.5 text-[11.5px] leading-relaxed text-white/50">
      <div>
        Policy v{policy.policyVersion}
        {policy.defaultSurfaceOrder && (
          <>
            {" · default order "}
            <span className="font-mono text-white/70">{policy.defaultSurfaceOrder.join(" > ")}</span>
          </>
        )}
        {policy.measured && (
          <>
            {" · measured "}
            <span className="font-mono text-white/70">
              {policy.measured.enabled === false ? "off" : `on (min ${policy.measured.minOutcomes ?? "default"} outcomes)`}
            </span>
          </>
        )}
      </div>
      {apps.length === 0 ? (
        <div className="text-white/35">No per-app overrides.</div>
      ) : (
        apps.map(([id, a]) => (
          <div key={id} className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-mono text-white/70">{id}</span>
            {a.pinSurface && <span>pins <span className="font-mono text-white/70">{a.pinSurface}</span></span>}
            {a.surfaceOrder && <span>order <span className="font-mono text-white/70">{a.surfaceOrder.join(" > ")}</span></span>}
            {a.disabledSurfaces && <span>disables <span className="font-mono text-white/70">{a.disabledSurfaces.join(", ")}</span></span>}
          </div>
        ))
      )}
    </div>
  );
}

function AdapterCard({ adapter, policy }: { adapter: AppAdapter; policy: AdapterPolicy | null }) {
  // Same resolver the daemon uses (shared/app-adapters.mjs), fed the daemon's
  // own policy. No explicit pin or measured outcomes exist in this view, so
  // surfaceSource here is policy or default — never dressed up as more.
  const surfaces = Array.isArray(adapter.surfaces) && adapter.surfaces.length ? adapter.surfaces : (["plugin"] as AppAdapter["surfaces"]);
  const resolved = resolveAdapterSurface({ ...adapter, surfaces }, { policy });
  const p = adapter.provenance ?? null;
  const actions = Array.isArray(adapter.actions) ? adapter.actions : [];
  const capabilities = Array.isArray(adapter.capabilities) ? adapter.capabilities : [];
  const sandbox = adapterSandboxReadout(adapter.sandbox);
  const approval = adapterApprovalReadout(adapter.approval);
  const sourceTone = p?.source ? (SOURCE_TONE[p.source] ?? SOURCE_TONE.workspace) : "border-white/[0.1] text-white/40";
  const trustTone = p?.trust === "signed"
    ? "border-emerald-300/25 text-emerald-300/80"
    : p?.trust === "unsigned"
      ? "border-amber-300/25 text-amber-200/80"
      : "border-white/[0.12] text-white/45";
  const gate = adapterRiskGate(adapter);
  const provenance = adapterProvenanceLabel({ adapterId: adapter.id, surface: resolved.surface, surfaceSource: resolved.source, reason: resolved.reason });
  const sb = adapter.sandbox;
  return (
    <article className="rounded-2xl border border-white/[0.07] bg-white/[0.02] px-4 py-3">
      <header className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h4 className="text-[13px] font-medium text-white/85">{adapter.name}</h4>
        <span className="font-mono text-[10.5px] text-white/35">
          {adapter.id} · v{adapter.version} · {adapter.kind}
        </span>
        <span className="flex-1" />
        <span className={`${chip} ${sourceTone}`} title="Where this adapter was loaded from">
          {p?.source ?? "source unknown"}
        </span>
        <span
          className={`${chip} inline-flex items-center gap-1 ${trustTone}`}
          title={p?.trust === "signed" ? "Manifest signature verified at load" : p?.trust === "unsigned" ? "Unsigned manifest" : "Daemon did not report trust"}
        >
          {p?.trust === "signed" ? <ShieldCheck size={10} /> : p?.trust === "unsigned" ? <ShieldOff size={10} /> : <AlertTriangle size={10} />}
          {p?.trust ?? "trust unknown"}
        </span>
      </header>
      {adapter.description && <p className="mt-1 text-[11.5px] leading-relaxed text-white/45">{adapter.description}</p>}
      <dl className="mt-2 space-y-1 text-[11.5px] text-white/50">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <dt className="w-20 shrink-0 text-[10px] uppercase tracking-[0.12em] text-white/30">Surface</dt>
          <dd>
            <span className="font-mono text-white/80">{resolved.surface}</span>
            <span className="text-white/40"> via {SURFACE_SOURCE_LABEL[resolved.source] ?? resolved.source} ({resolved.reason})</span>
            <span className="text-white/30"> · declared {surfaces.join(", ")}</span>
          </dd>
        </div>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <dt className="w-20 shrink-0 text-[10px] uppercase tracking-[0.12em] text-white/30">Origin</dt>
          <dd className="min-w-0 font-mono text-[10.5px] text-white/45">
            {p ? (
              <>
                {p.file || "—"}
                {p.installedBy && <span> · by {p.installedBy}</span>}
                {p.hash ? <span title={p.hash}> · sha256:{p.hash.slice(0, 12)}…</span> : <span className="text-white/25"> · hash not reported</span>}
              </>
            ) : (
              "provenance not reported by daemon"
            )}
          </dd>
        </div>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <dt className="w-20 shrink-0 text-[10px] uppercase tracking-[0.12em] text-white/30">Access</dt>
          <dd>
            risk <span className="font-mono text-white/70">{adapter.riskTier ?? "unknown"}</span> · auth{" "}
            <span className="font-mono text-white/70">{adapter.authScope ?? "unknown"}</span>
            {actions.length > 0 && <span className="text-white/35"> · {actions.length} action(s): {actions.join(", ")}</span>}
            {capabilities.length > 0 && <span className="text-white/35"> · {capabilities.join(", ")}</span>}
          </dd>
        </div>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <dt className="w-20 shrink-0 text-[10px] uppercase tracking-[0.12em] text-white/30">Sandbox</dt>
          <dd>
            <span className="font-mono text-white/70">{sandbox.value}</span>
            <span className="text-white/40"> · {sandbox.detail}</span>
          </dd>
        </div>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <dt className="w-20 shrink-0 text-[10px] uppercase tracking-[0.12em] text-white/30">Approval</dt>
          <dd>
            <span className={`font-mono ${approval.value.startsWith("Required") ? "text-amber-200/85" : "text-white/70"}`}>{approval.value}</span>
            <span className="text-white/40"> · {approval.detail}</span>
          </dd>
        </div>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <dt className="w-20 shrink-0 text-[10px] uppercase tracking-[0.12em] text-white/30">Sandbox</dt>
          <dd>
            {sb.declared ? (
              <span>
                egress <span className="font-mono text-white/70">{sb.network.egress}</span>
                {sb.network.hosts.length > 0 && <span className="font-mono text-white/45"> [{sb.network.hosts.join(", ")}]</span>}
                <span className="text-white/40"> · fs read {sb.fs.read.length} · write {sb.fs.write.length} (deny by default)</span>
              </span>
            ) : (
              <span className="text-amber-200/70">undeclared — concrete network/fs targets need explicit approval</span>
            )}
          </dd>
        </div>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <dt className="w-20 shrink-0 text-[10px] uppercase tracking-[0.12em] text-white/30">Gate</dt>
          <dd>
            <span className="font-mono text-white/80">{gate.tier}</span>
            <span className="text-white/40"> · {gate.action === "auto" ? "runs automatically" : gate.action === "notify" ? "notifies, then runs" : gate.action === "approve" ? "explicit approval before execution" : "denied"}</span>
            {gate.reasons.length > 0 && <span className="text-white/35"> ({gate.reasons.join("; ")})</span>}
            <span className="text-white/30"> · provenance {provenance.label} — {provenance.why}</span>
          </dd>
        </div>
      </dl>
    </article>
  );
}

/**
 * App adapters installed in the workspace, with the provenance the daemon
 * recorded at load (source/trust/file/hash), the surface each resolves to
 * under the workspace policy, and the policy itself. Read-only: adapters are
 * installed as manifest files (.winkit/plugins, .winkit/adapters/company)
 * and policy as .winkit/adapter-policy.json; this panel only reports what
 * GET /plugins returns.
 */
function AdapterAuditLog({ s }: { s: Settings }) {
  const [events, setEvents] = useState<AdapterAuditEvent[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => fetchAdapterAudit(s, 50).then((e) => { if (alive) setEvents(e); });
    load();
    const id = setInterval(load, 5000);
    return () => { alive = false; clearInterval(id); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.daemonUrl, s.daemonToken, s.workspaceId]);
  return (
    <section className="rounded-2xl border border-white/[0.07] bg-white/[0.02] px-4 py-3">
      <h4 className="pb-1 text-[12px] font-medium text-white/75">Adapter action log</h4>
      {events.length === 0 ? (
        <p className="text-[11.5px] text-white/40">No adapter invocations recorded yet (.winkit/adapter-audit.jsonl).</p>
      ) : (
        <ul className="max-h-64 space-y-1.5 overflow-y-auto">
          {events.map((e, i) => (
            <li key={i} className="text-[11px] leading-relaxed text-white/50">
              <span className="font-mono text-white/35">{e.t ? new Date(e.t).toLocaleTimeString() : ""}</span>{" "}
              <span className="font-mono text-white/70">{e.adapterId ?? "adapter"}</span>
              {e.action ? <span className="font-mono">:{e.action}</span> : null}{" "}
              <span className={chip + (e.scope?.decision === "deny" ? " border-red-300/30 text-red-200/85" : " border-emerald-300/25 text-emerald-300/80")}>
                {e.scope?.decision ?? e.event ?? "event"}
              </span>{" "}
              {e.surface ? <span>{e.surface}{e.surfaceSource ? ` (${e.surfaceSource})` : ""}</span> : null}
              {e.approval?.tier ? <span> · {e.approval.tier}/{e.approval.action}</span> : null}
              {e.outcome ? <span> · {e.outcome}</span> : null}
              {e.scope?.reasons?.length ? <span className="text-white/35"> — {e.scope.reasons.join("; ")}</span> : e.reason ? <span className="text-white/35"> — {e.reason}</span> : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function AdaptersPanel({ s }: { s: Settings }) {
  const [state, setState] = useState<AdapterRegistryState | null>(null);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    fetchAdapters(s)
      .then((next) => {
        if (!alive) return;
        setState(next);
        setError("");
      })
      .catch((e: Error) => {
        if (alive) setError(e.message || "daemon unreachable");
      });
    return () => {
      alive = false;
    };
    // Refetch when the daemon target changes, not on every settings edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.daemonUrl, s.daemonToken, s.workspaceId, reloadKey]);

  return (
    <div className="space-y-3">
      <header className="flex items-baseline gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-[13px] font-medium text-white/85">App adapters</h3>
          <p className="text-[11.5px] leading-relaxed text-white/40">
            Provenance recorded by the daemon at load; precedence pin &gt; company &gt; workspace &gt; builtin.
          </p>
        </div>
        <button
          onClick={() => setReloadKey((n) => n + 1)}
          className="neo-btn h-8 flex-none gap-1.5 rounded-lg px-2.5 text-[11.5px]"
          title="Reload from daemon"
        >
          <RefreshCw size={12} /> Reload
        </button>
      </header>

      {error && !state && (
        <p className="flex items-start gap-2 rounded-xl border border-red-300/20 bg-red-300/[0.04] px-3 py-2.5 text-[11.5px] leading-relaxed text-red-200/80">
          <AlertTriangle size={13} className="mt-0.5 flex-none" />
          Couldn’t load adapters from the daemon ({error}). Connect the daemon, then reload.
        </p>
      )}
      {!state && !error && <p className="text-[11.5px] text-white/35">Loading adapters from the daemon…</p>}

      {state && (
        <>
          <section className="rounded-2xl border border-white/[0.07] bg-white/[0.02] px-4 py-3">
            <h4 className="pb-1 text-[12px] font-medium text-white/75">Surface policy</h4>
            <PolicySummary policy={state.policy} />
          </section>

          {state.plugins.length === 0 ? (
            <p className="rounded-2xl border border-white/[0.07] bg-white/[0.02] px-4 py-3 text-[11.5px] leading-relaxed text-white/40">
              No adapters installed in this workspace. Drop a manifest in{" "}
              <span className="font-mono text-white/55">.winkit/plugins/</span> (workspace) or a signed one in{" "}
              <span className="font-mono text-white/55">.winkit/adapters/company/</span>, then reload.
            </p>
          ) : (
            state.plugins.map((a) => <AdapterCard key={a.id} adapter={a} policy={state.policy} />)
          )}

          {state.shadowed.length > 0 && (
            <section className="rounded-2xl border border-white/[0.07] bg-white/[0.02] px-4 py-3">
              <h4 className="pb-1 text-[12px] font-medium text-white/75">Shadowed duplicates</h4>
              {state.shadowed.map((sh, i) => (
                <p key={`${sh.id}-${i}`} className="text-[11.5px] text-white/45">
                  <span className="font-mono text-white/65">{sh.id}</span> from {sh.source} is shadowed by the {sh.shadowedBy} copy.
                </p>
              ))}
            </section>
          )}

          <AdapterAuditLog s={s} />

          {state.errors.length > 0 && (
            <section className="rounded-xl border border-amber-300/20 bg-amber-300/[0.04] px-3 py-2.5">
              <h4 className="flex items-center gap-1.5 pb-1 text-[12px] font-medium text-amber-200/85">
                <AlertTriangle size={12} /> Rejected at load (fail-closed)
              </h4>
              {state.errors.map((e, i) => (
                <p key={i} className="font-mono text-[10.5px] leading-relaxed text-amber-100/60">
                  {e}
                </p>
              ))}
            </section>
          )}
        </>
      )}
    </div>
  );
}
