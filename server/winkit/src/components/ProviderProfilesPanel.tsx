"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { Check, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import {
  EMPTY_DECISIONS,
  EMPTY_OUTCOMES,
  subscribeRouteOutcomes,
  getRouteOutcomes,
  rateCompletedAttempt,
  EMPTY_USAGE,
  SAVINGS_METHODOLOGY,
  TIER_ROLES,
  budgetFromRouting,
  getRoutingDecisions,
  subscribeRoutingDecisions,
  averageTurnTokens,
  clearUsageTurns,
  cooldownRemainingMs,
  formatUsd,
  getUsageTurns,
  subscribeUsage,
  summarizeSavings,
  tierRoute,
  withTierAssignment,
} from "@/lib/modelRouter";
import {
  catalogSavePayload,
  preParseProviderInput,
  providerDefaults,
  rehydrateSecrets,
  searchProviders,
  validateKeyEntry,
  type BuiltInProviderId,
} from "@/lib/providers/detect";
import { ROUTING_STRATEGIES, activeModelRefs, routeKey, sameModelRef } from "@/lib/providers/router";
import { emptyStateFor, explainProviderError, isFreePath } from "@/lib/ignition";
import { savingsProvenance } from "@/lib/readout";
import {
  activateProfile,
  connectByoKey,
  extractProviderWithLlm,
  migrateLegacySecrets,
  movePriority,
  probeProviderInput,
  probeSavedProfiles,
  recordHealth,
  refreshProfiles,
  removeProfile,
  saveProfile,
  setModelActive,
  setPresetRoute,
  setProfileEnabled,
  setRoutingStrategy,
  toggleFallback,
  togglePriority,
  updateRouting,
  useSettingsV2,
  type ProbeResponse,
  type SavedProbeResult,
} from "@/lib/settingsV2";

const PRESET_IDS = ["balanced", "architect", "spark", "agentic", "precision", "flash", "stream", "lean"];

type Draft = { providerId: string; protocol: string; authScheme: string; baseUrl: string; model: string; label: string; secretRef?: string };

function HealthDot({ status }: { status?: { status: string; latencyMs?: number } }) {
  const color = status?.status === "ok" ? "rgb(52 211 153)" : status?.status === "error" ? "rgb(248 113 113)" : "rgb(255 255 255 / 0.25)";
  return <i className="dot inline-block h-1.5 w-1.5 flex-none rounded-full" style={{ background: color, color }} />;
}

