"use client";

import { Check, ChevronLeft, Plus, Search, Settings2, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  BUILTIN_CONNECTORS,
  CONNECTOR_CATEGORIES,
  CUSTOM_STDIO_COMMANDS,
  EMPTY_CUSTOM_DRAFT,
  STATUS_LABEL,
  VERIFICATION_LABEL,
  connectorAdded,
  connectorStatus,
  matchesConnectorQuery,
  monogramOf,
  serviceOfConnector,
  parseKeyValueLines,
  validateCustomDraft,
  type ConnectorDefinition,
  type ConnectorStatus,
  type CustomMcpDraft,
  type CustomMcpRecord,
} from "@/lib/connectors";
import {
  migrateLegacyConnectorSecrets,
  refreshConnectors,
  removeConnector,
  removeCustomConnector,
  saveConnector,
  saveCustomConnector,
  testConnector,
  useConnectorHost,
  useVerification,
} from "@/lib/connectorsClient";
import { updateSettings, type Settings } from "@/lib/settings";
import { CatalogBrowser } from "./CatalogBrowser";

type Filter = "All" | (typeof CONNECTOR_CATEGORIES)[number];
const FILTERS: Filter[] = ["All", ...CONNECTOR_CATEGORIES];

const STATUS_STYLE: Record<ConnectorStatus, string> = {
  connected: "border-emerald-300/30 bg-emerald-400/10 text-emerald-200",
  "needs-auth": "border-amber-300/30 bg-amber-400/10 text-amber-200",
  disabled: "border-white/10 bg-white/[0.04] text-white/45",
};

function StatusBadge({ status }: { status: ConnectorStatus }) {
  return <span className={"shrink-0 rounded-full border px-1.5 py-px text-[10px] font-medium " + STATUS_STYLE[status]}>{STATUS_LABEL[status]}</span>;
}

const VERIFICATION_STYLE: Record<string, string> = {
  verified: "border-emerald-300/30 bg-emerald-400/10 text-emerald-200",
  invalid: "border-red-300/30 bg-red-400/10 text-red-200",
  unchecked: "border-white/10 bg-white/[0.04] text-white/50",
};

/** Service connectors show live verification state instead of assuming saved = connected. */
function ConnectorBadge({ def, status }: { def: ConnectorDefinition; status: ConnectorStatus }) {
  const verification = useVerification(def.id);
  if (!serviceOfConnector(def.id) || status !== "connected") return <StatusBadge status={status} />;
  const v = verification ?? { status: "unchecked" as const, detail: "Not tested yet" };
  return (
    <span className={"shrink-0 rounded-full border px-1.5 py-px text-[10px] font-medium " + VERIFICATION_STYLE[v.status]} title={v.detail}>
      {VERIFICATION_LABEL[v.status]}
    </span>
  );
}

function TestConnectionButton({ s, def }: { s: Settings; def: ConnectorDefinition }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!serviceOfConnector(def.id)) return null;
  return (
    <span className="flex items-center gap-1.5">
      <button
        onClick={() => {
          setBusy(true);
          setError("");
          void testConnector(s, def.id)
            .catch((e) => setError((e as Error).message || "test failed"))
            .finally(() => setBusy(false));
        }}
        disabled={busy}
        className="neo-btn h-7 rounded-lg px-2.5 text-[11px] disabled:opacity-40"
        title="Verify the saved credential against the live API (host-side, read-only)"
      >
        {busy ? "Testing…" : "Test connection"}
      </button>
      {error && <span className="text-[10.5px] text-red-300/90">{error}</span>}
    </span>
  );
}

function Monogram({ text, color, size = 34 }: { text: string; color: string; size?: number }) {
  return (
    <span
      aria-hidden
      className="flex shrink-0 items-center justify-center rounded-[10px] border border-white/10 bg-white/[0.04] font-semibold tracking-tight"
      style={{ width: size, height: size, color, fontSize: size * 0.36 }}
    >
      {text}
    </span>
  );
}

function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={`relative h-5 w-9 shrink-0 rounded-full transition ${on ? "bg-teal-300/70" : "bg-white/10"}`}
    >
      <i className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
    </button>
  );
}

