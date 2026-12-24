"use client";

import { ArrowLeft, CircleUserRound, Expand, KeyRound, Monitor, Wrench, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useAccount } from "@/lib/authClient";
import { post, useComputeRoute, type DaemonState, type Link } from "@/lib/daemon";
import { PROVIDERS, providerOf, switchProvider, updateSettings, type Settings } from "@/lib/settings";
import { effectiveVmPersistence, vmPersistenceDescription, vmPersistenceGate } from "@/lib/vmPersistence";
import type { SettingsTab } from "./TopBar";
import { CatalogBrowser } from "./CatalogBrowser";
import { ConnectorsManager } from "./ConnectorsManager";
import { ConnectorsPanel } from "./ConnectorsPanel";
import { SkillsContent, ToolsConnectorsContent } from "./LibraryPanes";
import { ComputePanel } from "./ComputePanel";
import { ComputeModeToggle } from "./ComputeModeToggle";
import { ProviderProfilesPanel } from "./ProviderProfilesPanel";
import { ProviderSettingsPanel } from "./ProviderSettingsPanel";
import { SchedulerPanel } from "./SchedulerPanel";
import { BusinessPanel } from "./BusinessPanel";
import { FeedbackPanel } from "./FeedbackPanel";
import { GenomePanel } from "./GenomePanel";
import { CampaignStudio } from "./CampaignStudio";
import { SkillPackRunner } from "./SkillPackRunner";
import { PlaybookLauncher, type PlaybookLaunch } from "./PlaybookLauncher";
import type { PlaybookLaunchOutcome } from "@/lib/playbookLaunch";
import { ProceduresPanel } from "./ProceduresPanel";
import { AdaptersPanel } from "./AdaptersPanel";
import { CapabilitiesPanel } from "./CapabilitiesPanel";
import { HealthStatus } from "./HealthStatus";
import { TransferBundlePanel } from "./TransferBundlePanel";
import { PricingPanel } from "./PricingPanel";

const TABS: { id: SettingsTab; label: string; icon: typeof KeyRound }[] = [
  { id: "model", label: "Providers", icon: KeyRound },
  { id: "compute", label: "Computer", icon: Monitor },
  { id: "tools", label: "Tools & Skills", icon: Wrench },
  { id: "account", label: "Account", icon: CircleUserRound },
];

type ToolsSection = "catalog" | "connectors" | "integrations" | "adapters" | "skills" | "campaigns" | "skillpacks" | "procedures" | "playbooks";
const TOOLS_SECTIONS: { id: ToolsSection; label: string }[] = [
  { id: "catalog", label: "MCP Catalog" },
  { id: "connectors", label: "Service Connectors" },
  { id: "integrations", label: "Integrations" },
  { id: "adapters", label: "App Adapters" },
  { id: "skills", label: "Skills" },
  { id: "campaigns", label: "Campaigns" },
  { id: "skillpacks", label: "Skill Packs" },
  { id: "procedures", label: "Teach Winkit" },
  { id: "playbooks", label: "Playbooks" },
];

/** Grouped sheet section: one quiet card with a consistent header rhythm. */
function Section({ title, hint, children, className = "" }: { title?: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`overflow-hidden rounded-2xl border border-white/[0.07] bg-white/[0.02] ${className}`}>
      {title && (
        <header className="flex items-baseline justify-between gap-3 px-4 pb-1 pt-3.5">
          <h3 className="text-[12px] font-medium text-white/75">{title}</h3>
          {hint !== undefined && <span className="min-w-0 truncate font-mono text-[10px] tabular-nums text-white/30">{hint}</span>}
        </header>
      )}
      <div className="px-4 pb-3.5 pt-1">{children}</div>
    </section>
  );
}

function Row({ label, value, mono = false, children }: { label: string; value: ReactNode; mono?: boolean; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-3 border-b border-white/[0.04] py-2.5 last:border-b-0">
      <span className="w-24 shrink-0 text-[10px] uppercase tracking-[0.12em] text-white/30">{label}</span>
      <span className={`min-w-0 flex-1 truncate text-[12.5px] text-white/75 ${mono ? "font-mono text-[12px]" : ""}`}>{value}</span>
      {children}
    </div>
  );
}

