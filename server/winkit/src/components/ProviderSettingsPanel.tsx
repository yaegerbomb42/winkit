"use client";

/**
 * S4 provider settings in the dashboard (CEO-COMMS #896): four ways to
 * add providers on one calm surface — catalog Get-a-key + paste-back,
 * secure file/paste import straight to the daemon vault (agent never
 * sees values), opt-in agent setup from paste, manual per-provider.
 * Normal login here; admin is a role, not a separate UI. Masked only:
 * configured/backup counts, never values.
 */
import { useCallback, useEffect, useState } from "react";
import type { Settings } from "@/lib/settings";
import { refreshProfiles } from "@/lib/settingsV2";
import {
  activateProvider, agentKeyImportConsent, configureProvider, detectedNames, fetchMe,
  fetchProviderSettings, groupedReport, importProviderFile, importProviders,
  loginDashboard, revealServerPool, serverPool, setAgentKeyImportConsent,
  type Me, type ProviderRow,
} from "@/lib/providerSettings";

const btn = "rounded-[10px] border border-white/10 px-2.5 py-1 text-[11.5px] text-white/75 hover:border-[#ffc43d]/50 hover:text-white disabled:opacity-40";
const amber = "rounded-[10px] bg-[#ffc43d] px-3 py-1.5 text-[12px] font-semibold text-[#171106] disabled:opacity-40";