function Sheet({ title, subtitle, icon, onBack, children }: { title: string; subtitle?: string; icon?: ReactNode; onBack: () => void; children: ReactNode }) {
  return (
    <div className="space-y-4">
      <button onClick={onBack} className="flex items-center gap-1 text-[12px] text-white/50 hover:text-white">
        <ChevronLeft size={14} /> Connectors
      </button>
      <div className="flex items-center gap-3">
        {icon}
        <div className="min-w-0">
          <div className="text-[15px] font-medium text-white/90">{title}</div>
          {subtitle && <div className="text-[12px] text-white/45">{subtitle}</div>}
        </div>
      </div>
      {children}
    </div>
  );
}

function VerificationDetail({ def }: { def: ConnectorDefinition }) {
  const verification = useVerification(def.id);
  if (!verification) return <span className="text-[11px] text-white/40">Saved credentials are not verified until tested.</span>;
  return <span className="text-[11px] text-white/45">{verification.detail}</span>;
}

type View = { kind: "grid" } | { kind: "setup"; def: ConnectorDefinition } | { kind: "custom"; edit?: CustomMcpRecord };

export function ConnectorsManager({ s }: { s: Settings }) {
  const host = useConnectorHost();
  const [view, setView] = useState<View>({ kind: "grid" });
  const [filter, setFilter] = useState<Filter>("All");
  const [query, setQuery] = useState("");
  const [offline, setOffline] = useState(false);
  const [showCatalog, setShowCatalog] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      const state = await refreshConnectors(s);
      if (!alive) return;
      setOffline(!state);
      if (state) await migrateLegacyConnectorSecrets(s);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.workspaceId, s.daemonToken]);

  const setMcpEnabled = (mcpId: string | undefined, on: boolean) => {
    if (!mcpId) return;
    const cur = s.mcpEnabled;
    updateSettings({ mcpEnabled: on ? [...new Set([...cur, mcpId])] : cur.filter((x) => x !== mcpId) });
  };

  const cards = useMemo(() => {
    const list = BUILTIN_CONNECTORS.filter((d) => (filter === "All" || d.category === filter) && matchesConnectorQuery(d, query)).map((def) => ({
      def,
      status: connectorStatus(def, host, s),
      added: connectorAdded(def, host, s),
    }));
    const custom = (host?.custom ?? []).filter((c) => (filter === "All" || filter === "Custom" || c.category === filter) && matchesConnectorQuery(c, query));
    return { list, custom };
  }, [filter, query, host, s]);

  if (view.kind === "setup") {
    return <SetupSheet s={s} def={view.def} hostOffline={offline} onDone={() => setView({ kind: "grid" })} setMcpEnabled={setMcpEnabled} />;
  }
  if (view.kind === "custom") {
    return <CustomMcpSheet s={s} edit={view.edit} onDone={() => setView({ kind: "grid" })} />;
  }

  const toggle = async (def: ConnectorDefinition, on: boolean) => {
    setMcpEnabled(def.mcpId, on);
    try {
      await saveConnector(s, { id: def.id, enabled: on });
    } catch {
      setOffline(true);
    }
  };

  const remove = async (def: ConnectorDefinition) => {
    setMcpEnabled(def.mcpId, false);
    if (def.legacy && def.legacy !== "browserUseKey" && s.connectors[def.legacy]) {
      const next = { ...s.connectors };
      delete next[def.legacy];
      updateSettings({ connectors: next });
    }
    if (def.legacy === "browserUseKey" && s.browserUseKey) updateSettings({ browserUseKey: "" });
    try {
      await removeConnector(s, def.id);
    } catch {
      setOffline(true);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <label className="relative min-w-0 flex-1">
          <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-white/35" />
          <input className="field !h-9 !pl-8 text-[12.5px]" placeholder="Search connectors…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search connectors" />
        </label>
        <button onClick={() => setView({ kind: "custom" })} className="neo-btn h-9 shrink-0 gap-1.5 rounded-xl px-3 text-[12px]">
          <Plus size={13} /> Custom MCP
        </button>
      </div>
      <div className="flex flex-wrap gap-1" role="tablist" aria-label="Connector categories">
        {FILTERS.map((f) => (
          <button key={f} role="tab" aria-selected={filter === f} className="seg !h-7 !px-2.5 text-[11px]" data-on={filter === f} onClick={() => setFilter(f)}>
            {f}
          </button>
        ))}
      </div>
      {offline && (
        <div className="rounded-lg border border-amber-300/20 bg-amber-400/[0.06] px-2.5 py-1.5 text-[11px] text-amber-100/80">
          The Winkit daemon is offline, so connector credentials can&apos;t be saved to the secure vault yet. Start the daemon and reopen this panel.
        </div>
      )}

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {cards.list.map(({ def, status, added }) => (
          <div key={def.id} className="group flex flex-col gap-2 rounded-2xl border border-white/[0.07] bg-white/[0.025] p-3 transition hover:border-white/[0.14] hover:bg-white/[0.04]">
            <div className="flex items-start gap-2.5">
              <Monogram text={def.monogram} color={def.color} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-[13px] font-medium text-white/85">{def.name}</span>
                </div>
                <div className="text-[10.5px] text-white/35">{def.category}</div>
              </div>
              {added || def.builtin ? <ConnectorBadge def={def} status={status} /> : null}
            </div>
            <p className="line-clamp-2 min-h-[30px] text-[11.5px] leading-snug text-white/45">{def.description}</p>
            <div className="flex items-center gap-1.5">
              {def.builtin ? (
                <span className="text-[11px] text-white/35">Always available</span>
              ) : !added || status === "needs-auth" ? (
                <button onClick={() => setView({ kind: "setup", def })} className="go-btn h-7 rounded-lg px-3 text-[11.5px]">
                  {def.keyless ? "Add" : "Connect"}
                </button>
              ) : (
                <>
                  <Switch on={status !== "disabled"} onChange={(on) => void toggle(def, on)} label={`${status !== "disabled" ? "Disable" : "Enable"} ${def.name}`} />
                  <span className="text-[11px] text-white/40">{status === "disabled" ? "Off for this workspace" : "Active for this workspace"}</span>
                  {status === "connected" && <TestConnectionButton s={s} def={def} />}
                  <span className="flex-1" />
                  {!def.keyless && (
                    <button onClick={() => setView({ kind: "setup", def })} className="neo-btn h-7 w-7 rounded-lg" title="Configure" aria-label={`Configure ${def.name}`}>
                      <Settings2 size={12} />
                    </button>
                  )}
                  <button onClick={() => void remove(def)} className="neo-btn h-7 w-7 rounded-lg hover:!text-red-200" title="Remove" aria-label={`Remove ${def.name}`}>
                    <Trash2 size={12} />
                  </button>
                </>
              )}
            </div>
          </div>
        ))}
        {cards.custom.map((c) => {
          const status: ConnectorStatus = c.enabled ? "connected" : "disabled";
          return (
            <div key={c.id} className="flex flex-col gap-2 rounded-2xl border border-white/[0.07] bg-white/[0.025] p-3 transition hover:border-white/[0.14]">
              <div className="flex items-start gap-2.5">
                <Monogram text={monogramOf(c.name)} color="#a5b4fc" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium text-white/85">{c.name}</div>
                  <div className="text-[10.5px] text-white/35">Custom · {c.transport === "stdio" ? "stdio" : c.transport.toUpperCase()}</div>
                </div>
                <StatusBadge status={status} />
              </div>
              <p className="line-clamp-2 min-h-[30px] truncate font-mono text-[11px] leading-snug text-white/45" title={c.transport === "stdio" ? [c.command, ...(c.args ?? [])].join(" ") : c.url}>
                {c.description || (c.transport === "stdio" ? [c.command, ...(c.args ?? [])].join(" ") : c.url)}
              </p>
              <div className="flex items-center gap-1.5">
                <Switch
                  on={c.enabled}
                  label={`${c.enabled ? "Disable" : "Enable"} ${c.name}`}
                  onChange={(on) => void saveCustomConnector(s, { name: c.name, transport: c.transport, command: c.command, args: c.args, url: c.url, description: c.description, category: c.category, enabled: on }).catch(() => setOffline(true))}
                />
                <span className="text-[11px] text-white/40">{c.enabled ? "Active for this workspace" : "Off for this workspace"}</span>
                <span className="flex-1" />
                <button onClick={() => setView({ kind: "custom", edit: c })} className="neo-btn h-7 w-7 rounded-lg" title="Edit" aria-label={`Edit ${c.name}`}>
                  <Settings2 size={12} />
                </button>
                <button onClick={() => void removeCustomConnector(s, c.name).catch(() => setOffline(true))} className="neo-btn h-7 w-7 rounded-lg hover:!text-red-200" title="Remove" aria-label={`Remove ${c.name}`}>
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          );
        })}
      </div>
      {!cards.list.length && !cards.custom.length && <div className="py-6 text-center text-[12px] text-white/40">No connectors match.</div>}

      <div className="pt-2">
        <button onClick={() => setShowCatalog((v) => !v)} className="text-[11.5px] text-white/45 hover:text-white">
          {showCatalog ? "Hide" : "Browse"} the live MCP catalog
        </button>
        {showCatalog && (
          <div className="mt-2">
            <CatalogBrowser s={s} />
          </div>
        )}
      </div>
    </div>
  );
}