function F({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <div className="label mb-1.5">{label}</div>
      {children}
    </label>
  );
}

function Secret({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <F label={label}>
      <input type="password" autoComplete="off" spellCheck={false} className="field font-mono" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    </F>
  );
}

function ModelTab({ s }: { s: Settings }) {
  const p = providerOf(s.provider);
  return (
    <div className="space-y-4">
      <ProviderSettingsPanel s={s} />
      <ProviderProfilesPanel />
      <Section title="Genome archive" hint="Darwin · MAP-Elites">
        <GenomePanel workspaceId={s.workspaceId} />
      </Section>
      <details className="rounded-2xl border border-white/[0.06] bg-black/20 px-4 py-3"><summary className="cursor-pointer text-[12px] text-white/45">Legacy provider</summary><div className="pt-3">
        <div className="flex flex-wrap gap-1 pt-1">
          {PROVIDERS.map((x) => (
            <button key={x.id} className="seg" data-on={x.id === s.provider} onClick={() => switchProvider(x.id)}>
              {x.label}
            </button>
          ))}
        </div>
        <div className="mt-3 space-y-3">
          <Secret label="API key" value={s.apiKey} onChange={(v) => updateSettings({ apiKey: v })} placeholder={p.id === "custom" ? "optional" : "sk-…"} />
          {p.kind === "openai" && (
            <F label="Base URL">
              <input className="field font-mono" value={s.baseUrl} spellCheck={false} onChange={(e) => updateSettings({ baseUrl: e.target.value })} />
            </F>
          )}
          <F label="Model">
            <input className="field font-mono" list="models" value={s.model} spellCheck={false} onChange={(e) => updateSettings({ model: e.target.value })} />
            <datalist id="models">
              {p.models.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </F>
          {p.kind === "openai" && (
            <F label="Max output">
              <input type="number" min={1024} step={1024} className="field font-mono" value={s.maxTokens} onChange={(e) => updateSettings({ maxTokens: Number(e.target.value) || 16384 })} />
            </F>
          )}
        </div>
        </div>
      </details>
    </div>
  );
}

function ComputeTab({ s, link, state, refresh }: { s: Settings; link: Link; state: DaemonState | null; refresh: () => void }) {
  const account = useAccount();
  const route = useComputeRoute();
  const gate = vmPersistenceGate({ mode: route, vpsAllowed: account.vpsAllowed });
  const persistence = effectiveVmPersistence(s.vmPersistence, { mode: route, vpsAllowed: account.vpsAllowed });
  const dot = link === "online" ? "rgb(52 211 153)" : "rgb(255 255 255 / 0.25)";
  const status = link === "online" && state ? `${state.host.model || state.host.platform} · ${state.host.cores} cores` : link === "unpaired" ? "Not connected" : link === "auth" ? "Token rejected" : "Offline";
  return (
    <div className="space-y-4">
      <Section title="Status">
        <HealthStatus s={s} link={link} state={state} refresh={refresh} />
      </Section>
      <Section title="Compute mode">
        <div className="pt-1">
          <ComputeModeToggle />
        </div>
      </Section>
      <Section title="Computer persistence" hint={persistence === "persistent" ? "kept between tasks" : "reset per task"}>
        <div className="flex gap-1 pt-1">
          <button
            className="seg"
            data-on={persistence === "persistent"}
            disabled={!gate.persistent}
            title={gate.persistent ? "Keep the computer and /workspace between tasks" : gate.reason}
            onClick={() => updateSettings({ vmPersistence: "persistent" })}
          >
            Persistent
          </button>
          <button className="seg" data-on={persistence === "reset"} title="Discard the computer after every task" onClick={() => updateSettings({ vmPersistence: "reset" })}>
            Reset per task
          </button>
        </div>
        <p className="mt-2 text-[11.5px] leading-relaxed text-white/40">{vmPersistenceDescription(persistence, route)}</p>
        {!gate.persistent && <p className="mt-1 text-[11.5px] text-amber-200/70">{gate.reason}</p>}
      </Section>
      <Section title="Connection" hint={link}>
        <div className="flex items-center gap-2 py-1 text-[13px] text-white/70">
          <i className="dot" style={{ color: dot, boxShadow: link === "online" ? `0 0 10px ${dot}` : undefined }} />
          {status}
        </div>
        <details className="mt-2 rounded-xl border border-white/[0.06] bg-black/20 p-3">
          <summary className="cursor-pointer text-[12px] text-white/55">Advanced connection</summary>
          <div className="mt-3 space-y-3">
            <Secret label="Token" value={s.daemonToken} onChange={(v) => updateSettings({ daemonToken: v.trim() })} />
            <F label="Daemon">
              <input className="field font-mono" value={s.daemonUrl} spellCheck={false} onChange={(e) => updateSettings({ daemonUrl: e.target.value.trim() })} />
            </F>
          </div>
        </details>
      </Section>
      <Section title="Resources" hint={link === "online" && state?.compute ? "live" : "next boot"}>
        {link === "online" && state?.compute ? (
          <ComputePanel s={s} link={link} state={state} refresh={refresh} />
        ) : (
          <div className="grid grid-cols-2 gap-3 pt-1">
            <F label="vCPU">
              <input type="number" min={1} max={state?.host.cores ?? 32} className="field font-mono" value={s.cpus} onChange={(e) => updateSettings({ cpus: Math.max(1, Number(e.target.value) || 1) })} />
            </F>
            <F label="Memory GB">
              <input type="number" min={2} className="field font-mono" value={s.memGb} onChange={(e) => updateSettings({ memGb: Math.max(2, Number(e.target.value) || 2) })} />
            </F>
          </div>
        )}
        {link === "online" && (
          <button
            onClick={async () => {
              await post(s, "/vm/reset");
              refresh();
            }}
            className="neo-btn mt-3 h-9 rounded-xl px-4 text-[12.5px]"
          >
            Reset computer
          </button>
        )}
      </Section>
      <Section title="Scheduled runs" hint={link === "online" ? "unattended" : undefined}>
        <SchedulerPanel s={s} link={link} />
      </Section>
      <Section title="Business metrics" hint="funnel · cohorts">
        <BusinessPanel s={s} link={link} />
      </Section>
      <Section title="Help improve Winkit" hint="opt-in">
        <FeedbackPanel s={s} link={link} />
      </Section>
    </div>
  );
}

function AccountTab({ link, state }: { link: Link; state: DaemonState | null }) {
  return (
    <div className="space-y-4 text-[12.5px] text-white/70">
      <Section title="Compute connection" hint={link}>
        <Row label="Status" value={link === "online" && state ? `Connected · ${state.host.model || state.host.platform}` : link === "unpaired" ? "Not paired" : link === "auth" ? "Pairing expired" : "Offline"} />
        <Row label="Cores" value={state?.host.cores ?? "—"} mono />
      </Section>
      <Section title="Workspace">
        <Row label="ID" value={state?.workspaceId ?? "default"} mono />
      </Section>
      <Section title="Pricing" hint="core stays free">
        <PricingPanel />
      </Section>
      <Section title="Backup & transfer" hint="secret-free">
        <TransferBundlePanel />
      </Section>
    </div>
  );
}

/**
 * Tools, Connectors & Skills: MCP catalog/library, service connectors, and
 * skills management — in the drawer, or expanded to a full-page overlay.
 * The section state lives here so closing full-page returns to the exact
 * prior drawer state.
 */
function ToolsTab({
  s,
  used,
  fullPage,
  onFullPage,
  section,
  setSection,
  onPlaybookLaunch,
}: {
  s: Settings;
  used: Set<string>;
  fullPage: boolean;
  onFullPage: (v: boolean) => void;
  section: ToolsSection;
  setSection: (v: ToolsSection) => void;
  /** Host session wiring: starts a fresh run with the compiled brief. */
  onPlaybookLaunch?: (launch: PlaybookLaunch) => Promise<PlaybookLaunchOutcome>;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-none flex-wrap items-center gap-1.5 pb-3">
        <div className="flex gap-0.5" role="tablist" aria-label="Tools, connectors and skills">
          {TOOLS_SECTIONS.map((t) => (
            <button key={t.id} role="tab" aria-selected={section === t.id} className="seg" data-on={section === t.id} onClick={() => setSection(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
        <span className="flex-1" />
        {!fullPage && (
          <button onClick={() => onFullPage(true)} className="neo-btn h-8 gap-1.5 rounded-lg px-2.5 text-[11.5px]" title="Expand to full page">
            <Expand size={12} /> Open full page
          </button>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        {section === "catalog" &&
          (fullPage ? (
            <div className="grid min-h-0 flex-1 grid-rows-2 gap-4 lg:grid-cols-2 lg:grid-rows-1">
              <div className="flex min-h-0 flex-col rounded-2xl border border-white/[0.06] bg-black/20 p-3">
                <div className="label mb-2">Library</div>
                <ToolsConnectorsContent used={used} />
              </div>
              <div className="scroll min-h-0 overflow-y-auto rounded-2xl border border-white/[0.06] bg-black/20 p-3">
                <div className="label mb-2">Catalog</div>
                <CatalogBrowser s={s} />
              </div>
            </div>
          ) : (
            <ToolsConnectorsContent used={used} />
          ))}
        {section === "connectors" && (
          <div className="scroll min-h-0 flex-1 overflow-y-auto">
            <ConnectorsManager s={s} />
          </div>
        )}
        {section === "integrations" && (
          <div className="scroll min-h-0 flex-1 overflow-y-auto">
            <ConnectorsPanel s={s} />
          </div>
        )}
        {section === "adapters" && (
          <div className="scroll min-h-0 flex-1 overflow-y-auto">
            <div className="space-y-6">
              <CapabilitiesPanel s={s} />
              <AdaptersPanel s={s} />
            </div>
          </div>
        )}
        {section === "skills" && <SkillsContent />}
        {section === "campaigns" && (
          <div className="scroll min-h-0 flex-1 overflow-y-auto">
            <CampaignStudio />
          </div>
        )}
        {section === "skillpacks" && (
          <div className="scroll min-h-0 flex-1 overflow-y-auto">
            <SkillPackRunner />
          </div>
        )}
        {section === "playbooks" && (
          <div className="scroll min-h-0 flex-1 overflow-y-auto">
            <PlaybookLauncher onLaunch={onPlaybookLaunch} />
          </div>
        )}
        {section === "procedures" && (
          <div className="scroll flex min-h-0 flex-1 flex-col overflow-hidden">
            <ProceduresPanel />
          </div>
        )}
      </div>
    </div>
  );
}

export function SettingsDrawer({
  s,
  tab,
  setTab,
  onClose,
  link,
  state,
  refresh,
  used,
  onPlaybookLaunch,
}: {
  s: Settings;
  tab: SettingsTab;
  setTab: (t: SettingsTab) => void;
  onClose: () => void;
  link: Link;
  state: DaemonState | null;
  refresh: () => void;
  /** Tool/connector ids used this session (library active dots). */
  used?: Set<string>;
  /** Host session wiring: starts a fresh run with the compiled brief. */
  onPlaybookLaunch?: (launch: PlaybookLaunch) => Promise<PlaybookLaunchOutcome>;
}) {
  const [fullPage, setFullPage] = useState(false);
  const [toolsSection, setToolsSection] = useState<ToolsSection>("catalog");
  const toolsFull = tab === "tools" && fullPage;

  /* Smooth enter/exit: mount transparent, fade in next frame, fade out before unmount. */
  const [entered, setEntered] = useState(false);
  const [closing, setClosing] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(() => {
    const id = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(id);
  }, []);
  useEffect(() => {
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, []);
  const requestClose = useCallback(() => {
    if (closing) return;
    setClosing(true);
    timer.current = window.setTimeout(onClose, 180);
  }, [closing, onClose]);
  const shown = entered && !closing;

  // Esc steps back one layer: full-page → drawer → closed.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) {
        t.blur();
        return;
      }
      if (toolsFull) setFullPage(false);
      else requestClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toolsFull, requestClose]);

  if (toolsFull) {
    return (
      <div
        className={`fixed inset-0 z-50 flex flex-col bg-[#070a10]/95 backdrop-blur-[3px] transition-opacity duration-200 ease-out ${shown ? "opacity-100" : "opacity-0"}`}
        role="dialog"
        aria-modal="true"
        aria-label="Tools, Connectors and Skills"
      >
        <header className="mx-auto flex h-16 w-full max-w-6xl flex-none items-center gap-3 px-5">
          <button onClick={() => setFullPage(false)} className="neo-btn h-9 gap-1.5 rounded-full px-3.5 text-[12.5px]" title="Back to Settings (Esc)">
            <ArrowLeft size={14} /> Back
          </button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[15px] font-semibold tracking-tight text-white/90">Tools, Connectors &amp; Skills</div>
          </div>
          <button onClick={requestClose} className="neo-btn h-9 w-9 rounded-full" aria-label="Close settings">
            <X size={16} />
          </button>
        </header>
        <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col px-5 pb-6">
          <ToolsTab s={s} used={used ?? new Set()} fullPage onFullPage={setFullPage} section={toolsSection} setSection={setToolsSection} onPlaybookLaunch={onPlaybookLaunch} />
        </div>
      </div>
    );
  }

  return (
    <div
      className={`fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[3px] transition-opacity duration-200 ease-out ${shown ? "opacity-100" : "opacity-0"}`}
      onMouseDown={(e) => e.target === e.currentTarget && requestClose()}
    >
      <aside
        className={`glass m-3 flex ${tab === "tools" ? "w-[680px]" : "w-[620px]"} max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-[26px] !bg-[#0a0d13]/80 transition-all duration-200 ease-out ${shown ? "translate-x-0 opacity-100" : "translate-x-6 opacity-0"}`}
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
      >
        <nav className="flex w-[168px] flex-none flex-col gap-1 border-r border-white/[0.06] bg-white/[0.015] p-3 max-sm:w-[60px]" aria-label="Settings sections">
          <h2 className="px-2.5 pb-3 pt-1.5 text-[15px] font-semibold tracking-tight text-white/90 max-sm:hidden">Settings</h2>
          <div className="flex flex-col gap-1" role="tablist" aria-orientation="vertical">
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                aria-selected={t.id === tab}
                onClick={() => setTab(t.id)}
                className={`flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[13px] transition-colors max-sm:justify-center ${
                  t.id === tab ? "bg-white/[0.08] font-medium text-white" : "text-white/55 hover:bg-white/[0.04] hover:text-white/85"
                }`}
              >
                <t.icon size={15} className="flex-none" />
                <span className="truncate max-sm:hidden">{t.label}</span>
              </button>
            ))}
          </div>
          <span className="flex-1" />
          <button onClick={requestClose} className="neo-btn h-8 w-8 self-start rounded-full max-sm:self-center" aria-label="Close">
            <X size={15} />
          </button>
        </nav>
        <div className="flex min-w-0 flex-1 flex-col">
          {tab === "tools" ? (
            <div className="flex min-h-0 flex-1 flex-col px-6 pb-6 pt-5">
              <ToolsTab s={s} used={used ?? new Set()} fullPage={false} onFullPage={setFullPage} section={toolsSection} setSection={setToolsSection} onPlaybookLaunch={onPlaybookLaunch} />
            </div>
          ) : (
            <div className="scroll min-h-0 flex-1 overflow-y-auto px-6 pb-8 pt-5">
              {tab === "model" && <ModelTab s={s} />}
              {tab === "compute" && <ComputeTab s={s} link={link} state={state} refresh={refresh} />}
              {tab === "account" && <AccountTab link={link} state={state} />}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