export function ProviderSettingsPanel({ s }: { s: Settings }) {
  const [me, setMe] = useState<Me | null>(null);
  const [rows, setRows] = useState<ProviderRow[] | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [paste, setPaste] = useState<Record<string, string>>({});
  const [bulk, setBulk] = useState("");
  const [consent, setConsent] = useState(false);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [poolKey, setPoolKey] = useState("");

  const refresh = useCallback(async () => {
    const [m, p] = await Promise.all([fetchMe(s), fetchProviderSettings(s)]);
    setMe(m);
    setRows(p?.catalog ?? null);
  }, [s]);
  useEffect(() => { const id = setTimeout(() => { setConsent(agentKeyImportConsent()); void refresh(); }, 0); return () => clearTimeout(id); }, [refresh]);

  const run = async (fn: () => Promise<{ status: number; j: Record<string, unknown> | null }>, clear?: () => void) => {
    setBusy(true); setMsg("");
    const { status, j } = await fn();
    clear?.();
    setMsg(status === 200 || status === 201 ? groupedReport(j) : String(j?.error ?? (status === 401 ? "Sign in first." : "Daemon unreachable.")));
    setBusy(false);
    void refresh();
    void refreshProfiles().then(() => undefined, () => undefined);
  };

  const detected = detectedNames(bulk);
  return (
    <section className="overflow-hidden rounded-2xl border border-white/[0.07] bg-white/[0.02]">
      <header className="flex items-baseline justify-between gap-3 px-4 pb-1 pt-3.5">
        <h3 className="text-[12px] font-medium text-white/75">Providers &amp; keys <span className="font-normal text-white/35">— saved key becomes active; main model is priority 1, extras are backups</span></h3>
        <span className="font-mono text-[10px] text-white/30">
          {me ? `${me.user?.email ?? "signed in"} · role ${me.role}` : "not signed in"}
        </span>
      </header>
      <div className="space-y-3 px-4 pb-3.5 pt-1">
        {!me && (
          <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void run(() => loginDashboard(s, email, password), () => setPassword("")); }}>
            <label className="min-w-40 flex-1"><span className="label mb-1 block">Email</span>
              <input className="field" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
            <label className="min-w-40 flex-1"><span className="label mb-1 block">Password</span>
              <input className="field" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
            <button className={amber} disabled={busy || !email || !password}>Sign in</button>
            <p className="w-full text-[11px] text-white/35">Same dashboard, same login — admin is a role on your account, not a separate page.</p>
          </form>
        )}

        {rows === null ? (
          <p className="text-[12px] text-white/40">{me ? "Provider catalog unavailable from this daemon." : "Sign in to see providers, active keys, and backups."}</p>
        ) : (
          <ul className="divide-y divide-white/[0.04]">
            {rows.map((r) => (
              <li key={r.providerId} className="flex flex-wrap items-center gap-2 py-2">
                <span className={`h-1.5 w-1.5 rounded-full ${r.configured ? "bg-[#ffc43d]" : "bg-white/20"}`} />
                <span className="min-w-28 text-[12.5px] text-white/80">{r.label}</span>
                <span className="font-mono text-[10px] text-white/35">
                  {r.configured ? `active${r.mainModel ? ` · ${r.mainModel}` : ""}` : "not set"}{r.backupCount ? ` · ${r.backupCount} backup${r.backupCount === 1 ? "" : "s"}` : ""}
                </span>
                {r.isMain && <span className="rounded-full bg-[#ffc43d] px-2 py-0.5 text-[10px] font-semibold text-[#171106]">main model · priority 1</span>}
                {r.configured && !r.isMain && (
                  <button className={btn} disabled={busy} title="Use this provider first (priority)"
                    onClick={() => void run(() => activateProvider(s, r.providerId))}>Make main</button>
                )}
                <span className="flex-1" />
                {r.keyUrl && <a className={btn} href={r.keyUrl} target="_blank" rel="noreferrer">Get a key</a>}
                <input
                  className="field w-44 font-mono" type="password" autoComplete="off" spellCheck={false}
                  placeholder="paste key" aria-label={`${r.label} API key`}
                  value={paste[r.providerId] ?? ""}
                  onChange={(e) => setPaste({ ...paste, [r.providerId]: e.target.value })}
                />
                <button className={btn} disabled={busy || !paste[r.providerId]}
                  onClick={() => void run(() => configureProvider(s, r.providerId, paste[r.providerId]), () => setPaste({ ...paste, [r.providerId]: "" }))}>
                  Save
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="space-y-2 border-t border-white/[0.05] pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12px] text-white/70">Secure import</span>
            <span className="text-[11px] text-white/35">Paste or upload a .env — goes straight to the daemon vault; the agent never sees values.</span>
            <span className="flex-1" />
            <button className={btn} disabled={busy} onClick={() => void run(() => serverPool(s))}>Use server LiteLLM pool</button>
            {me?.isAdmin && !poolKey && (
              <button className={btn} disabled={busy} title="Admin only. Shows your LiteLLM pool key once; audited, never stored in the browser."
                onClick={() => { if (window.confirm("Reveal your LiteLLM pool key? Admin only; this reveal is audited.")) void (async () => {
                  setBusy(true);
                  const { status, j } = await revealServerPool(s);
                  if (status === 200 && typeof j?.apiKey === "string") { setPoolKey(j.apiKey); setMsg(`Pool key from ${String(j.source ?? "server")} — endpoint https://litellm.winkit.live/v1 · model pool. Copy it now, then Hide.`); }
                  else setMsg(String(j?.note ?? j?.error ?? "No pool key found on the server."));
                  setBusy(false);
                })(); }}>Reveal pool key</button>
            )}
          </div>
          <textarea className="field min-h-20 w-full font-mono text-[11px]" spellCheck={false}
            placeholder={"GROQ_API_KEY=…\nOPENROUTER_API_KEY=…"} value={bulk} onChange={(e) => setBulk(e.target.value)} />
          <div className="flex flex-wrap items-center gap-2">
            {detected.length > 0 && <span className="font-mono text-[10.5px] text-white/40">Detected: {detected.join(" · ")}</span>}
            <span className="flex-1" />
            <label className={btn + " cursor-pointer"}>Upload file
              <input type="file" className="hidden" accept=".env,.txt,.json,.csv"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) void f.text().then((t) => run(() => importProviderFile(s, f.name, t))); e.target.value = ""; }} />
            </label>
            <button className={amber} disabled={busy || !bulk.trim()}
              onClick={() => void run(() => importProviders(s, bulk), () => setBulk(""))}>Import securely</button>
          </div>
          <label className="flex cursor-pointer items-start gap-2 text-[11.5px] text-white/55">
            <input type="checkbox" className="mt-0.5 accent-[#ffc43d]" checked={consent}
              onChange={(e) => { setConsent(e.target.checked); setAgentKeyImportConsent(e.target.checked); }} />
            <span><span className="text-white/75">Agent setup from paste</span> — opt-in: when on, pasting keys in chat lets the agent validate and save each one (masked report, values redacted). Off by default; secure import above is the private path.</span>
          </label>
          {poolKey && (
            <div className="flex flex-wrap items-center gap-2">
              <input className="field min-w-64 flex-1 font-mono text-[11px]" readOnly value={poolKey} aria-label="LiteLLM pool key"
                onFocus={(e) => e.target.select()} />
              <button className={btn} onClick={() => void navigator.clipboard?.writeText(poolKey)}>Copy</button>
              <button className={btn} onClick={() => setPoolKey("")}>Hide</button>
            </div>
          )}
          {msg && <p className="text-[11.5px] text-white/60" role="status">{msg}</p>}
        </div>
      </div>
    </section>
  );
}