/** Paste-to-Add onboarding, saved profiles with per-provider/per-model switches, and the multi-strategy router. */
export function ProviderProfilesPanel() {
  const v2 = useSettingsV2();
  const [paste, setPaste] = useState("");
  const [busy, setBusy] = useState(false);
  const [probing, setProbing] = useState<Record<string, boolean>>({});
  const [status, setStatus] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [probe, setProbe] = useState<ProbeResponse["probe"]>(null);
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [apiKey, setApiKey] = useState("");
  const [now, setNow] = useState(() => Date.now());
  /* Catalog picker + one-step key entry */
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<BuiltInProviderId | null>(null);
  const [keyInput, setKeyInput] = useState("");
  const [entryBase, setEntryBase] = useState("");
  const [entryModel, setEntryModel] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const usageTurns = useSyncExternalStore(subscribeUsage, getUsageTurns, () => EMPTY_USAGE);
  const outcomes = useSyncExternalStore(subscribeRouteOutcomes, getRouteOutcomes, () => EMPTY_OUTCOMES);
  const latest = outcomes.filter(row => row.runId && row.attribution === "known" && row.terminalStream === "completed").at(-1);
  const decisions = useSyncExternalStore(subscribeRoutingDecisions, getRoutingDecisions, () => EMPTY_DECISIONS);

  // Keeps circuit-breaker countdowns alive without re-rendering the whole app.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // Usage ledger: agent.ts is the single recorder (exactly-once by message id).
  // This panel only reads it — polling daemon state here double-counted turns.

  useEffect(() => {
    void (async () => {
      await migrateLegacySecrets().catch(() => ({ migrated: 0 }));
      const current = await refreshProfiles().catch(() => null);
      if (!current || !Object.keys(current.profiles).length) return;
      // Auto-probe configured provider keys once per browser session so the selector opens with
      // live status + latency instead of "unknown".
      try {
        if (window.sessionStorage.getItem("winkit.probed.v1")) return;
        window.sessionStorage.setItem("winkit.probed.v1", "1");
      } catch {
        return;
      }
      await probeSavedProfiles(undefined, { maxModels: 4 }).catch(() => undefined);
    })();
  }, []);

  const detect = async () => {
    if (!paste.trim()) return;
    setBusy(true);
    setStatus("Detecting…");
    setProbe(null);
    try {
      // Stage A runs locally too so the secret map never has to leave the browser before saving.
      const local = preParseProviderInput(paste);
      setSecrets(local.secretMap);
      const res = await probeProviderInput(paste, { probe: false });
      let d = (res.stageA?.draft ?? local.draft) as Draft;
      if ((res.stageA?.confidence ?? local.confidence) !== "high") {
        setStatus("Asking the active model to interpret the redacted paste…");
        const extracted = await extractProviderWithLlm(local.redactedInput).catch(() => null);
        if (extracted) d = { ...d, ...(extracted as Partial<Draft>) };
      }
      const key = d.secretRef && local.secretMap[d.secretRef] ? local.secretMap[d.secretRef] : rehydrateSecrets({ secretRef: d.secretRef }, local.secretMap).apiKey || Object.values(local.secretMap)[0] || "";
      setApiKey(key);
      setDraft(d);
      setStatus("Checking the provider…");
      const probed = await probeProviderInput("", { baseUrl: d.baseUrl, protocol: d.protocol, authScheme: d.authScheme, model: d.model, apiKey: key });
      setProbe(probed.probe);
      if (probed.probe?.ok) {
        setDraft({ ...d, protocol: probed.probe.protocol, baseUrl: probed.probe.baseUrl, model: d.model || probed.probe.models[0] || "" });
        setStatus("Provider reachable. Review and save.");
      } else setStatus(probed.probe?.error || probed.error || "Couldn't verify the provider; you can still save it.");
    } catch {
      setStatus("Detection failed — check the provider and try again");
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    const r = await saveProfile({ ...draft, models: probe?.models ?? [], apiKey: apiKey || undefined, activate: true });
    setBusy(false);
    if (r.error) return setStatus(`Couldn't save the profile: ${r.error}`);
    setStatus("Saved " + (r.profile?.label ?? "profile"));
    setDraft(null);
    setPaste("");
    setApiKey("");
    setSecrets({});
    setProbe(null);
  };

  const probeProfile = async (id: string) => {
    setProbing((x) => ({ ...x, [id]: true }));
    const results = await probeSavedProfiles([id], { maxModels: 8 }).catch((): Record<string, SavedProbeResult> => ({}));
    setProbing((x) => ({ ...x, [id]: false }));
    const r = results[id];
    setStatus(r ? (r.ok ? `${r.models.filter((m) => m.ok).length}/${r.models.length} models responded · best ${r.best ?? "none"}` : `Probe failed: ${r.error ?? "no model responded"}`) : "Probe failed");
  };

  const closeEntry = () => {
    setPicked(null);
    setEditingId(null);
    setKeyInput("");
    setEntryBase("");
    setEntryModel("");
  };

  /** One step: validate → probe (test) → save to vault → refresh model list.
   *  New keyed profiles go through the BYO-key endpoint (one request;
   *  401/402 keys are rejected unsaved). Editing and keyless local
   *  providers keep the direct save path. */
  const saveCatalog = async () => {
    if (!picked) return;
    const entry = { apiKey: keyInput, baseUrl: entryBase, model: entryModel };
    const invalid = editingId && !keyInput.trim() ? null : validateKeyEntry(picked, entry);
    if (invalid) return setStatus(invalid);
    const d = providerDefaults(picked);
    setBusy(true);
    setStatus(`Testing ${d.label}…`);
    try {
      if (!editingId && keyInput.trim()) {
        const res = await connectByoKey(keyInput.trim(), {
          providerId: picked,
          endpoint: entryBase.trim() || undefined,
          model: entryModel.trim() || undefined,
        });
        const first = res.results[0];
        const info = first?.info ?? res.error;
        if (!first?.saved) {
          if (info) setStatus(`${info.verdict}: ${info.title} ${info.action}`);
          return;
        }
        if (first.profile) await probeSavedProfiles([first.profile.id], { listOnly: true }).catch(() => ({}));
        try { await refreshProfiles(); }
        catch (e) { console.warn("winkit: profile refresh after save failed", e); }
        setStatus(info ? `${info.verdict}: ${info.title}` : `${d.label} saved`);
        closeEntry();
        return;
      }
      let models: string[] = [];
      if (keyInput.trim() || d.authScheme === "none") {
        let probed: Awaited<ReturnType<typeof probeProviderInput>> | null = null;
        try {
          probed = await probeProviderInput("", {
            baseUrl: entryBase.trim() || d.baseUrl,
            protocol: d.protocol,
            authScheme: d.authScheme,
            model: entryModel.trim() || d.model,
            apiKey: keyInput.trim() || undefined,
          });
        } catch (e) {
          console.warn("winkit: provider probe before save failed, saving without model list", e);
        }
        if (probed?.probe?.ok) models = probed.probe.models;
        else if (probed?.probe && !editingId) { const info = explainProviderError(probed.probe.error, d.label); setStatus(`${info.verdict}: ${info.title} ${info.action} Saving anyway.`); }
      }
      const payload = catalogSavePayload(picked, entry, models);
      const r = await saveProfile(editingId ? { ...payload, id: editingId } : payload);
      if (r.error) return setStatus(r.error);
      // Refresh the model list immediately so Attributes pickers see the new provider.
      if (r.profile) await probeSavedProfiles([r.profile.id], { listOnly: true }).catch(() => ({}));
      await refreshProfiles().catch(() => null);
      setStatus(`${d.label} saved${models.length ? ` · ${models.length} models` : ""}`);
      closeEntry();
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (p: (typeof profiles)[number]) => {
    const known = searchProviders("").some((x) => x.id === p.providerId);
    setPicked(known ? (p.providerId as BuiltInProviderId) : "custom");
    setEditingId(p.id);
    setKeyInput("");
    setEntryBase(p.baseUrl);
    setEntryModel(p.model);
    setStatus("");
  };

  const profiles = Object.values(v2.profiles);
  const routing = v2.routing;
  const activeRefs = activeModelRefs(v2);
  const strategy = ROUTING_STRATEGIES.find((x) => x.id === (routing?.strategy ?? "priority")) ?? ROUTING_STRATEGIES[0];
  const savings = summarizeSavings(usageTurns);
  const savingsProv = savingsProvenance({
    turns: savings.turns,
    knownCostTurns: savings.knownCostTurns,
    unknownCostTurns: savings.unknownCostTurns,
    unknownBaselineTurns: savings.unknownBaselineTurns,
    byPriceSource: savings.byPriceSource,
  });
  const savingsKnown = savings.turns > 0 && savings.knownSavingsTurns > 0;
  const avgTurn = averageTurnTokens(usageTurns);

  return (
    <div className="space-y-5">
      <div>
        <div className="relative">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-white/30" />
          <input
            className="field !rounded-full !pl-9"
            placeholder="Search providers"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search providers"
          />
        </div>
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {[...searchProviders(query)].sort((a, b) => (profiles.length ? 0 : Number(isFreePath(b.id)) - Number(isFreePath(a.id)))).map((p) => {
            const saved = profiles.some((x) => x.providerId === p.id);
            return (
              <button
                key={p.id}
                className="seg gap-1.5"
                data-on={picked === p.id}
                onClick={() => {
                  setPicked(picked === p.id ? null : p.id);
                  setEditingId(null);
                  setKeyInput("");
                  setEntryBase(p.id === "custom" ? "" : p.baseUrl);
                  setEntryModel(p.model);
                }}
              >
                {saved && <Check size={11} className="text-emerald-300" />}
                {p.label}
                {isFreePath(p.id) && <span className="font-mono text-[9px] uppercase tracking-wide text-amber-200/60">free</span>}
              </button>
            );
          })}
          {searchProviders(query).length === 0 && <span className="text-[12px] text-white/35">No matches.</span>}
        </div>

        {picked && (
          <div className="mt-3 space-y-2.5 rounded-2xl border border-white/[0.07] bg-white/[0.02] p-3.5">
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-medium text-white/85">
                {editingId ? "Edit" : "Add"} {providerDefaults(picked).label}
              </span>
              <button className="neo-btn h-7 w-7 rounded-full" onClick={closeEntry} aria-label="Cancel">
                <X size={13} />
              </button>
            </div>
            {providerDefaults(picked).authScheme !== "none" && (
              <input
                type="password"
                autoComplete="off"
                spellCheck={false}
                autoFocus
                className="field font-mono"
                placeholder={editingId ? "New API key (blank keeps current)" : `API key · ${providerDefaults(picked).keyHint ?? "paste key"}`}
                value={keyInput}
                onChange={(e) => setKeyInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void saveCatalog()}
                aria-label="API key"
              />
            )}
            {(picked === "custom" || picked === "ollama") && (
              <div className="grid grid-cols-2 gap-2">
                <input className="field font-mono" placeholder="Base URL" spellCheck={false} value={entryBase} onChange={(e) => setEntryBase(e.target.value)} aria-label="Base URL" />
                <input className="field font-mono" placeholder="Model" spellCheck={false} value={entryModel} onChange={(e) => setEntryModel(e.target.value)} aria-label="Model" />
              </div>
            )}
            <button disabled={busy} onClick={() => void saveCatalog()} className="go-btn h-9 gap-1.5 rounded-full px-4 text-[12.5px] disabled:opacity-40">
              <Plus size={13} /> {busy ? "Testing…" : editingId ? "Save & test" : "Save & test"}
            </button>
          </div>
        )}
      </div>

      <details open={profiles.length === 0} className="rounded-2xl border border-white/[0.06] bg-black/20 px-3.5 py-2.5">
        <summary className="cursor-pointer text-[12px] text-white/50">Paste a key, a whole .env, or a curl example — provider auto-detected</summary>
        <div className="mt-2.5">
          <textarea
            rows={3}
            spellCheck={false}
            className="field scroll !h-auto resize-none py-2 font-mono text-[11.5px]"
            placeholder="Paste an API key, .env lines (GROQ_API_KEY=…), a curl example, or provider docs…"
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
          />
          <button disabled={busy || !paste.trim()} onClick={detect} className="neo-btn mt-2 h-8 rounded-full px-3 text-[12px] disabled:opacity-40">
            Detect &amp; probe
          </button>
        </div>
      </details>

      {draft && (
        <div className="space-y-2 rounded-xl border border-amber-200/15 bg-amber-300/[0.04] p-3">
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <div className="label mb-1">Label</div>
              <input className="field" value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} />
            </label>
            <label className="block">
              <div className="label mb-1">Protocol</div>
              <select className="field" value={draft.protocol} onChange={(e) => setDraft({ ...draft, protocol: e.target.value })}>
                {["anthropic", "openai-chat", "openai-responses", "gemini-native"].map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="block">
            <div className="label mb-1">Base URL</div>
            <input className="field font-mono" value={draft.baseUrl} onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })} />
          </label>
          <label className="block">
            <div className="label mb-1">Model</div>
            <input className="field font-mono" list="probe-models" value={draft.model} onChange={(e) => setDraft({ ...draft, model: e.target.value })} />
            <datalist id="probe-models">
              {(probe?.models ?? []).slice(0, 200).map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </label>
          <div className="font-mono text-[11px] text-white/45">
            key {apiKey ? "detected (" + Object.keys(secrets).length + " secret)" : draft.authScheme === "none" ? "not required" : "not detected"}
            {probe && (probe.ok ? " · probe ok via " + probe.method + " · " + probe.latencyMs + " ms" : " · probe failed")}
          </div>
          <button disabled={busy} onClick={save} className="neo-btn h-8 rounded-lg px-3 text-[12px] disabled:opacity-40">
            Save profile
          </button>
        </div>
      )}
      {status && <div className="text-[11.5px] text-white/50">{status}</div>}

      <div>
        <div className="flex items-center justify-between">
          <div className="label mb-1.5">Saved</div>
          {profiles.length > 1 && (
            <button
              className="text-[11px] text-white/40 hover:text-white/70"
              onClick={async () => {
                setStatus("Probing every provider…");
                await probeSavedProfiles(undefined, { maxModels: 6 });
                setStatus("Probe finished");
              }}
            >
              probe all
            </button>
          )}
        </div>
        {profiles.length === 0 && (
          <div className="rounded-xl border border-white/[0.05] bg-white/[0.02] px-3 py-2.5 text-[12px] leading-relaxed text-white/40">
            <span className="text-white/65">{emptyStateFor("profiles").title}.</span> {emptyStateFor("profiles").hint}{" "}
            <span className="text-amber-100/70">{emptyStateFor("profiles").action}.</span>
          </div>
        )}
        <div className="space-y-1.5">
          {profiles.map((p) => {
            const models = p.models.length ? p.models : p.model ? [p.model] : [];
            const enabled = p.enabled !== false;
            return (
              <div key={p.id} className="rounded-xl border border-white/[0.05] bg-white/[0.02] px-2 py-1.5">
                <div className="flex items-center gap-2">
                  <button
                    className="seg !h-6 !px-2 text-[10.5px]"
                    data-on={enabled}
                    title={enabled ? "Provider is active in routing" : "Provider is excluded from routing"}
                    onClick={() => void setProfileEnabled(p.id, !enabled)}
                  >
                    {enabled ? "on" : "off"}
                  </button>
                  <button className="seg !h-6 !px-2 text-[10.5px]" data-on={v2.activeProfileId === p.id} onClick={() => activateProfile(p.id)}>
                    {v2.activeProfileId === p.id ? "active" : "use"}
                  </button>
                  <HealthDot
                    status={
                      models.some((m) => v2.health?.[routeKey({ profileId: p.id, model: m })]?.status === "ok")
                        ? { status: "ok" }
                        : models.some((m) => v2.health?.[routeKey({ profileId: p.id, model: m })]?.status === "error")
                          ? { status: "error" }
                          : undefined
                    }
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[12.5px] text-white/80">{p.label}</div>
                    <div className="truncate font-mono text-[10.5px] text-white/35">
                      {p.model || "no model"} · {p.credentialMeta.hasSecret ? "key ••••" + (p.credentialMeta.fingerprint ?? "").slice(-4) : "no key"}
                    </div>
                  </div>
                  <button className="text-[10.5px] text-white/40 hover:text-white/80" disabled={probing[p.id]} onClick={() => void probeProfile(p.id)}>
                    {probing[p.id] ? "testing…" : "test"}
                  </button>
                  <button className="neo-btn h-6 w-6 rounded-full" title="Edit" aria-label={`Edit ${p.label}`} onClick={() => startEdit(p)}>
                    <Pencil size={11} />
                  </button>
                  <button className="neo-btn h-6 w-6 rounded-full hover:!text-red-300" title="Remove" aria-label={`Remove ${p.label}`} onClick={() => removeProfile(p.id)}>
                    <Trash2 size={11} />
                  </button>
                </div>
                {models.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {models.slice(0, 24).map((m) => {
                      const h = v2.health?.[routeKey({ profileId: p.id, model: m })];
                      const on = p.modelStates?.[m] !== false;
                      return (
                        <button
                          key={m}
                          title={h ? `${h.status}${h.latencyMs ? " · " + h.latencyMs + " ms" : ""}${h.lastStatus ? " · HTTP " + h.lastStatus : ""}` : "not probed yet"}
                          onClick={() => void setModelActive(p.id, m, !on)}
                          className={`flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[10px] ${on ? "border-white/10 bg-white/[0.04] text-white/65" : "border-transparent bg-black/30 text-white/25 line-through"}`}
                        >
                          <HealthDot status={h} />
                          {m.length > 32 ? m.slice(0, 31) + "…" : m}
                          {h?.latencyMs ? <span className="text-white/30">{h.latencyMs}ms</span> : null}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {profiles.length > 0 && (
        <div className="space-y-2.5">
          <div>
            <div className="label mb-1.5">Routing strategy</div>
            <select className="field text-[12px]" value={routing?.strategy ?? "priority"} onChange={(e) => setRoutingStrategy(e.target.value as typeof strategy.id)}>
              {ROUTING_STRATEGIES.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <div className="label mb-1.5">
              Active models
            </div>
            {activeRefs.length === 0 && <div className="text-[12px] text-white/35">Every model is switched off.</div>}
            <div className="space-y-1">
              {activeRefs.map((ref) => {
                const label = v2.profiles[ref.profileId]?.label ?? ref.profileId;
                const pIdx = (routing?.priority ?? []).findIndex((r) => sameModelRef(r, ref));
                const inFallback = (routing?.fallback ?? []).some((r) => sameModelRef(r, ref));
                const h = v2.health?.[routeKey(ref)];
                return (
                  <div key={routeKey(ref)} className="flex items-center gap-1.5 rounded-lg px-1.5 py-1 hover:bg-white/[0.03]">
                    <HealthDot status={h} />
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-white/65">
                      {ref.model} <span className="text-white/30">· {label}</span>
                    </span>
                    {h?.latencyMs ? <span className="font-mono text-[10px] text-white/30">{h.latencyMs}ms</span> : null}
                    {cooldownRemainingMs(v2.health, routeKey(ref), now) > 0 && (
                      <span className="font-mono text-[9.5px] text-red-300/70" title="Circuit breaker cooldown after a 429/5xx/timeout">
                        cooling {Math.ceil(cooldownRemainingMs(v2.health, routeKey(ref), now) / 1000)}s
                      </span>
                    )}
                    <button className="seg !h-5 !px-1.5 text-[10px]" data-on={pIdx >= 0} title="Rank in priority list" onClick={() => togglePriority(ref)}>
                      P{pIdx >= 0 ? pIdx + 1 : ""}
                    </button>
                    <button className="seg !h-5 !px-1.5 text-[10px]" data-on={inFallback} title="Include in fallback chain" onClick={() => toggleFallback(ref)}>
                      F
                    </button>
                    <button className="px-0.5 text-[10px] text-white/30 disabled:opacity-20 hover:text-white/70" disabled={pIdx <= 0} onClick={() => movePriority(pIdx, -1)}>
                      ↑
                    </button>
                    <button className="px-0.5 text-[10px] text-white/30 disabled:opacity-20 hover:text-white/70" disabled={pIdx < 0 || pIdx >= (routing?.priority.length ?? 0) - 1} onClick={() => movePriority(pIdx, 1)}>
                      ↓
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          <div>
            <div className="label mb-1.5">
              Tier roles
            </div>
            <div className="space-y-1">
              {TIER_ROLES.map((role) => {
                const assigned = routing?.tiers?.[role.id] ?? null;
                const resolved = tierRoute(v2, role.id, { now });
                const missing = resolved && cooldownRemainingMs(v2.health, routeKey(resolved.primary), now) > 0;
                return (
                  <div key={role.id} className="flex items-center gap-1.5">
                    <span className="w-[96px] flex-none text-[11px] text-white/60" title={role.description}>
                      {role.label}
                    </span>
                    <select
                      className="field !h-7 min-w-0 flex-1 !py-0 text-[10.5px]"
                      value={assigned ? routeKey(assigned) : ""}
                      onChange={(e) => {
                        const ref = activeRefs.find((r) => routeKey(r) === e.target.value) ?? null;
                        updateRouting({ tiers: withTierAssignment(routing?.tiers, role.id, ref) });
                      }}
                    >
                      <option value="">auto</option>
                      {activeRefs.map((ref) => (
                        <option key={routeKey(ref)} value={routeKey(ref)}>
                          {ref.model} · {v2.profiles[ref.profileId]?.label ?? ref.profileId}
                        </option>
                      ))}
                    </select>
                    <span className="w-[92px] flex-none truncate text-right font-mono text-[9.5px] text-white/30" title="Resolved route after priority + failover ordering">
                      → {resolved ? resolved.primary.model : "none"}
                      {missing ? " (cooling)" : ""}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="rounded-xl border border-white/[0.06] bg-black/20 p-3">
            <div className="flex items-baseline justify-between">
              <div className="label">$ Saved vs baseline model</div>
              <span className="font-mono text-[9.5px] text-white/30">vs {savings.baselineModel}</span>
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className={`font-mono text-[20px] ${!savingsKnown ? "text-white/45" : savings.saved >= 0 ? "text-emerald-300" : "text-red-300"}`}>
                {savingsKnown ? formatUsd(savings.saved) : savings.turns > 0 ? "unknown" : formatUsd(0)}
              </span>
              <span className="text-[11px] text-white/40">
                {savings.baselineCost > 0 ? `${savings.savedPct}% saved` : savingsKnown ? "no priced baseline" : "pricing unknown"} · {savings.turns} turn{savings.turns === 1 ? "" : "s"}
              </span>
            </div>
            <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 font-mono text-[10.5px] text-white/35">
              <span>actual {savingsKnown ? formatUsd(savings.actualCost) : "unknown"}{savings.unknownCostTurns > 0 && savingsKnown ? ` (+${savings.unknownCostTurns} unpriced)` : ""}</span>
              <span>frontier-only {savings.baselineCost > 0 ? formatUsd(savings.baselineCost) : "unknown"}</span>
              <span>in {savings.inputTokens.toLocaleString("en-US")} tok</span>
              <span>out {savings.outputTokens.toLocaleString("en-US")} tok</span>
              <span className={savings.freeLocalTurns > 0 ? "text-emerald-300/70" : undefined}>
                free-local {savings.freeLocalTurns} turn{savings.freeLocalTurns === 1 ? "" : "s"} · $0
              </span>
              <span className={savings.droppedTurns > 0 ? "text-amber-200/70" : undefined}>
                ledger-dropped {savings.droppedTurns} turn{savings.droppedTurns === 1 ? "" : "s"}
              </span>
            </div>
            {savings.droppedTurns > 0 && (
              <div className="mt-1 font-mono text-[10px] text-amber-200/60">
                {savings.droppedTurns} oldest turn{savings.droppedTurns === 1 ? "" : "s"} evicted at the ledger cap — totals above cover only the turns still held
              </div>
            )}
            <p className={`mt-1.5 text-[10px] leading-relaxed ${savingsProv.incomplete ? "text-amber-200/65" : "text-white/25"}`}>
              {savingsProv.label}{savingsProv.detail ? ` · ${savingsProv.detail}` : ""}
            </p>
            {savings.unknownCostTurns > 0 && (
              <div className="mt-1 font-mono text-[10px] text-white/30">
                {savings.unknownCostTurns} turn{savings.unknownCostTurns === 1 ? "" : "s"} excluded from cost math (unknown price — never counted as $0)
              </div>
            )}
            {Object.entries(savings.byRole).length > 1 && (
              <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10px] text-white/30">
                {Object.entries(savings.byRole).map(([role, b]) => (
                  <span key={role}>
                    {role} {b.knownSavingsTurns > 0 ? formatUsd(b.saved) : b.unknownCostTurns || b.unknownBaselineTurns ? "unknown" : formatUsd(b.saved)}
                  </span>
                ))}
              </div>
            )}
            {Object.entries(savings.byModel).length > 0 && (
              <div className="mt-1.5 space-y-0.5 font-mono text-[10px] text-white/30">
                {Object.entries(savings.byModel).sort((a, b) => b[1].turns - a[1].turns).slice(0, 6).map(([model, b]) => (
                  <div key={model} className="flex justify-between gap-2">
                    <span className="min-w-0 truncate">{model}</span>
                    <span className="flex-none">
                      {b.turns} turns · {b.knownCostTurns === 0 && b.unknownCostTurns > 0 ? "cost unknown" : formatUsd(b.actualCost)} ·{" "}
                      {b.knownSavingsTurns > 0 ? `saved ${formatUsd(b.saved)}` : b.unknownCostTurns || b.unknownBaselineTurns ? "savings unknown" : `saved ${formatUsd(b.saved)}`}
                      {b.freeLocalTurns > 0 ? ` · ${b.freeLocalTurns} free-local` : ""}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {savings.unknownCostTurns > 0 && (
              <p className="mt-1 font-mono text-[10px] text-white/35">
                {savings.unknownCostTurns} unknown-priced turn{savings.unknownCostTurns === 1 ? "" : "s"} excluded from $ totals (never counted as $0)
              </p>
            )}
            <p className="mt-1.5 text-[10px] leading-relaxed text-white/25">{SAVINGS_METHODOLOGY}</p>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {(["perRunUsd", "perDayUsd"] as const).map((k) => (
                <label key={k} className="text-[10.5px] text-white/40">
                  {k === "perRunUsd" ? "Budget / run ($)" : "Budget / day ($)"}
                  <input
                    className="field !h-7 mt-0.5 font-mono text-[11px]"
                    inputMode="decimal"
                    placeholder="no cap"
                    defaultValue={budgetFromRouting(routing)[k] ?? ""}
                    onBlur={(e) => {
                      const v = Number(e.target.value);
                      updateRouting({ budget: { ...budgetFromRouting(routing), [k]: Number.isFinite(v) && v > 0 ? v : undefined } } as never);
                    }}
                    aria-label={k === "perRunUsd" ? "Per-run budget in dollars" : "Per-day budget in dollars"}
                  />
                </label>
              ))}
            </div>
            <div className="mt-3 space-y-1.5 text-[11px] text-white/60">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={!!routing?.learnedOptIn} onChange={e => updateRouting({ learnedOptIn: e.target.checked })} />
                Use measured routing after 10 comparable outcomes
              </label>
              {latest && <div className="flex flex-wrap items-center gap-2">
                <span>Last response · {latest.model} · {latest.taskKind} · {new Date(latest.at).toLocaleTimeString()}</span>
                {latest.outcome === "unknown" ? <>
                  <button type="button" className="underline" onClick={() => rateCompletedAttempt(latest.attemptId, true)}>Worked</button>
                  <button type="button" className="underline" onClick={() => rateCompletedAttempt(latest.attemptId, false)}>Model failed</button>
                </> : <span>{latest.outcome}</span>}
              </div>}
            </div>
            {decisions.length > 0 && (
              <div className="mt-2">
                <div className="label mb-1">Recent routing decisions</div>
                <div className="space-y-0.5 font-mono text-[10px] text-white/30">
                  {[...decisions].slice(-5).reverse().map((d, i) => (
                    <div key={d.at + "-" + i} className="truncate" title={d.reasons.join("; ")}>
                      {d.tier} · {d.model || "—"} · c{d.complexity} · {d.reasons[0] ?? d.source}
                    </div>
                  ))}
                </div>
              </div>
            )}
            <div className="mt-1 flex items-center justify-between">
              <span className="text-[10.5px] text-white/30">{avgTurn ? `last avg ${(avgTurn.inputTokens + avgTurn.outputTokens).toLocaleString("en-US")} tok/turn` : "no turns recorded yet"}</span>
              <button className="text-[10.5px] text-white/35 hover:text-white/70" onClick={() => clearUsageTurns()}>
                reset meter
              </button>
            </div>
          </div>

          <div>
            <div className="label mb-1.5">Preset routing</div>
            <div className="grid grid-cols-2 gap-1.5">
              {PRESET_IDS.map((id) => (
                <label key={id} className="flex items-center gap-2 text-[11.5px] text-white/60">
                  <span className="w-16 capitalize">{id}</span>
                  <select
                    className="field !h-7 min-w-0 flex-1 !py-0 text-[11px]"
                    value={v2.presetRoutes[id]?.profileId ?? ""}
                    onChange={(e) => setPresetRoute(id, e.target.value ? { profileId: e.target.value } : null)}
                  >
                    <option value="">router default</option>
                    {profiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </div>
          <div className="flex items-center justify-between">
            <button className="text-[11px] text-white/35 hover:text-white/70" onClick={() => updateRouting({ priority: [], fallback: [], agentOverride: null, roundRobinCursor: 0, tiers: {} })}>
              reset routing preferences
            </button>
            <button
              className="text-[11px] text-white/35 hover:text-white/70"
              title="Clear circuit-breaker cooldowns after fixing a provider"
              onClick={() => recordHealth(Object.fromEntries(Object.entries(v2.health ?? {}).map(([key, h]) => [key, { ...h, cooldownUntil: 0, failures: 0 }])))}
            >
              reset cooldowns
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