function SetupSheet({ s, def, hostOffline, onDone, setMcpEnabled }: { s: Settings; def: ConnectorDefinition; hostOffline: boolean; onDone: () => void; setMcpEnabled: (id: string | undefined, on: boolean) => void }) {
  const host = useConnectorHost();
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const stored = def.fields.some((f) => host?.items[def.id]?.secrets[f.name]?.hasSecret);

  const connect = async () => {
    setBusy(true);
    setError("");
    try {
      const secrets: Record<string, string> = {};
      for (const f of def.fields) if (values[f.name]?.trim()) secrets[f.name] = values[f.name].trim();
      if (!def.keyless && !stored && !Object.keys(secrets).length) throw new Error("Enter the " + (def.fields[0]?.label.toLowerCase() ?? "credential") + " to connect.");
      await saveConnector(s, { id: def.id, enabled: true, ...(Object.keys(secrets).length ? { secrets } : {}) });
      // Shared GitHub credential: keep the GitHub connector in sync.
      if (def.id === "mcp:github" && secrets.GH_TOKEN) await saveConnector(s, { id: "conn:github", secrets: { GH_TOKEN: secrets.GH_TOKEN } });
      setMcpEnabled(def.mcpId, true);
      onDone();
    } catch (e) {
      setError((e as Error).message || "could not connect");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet title={def.name} subtitle={def.description} icon={<Monogram text={def.monogram} color={def.color} size={40} />} onBack={onDone}>
      {def.keyless ? (
        <p className="text-[12.5px] text-white/55">No credentials needed. Adding it registers the server with Claude Code, which loads its tools on demand.</p>
      ) : (
        def.fields.map((f) => (
          <label key={f.name} className="block">
            <div className="label mb-1.5">{f.label}</div>
            <input
              type={f.secret ? "password" : "text"}
              autoComplete="off"
              spellCheck={false}
              className="field font-mono"
              placeholder={stored ? "•••••••• (saved — leave blank to keep)" : f.placeholder}
              value={values[f.name] ?? ""}
              onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}
            />
            {f.help && <div className="mt-1 text-[11px] text-white/40">{f.help}</div>}
          </label>
        ))
      )}
      <div className="flex items-start gap-1.5 text-[11px] text-white/35">
        <Check size={12} className="mt-0.5 shrink-0 text-teal-200/70" />
        Secrets are encrypted in the host vault and injected by the secret bridge at run time. They are never stored in this browser.
      </div>
      {hostOffline && <div className="text-[11.5px] text-amber-100/80">Daemon offline: start it before connecting.</div>}
      {error && <div className="text-[11.5px] text-red-300/90">{error}</div>}
      {stored && serviceOfConnector(def.id) && (
        <div className="flex items-center gap-2">
          <ConnectorBadge def={def} status="connected" />
          <TestConnectionButton s={s} def={def} />
          <VerificationDetail def={def} />
        </div>
      )}
      <div className="flex gap-2">
        <button onClick={() => void connect()} disabled={busy || hostOffline} className="go-btn h-9 rounded-xl px-4 text-[12.5px] disabled:opacity-40">
          {def.keyless ? "Add connector" : stored ? "Save" : "Connect"}
        </button>
        <button onClick={onDone} className="h-9 px-3 text-[12px] text-white/45 hover:text-white">
          Cancel
        </button>
      </div>
    </Sheet>
  );
}

function CustomMcpSheet({ s, edit, onDone }: { s: Settings; edit?: CustomMcpRecord; onDone: () => void }) {
  const [d, setD] = useState<CustomMcpDraft>(() =>
    edit
      ? { ...EMPTY_CUSTOM_DRAFT, name: edit.name, description: edit.description, transport: edit.transport, command: edit.command ?? "npx", args: (edit.args ?? []).map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" "), url: edit.url ?? "" }
      : EMPTY_CUSTOM_DRAFT,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (patch: Partial<CustomMcpDraft>) => setD((x) => ({ ...x, ...patch }));
  const stdio = d.transport === "stdio";

  const submit = async () => {
    const problem = validateCustomDraft(d);
    if (problem) return setError(problem);
    setBusy(true);
    setError("");
    try {
      const body: Record<string, unknown> = { name: d.name.trim(), description: d.description.trim(), transport: d.transport };
      if (stdio) {
        body.command = d.command.trim();
        body.args = d.args;
        if (d.env.trim() || edit?.secretEnv.length) body.env = parseKeyValueLines(d.env, "=");
      } else {
        body.url = d.url.trim();
        if (d.headers.trim() || edit?.secretHeaders.length) body.headers = parseKeyValueLines(d.headers, ":");
      }
      await saveCustomConnector(s, body);
      onDone();
    } catch (e) {
      setError((e as Error).message || "could not save");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet title={edit ? "Edit " + edit.name : "Add Custom MCP"} subtitle="Register a stdio command or a remote HTTP/SSE server." icon={<Monogram text={monogramOf(d.name || "MCP")} color="#a5b4fc" size={40} />} onBack={onDone}>
      <div className="grid grid-cols-2 gap-3">
        <label className="block">
          <div className="label mb-1.5">Name</div>
          <input className="field font-mono" value={d.name} disabled={!!edit} spellCheck={false} placeholder="my-server" onChange={(e) => set({ name: e.target.value })} />
        </label>
        <div>
          <div className="label mb-1.5">Transport</div>
          <div className="flex gap-1">
            {(["stdio", "http", "sse"] as const).map((t) => (
              <button key={t} className="seg flex-1" data-on={d.transport === t} onClick={() => set({ transport: t })}>
                {t === "stdio" ? "Stdio" : t.toUpperCase()}
              </button>
            ))}
          </div>
        </div>
      </div>
      <label className="block">
        <div className="label mb-1.5">Description</div>
        <input className="field" value={d.description} maxLength={200} placeholder="Short purpose shown to Claude Code" onChange={(e) => set({ description: e.target.value })} />
      </label>
      {stdio ? (
        <>
          <div className="grid grid-cols-[120px_1fr] gap-3">
            <label className="block">
              <div className="label mb-1.5">Command</div>
              <select className="field font-mono" value={d.command} onChange={(e) => set({ command: e.target.value })}>
                {CUSTOM_STDIO_COMMANDS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <div className="label mb-1.5">Arguments</div>
              <input className="field font-mono" value={d.args} spellCheck={false} placeholder="-y @scope/server --flag" onChange={(e) => set({ args: e.target.value })} />
            </label>
          </div>
          <label className="block">
            <div className="label mb-1.5">Environment (optional)</div>
            <textarea
              className="field scroll !h-auto resize-none py-2 font-mono text-[12px]"
              rows={3}
              spellCheck={false}
              value={d.env}
              placeholder={edit?.secretEnv.length ? `Saved: ${edit.secretEnv.join(", ")} — enter NAME=value to replace` : "API_KEY=…"}
              onChange={(e) => set({ env: e.target.value })}
            />
            <div className="mt-1 text-[11px] text-white/40">One NAME=value per line. Values are stored in the host vault and passed by reference.</div>
          </label>
        </>
      ) : (
        <>
          <label className="block">
            <div className="label mb-1.5">Server URL</div>
            <input className="field font-mono" value={d.url} spellCheck={false} placeholder="https://mcp.example.com/mcp" onChange={(e) => set({ url: e.target.value })} />
          </label>
          <label className="block">
            <div className="label mb-1.5">Headers (optional)</div>
            <textarea
              className="field scroll !h-auto resize-none py-2 font-mono text-[12px]"
              rows={3}
              spellCheck={false}
              value={d.headers}
              placeholder={edit?.secretHeaders.length ? `Saved: ${edit.secretHeaders.join(", ")} — enter Header: value to replace` : "Authorization: Bearer …"}
              onChange={(e) => set({ headers: e.target.value })}
            />
            <div className="mt-1 text-[11px] text-white/40">One Header: value per line. Values are stored in the host vault.</div>
          </label>
        </>
      )}
      {error && (
        <div className="flex items-center gap-1.5 text-[11.5px] text-red-300/90">
          <X size={12} /> {error}
        </div>
      )}
      <div className="flex gap-2">
        <button onClick={() => void submit()} disabled={busy} className="go-btn h-9 rounded-xl px-4 text-[12.5px] disabled:opacity-40">
          {edit ? "Save changes" : "Add server"}
        </button>
        <button onClick={onDone} className="h-9 px-3 text-[12px] text-white/45 hover:text-white">
          Cancel
        </button>
      </div>
    </Sheet>
  );
}
