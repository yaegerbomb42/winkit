"use client";

/**
 * Right-pane lenses (VM|Browser|Files|Builds|Output): the surface
 * follows the agent's current trajectory step unless the user pins a lens.
 * Every lens reads a real contract (docs/workspace-contracts.md §1/§5):
 * /computer/state, /browser/status, /workspace/files, preview-port poll +
 * trajectory terminal entries, /deliverables. Off/denied/unreachable states
 * render as honest empty cards — never a fabricated live view.
 */

import { Download, File, FileCode2, FileImage, FileOutput, FileText, FolderOpen, Globe, Hammer, Monitor, Pin, PinOff, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  computerAction,
  fetchBrowserStatus,
  fetchComputerSetup,
  fetchComputerState,
  fetchDeliverableBlob,
  fetchDeliverables,
  fetchWorkspaceFileBlob,
  fetchWorkspaceFiles,
  type BrowserStatusView,
  type ComputerStateView,
  type DeliverableItem,
  type LensFetch,
  type WorkspaceFile,
} from "@/lib/daemon";
import { computerChoices, deriveComputerLens, loadComputerChoice, saveComputerChoice, screenPath, setupCard, setupSteps, takeoverBanner, twoComputers, type ComputerChoiceId } from "@/lib/computerLens";
import { daemonBase, fetchHitl, resumeAgent, takeOverVm } from "@/lib/daemon";
import { latencyChip, pointerPct, pruneRipples, stageMode, type LatencySample, type Ripple } from "@/lib/screenStage";
import {
  LENS_IDS,
  LENS_LABELS,
  LENS_PIN_KEY,
  deriveLens,
  formatLensNote,
  lensActivity,
  lensBadges,
  lensNoteTime,
  parseLensPin,
  recentBuildEntries,
  serializeLensPin,
  shouldAutoSwitch,
  type LensId,
  type LensNote,
} from "@/lib/lens";
import { isEditableTarget, lensStep } from "@/lib/shortcuts";
import type { Entry } from "@/lib/agent";
import type { DaemonState } from "@/lib/daemon";
import { getSettings, type Settings } from "@/lib/settings";
import type { PreviewPort } from "@/lib/preview";
import { fmtBytes } from "./ui";

const LENS_ICONS: Record<LensId, typeof Monitor> = {
  computer: Monitor,
  browser: Globe,
  files: FolderOpen,
  builds: Hammer,
  output: FileOutput,
};

const FILE_ICONS = { image: FileImage, markdown: FileText, text: FileText, code: FileCode2, other: File } as const;

const fmtWhen = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};

const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`;

/** Honest unavailable copy per HTTP status; null when the fetch succeeded. */
function fetchOffCopy(status: number, surface: string): { title: string; body: string } | null {
  if (status === 0) return { title: "Daemon unreachable", body: `The ${surface} lens needs a paired daemon. Connect compute and it will check again automatically.` };
  if (status === 401) return { title: "Sign in to view", body: `The daemon needs a session before it reports ${surface} status.` };
  if (status === 403) return { title: "Not available for this account", body: `This daemon restricts the ${surface} to admin sessions.` };
  if (status === 404) return { title: "Not on this daemon yet", body: `This daemon does not mount the ${surface} route. Update the daemon to light this lens up.` };
  return null;
}

function OffState({ title, body }: { title: string; body: string }) {
  return (
    <div className="rounded-[10px] border border-dashed border-white/[0.12] bg-white/[0.015] px-3 py-3.5">
      <div className="text-[12px] font-medium text-white/75">{title}</div>
      <div className="mt-1 text-[11.5px] leading-relaxed text-white/45">{body}</div>
    </div>
  );
}

function Row({ k, v, amber }: { k: string; v: string; amber?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-white/[0.05] py-1.5 last:border-0">
      <span className="flex-none font-mono text-[10px] uppercase tracking-wide text-white/35">{k}</span>
      <span className={`min-w-0 truncate text-right font-mono text-[11px] tabular-nums ${amber ? "text-amber-200/90" : "text-white/75"}`} title={v}>
        {v}
      </span>
    </div>
  );
}

function ErrLine({ msg }: { msg: string }) {
  return <div className="mb-2 rounded-lg border border-red-300/20 bg-red-400/[0.07] px-2.5 py-1.5 font-mono text-[11px] text-red-200/90">{msg}</div>;
}

function triggerDownload(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function LensPane({
  entries,
  running,
  state,
  settings,
}: {
  entries: Entry[];
  running: boolean;
  state: DaemonState | null;
  settings: Settings;
}) {
  const [lens, setLens] = useState<LensId>("computer");
  const [pinned, setPinned] = useState(false);
  const [notes, setNotes] = useState<LensNote[]>([]);
  const [computer, setComputer] = useState<LensFetch<ComputerStateView> | null>(null);
  const [browser, setBrowser] = useState<LensFetch<BrowserStatusView> | null>(null);
  const [deliverables, setDeliverables] = useState<LensFetch<{ deliverables: DeliverableItem[] }> | null>(null);
  const [delivError, setDelivError] = useState("");
  const [files, setFiles] = useState<WorkspaceFile[] | null>(null);
  const [filesError, setFilesError] = useState("");
  const [ports, setPorts] = useState<PreviewPort[]>([]);
  const [portsNote, setPortsNote] = useState("");
  const [busyKey, setBusyKey] = useState("");
  const [setup, setSetup] = useState<unknown>(null);
  const [humanControl, setHumanControl] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  const [ctlError, setCtlError] = useState("");
  const [latencyChipState, setLatencyChipState] = useState<ReturnType<typeof latencyChip>>(null);
  const latencyRef = useRef<LatencySample[]>([]);

  const lensRef = useRef(lens);
  const pinnedRef = useRef(pinned);
  useEffect(() => {
    lensRef.current = lens;
    pinnedRef.current = pinned;
  }, [lens, pinned]);
  const workspaceId = getSettings().workspaceId || "default";
  const vmRunning = state?.vm === "running";

  const pushNote = useCallback((next: LensId, text: string) => {
    setNotes((cur) => [{ at: Date.now(), lens: next, text }, ...cur].slice(0, 5));
    window.dispatchEvent(new CustomEvent("winkit:lens", { detail: { lens: next, reason: text } }));
  }, []);

  /* ── restore pin (deferred a tick, like Workspace layout restore) ── */
  useEffect(() => {
    const load = setTimeout(() => {
      let raw: string | null = null;
      try {
        raw = localStorage.getItem(LENS_PIN_KEY);
      } catch (e) {
        raw = null;
        void e;
      }
      const pin = parseLensPin(raw);
      setLens(pin.lens);
      setPinned(pin.pinned);
    }, 0);
    return () => clearTimeout(load);
  }, []);

  const persistPin = useCallback((nextLens: LensId, nextPinned: boolean) => {
    try {
      localStorage.setItem(LENS_PIN_KEY, serializeLensPin({ lens: nextLens, pinned: nextPinned }));
    } catch (e) {
      void e;
    }
  }, []);

  /* ── auto-switch: follow the agent's surface unless pinned ── */
  const derived = useMemo(() => deriveLens(entries), [entries]);
  useEffect(() => {
    if (!derived) return;
    const target = derived;
    const t = setTimeout(() => {
      if (shouldAutoSwitch(lensRef.current, pinnedRef.current, target)) {
        setLens(target.lens);
        pushNote(target.lens, target.reason);
      }
    }, 0);
    return () => clearTimeout(t);
  }, [derived, pushNote]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key !== "[" && e.key !== "]") return;
      if (isEditableTarget(e.target as HTMLElement | null)) return;
      e.preventDefault();
      const next = lensStep(LENS_IDS, lensRef.current, e.key === "]" ? 1 : -1);
      setLens(next);
      pushNote(next, "you opened this lens ([ ]) ");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pushNote]);

  const selectLens = (id: LensId) => {
    if (id === lens) return;
    setLens(id);
    pushNote(id, "you opened this lens");
  };

  const togglePin = () => {
    const next = !pinned;
    setPinned(next);
    persistPin(lens, next);
    pushNote(lens, next ? "pinned — auto-switch off" : "pin released — auto-switch on");
  };

  /* ── contract polls (10s; ports 6s while the VM runs) ── */
  const loadAll = useCallback(async () => {
    let storedChoice: ComputerChoiceId | null = null;
    try { storedChoice = loadComputerChoice(localStorage); } catch (e) { void e; }
    const t0 = performance.now();
    const computerP = fetchComputerState(settings).then((c) => {
      latencyRef.current = [...latencyRef.current, { ms: performance.now() - t0, at: Date.now() }].slice(-5);
      setLatencyChipState(latencyChip(latencyRef.current, Date.now()));
      return c;
    });
    const [c, b, d, su] = await Promise.all([computerP, fetchBrowserStatus(settings), fetchDeliverables(settings), fetchComputerSetup(settings, storedChoice)]);
    setComputer(c);
    setSetup(su.data?.setup ?? c.data?.setup ?? null);
    try { setHumanControl((await fetchHitl(settings)).locked === true); } catch (e) { void e; }
    setBrowser(b);
    setDeliverables(d);
    try {
      const r = await fetchWorkspaceFiles(settings);
      setFiles(r.files);
      setFilesError("");
    } catch (e) {
      setFiles([]);
      setFilesError((e as Error).message);
    }
  }, [settings]);

  useEffect(() => {
    const kick = setTimeout(() => void loadAll(), 0);
    const t = setInterval(() => void loadAll(), 10_000);
    return () => {
      clearTimeout(kick);
      clearInterval(t);
    };
  }, [loadAll]);

  const shownPorts = vmRunning ? ports : [];
  useEffect(() => {
    if (!vmRunning) return;
    let alive = true;
    const poll = async () => {
      try {
        const r = await fetch(`/api/preview/ports?workspaceId=${encodeURIComponent(workspaceId)}`, { credentials: "same-origin", cache: "no-store" });
        const j = (await r.json().catch(() => ({}))) as { ports?: PreviewPort[]; unavailable?: string; error?: string };
        if (!alive) return;
        if (!r.ok) {
          setPortsNote(j.error || `port detection failed (${r.status})`);
          return;
        }
        setPortsNote(j.unavailable || "");
        setPorts(j.ports ?? []);
      } catch (e) {
        if (alive) {
          setPortsNote("port detection unreachable");
          void e;
        }
      }
    };
    void poll();
    const t = setInterval(poll, 6_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [vmRunning, workspaceId]);

  const downloadFile = async (f: WorkspaceFile) => {
    setBusyKey(f.path);
    try {
      triggerDownload(await fetchWorkspaceFileBlob(settings, f.path), f.name);
    } catch (e) {
      setFilesError((e as Error).message);
    } finally {
      setBusyKey("");
    }
  };

  const downloadDeliverable = async (d: DeliverableItem) => {
    setBusyKey(d.id);
    setDelivError("");
    try {
      triggerDownload(await fetchDeliverableBlob(settings, d), d.fileName);
    } catch (e) {
      setDelivError((e as Error).message);
    } finally {
      setBusyKey("");
    }
  };

  const actComputer = async (action: "ensure" | "kill" | "pause" | "resume") => {
    setBusyKey(action); setCtlError("");
    const r = await computerAction(settings, action, computer?.data?.session?.id);
    if (r.error) setCtlError(r.error);
    setBusyKey("");
    void loadAll();
  };
  const takeControl = async () => {
    setBusyKey("takeover"); setCtlError("");
    try { await takeOverVm(settings); } catch (e) { setCtlError((e as Error).message); }
    setBusyKey("");
    void loadAll();
  };
  const handBack = async () => {
    setBusyKey("handback"); setCtlError("");
    try { await resumeAgent(settings, "handed back from lens"); } catch (e) { setCtlError((e as Error).message); }
    setBusyKey("");
    void loadAll();
  };

  const pickComputer = useCallback((id: ComputerChoiceId) => {
    try { saveComputerChoice(localStorage, id); } catch (e) { void e; }
    void loadAll();
  }, [loadAll]);

  const badges = lensBadges({ files: files?.length, ports: shownPorts.length, deliverables: deliverables?.data?.deliverables.length });
  const activity = useMemo(() => lensActivity(entries), [entries]);
  const builds = useMemo(() => recentBuildEntries(entries), [entries]);
  const latestNote = notes[0];

  return (
    <section className="flex h-full min-h-0 flex-col overflow-hidden rounded-[10px] border border-white/[0.08] bg-[#0a0a09]" aria-label="Lens pane">
      <header className="flex flex-none items-center gap-1 border-b border-white/[0.07] px-1.5 py-1.5">
        <div role="tablist" aria-label="Right pane lenses" className="scroll flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
          {LENS_IDS.map((id) => {
            const Icon = LENS_ICONS[id];
            const active = lens === id;
            const badge = badges[id];
            return (
              <button
                key={id}
                role="tab"
                aria-selected={active}
                data-on={active}
                onClick={() => selectLens(id)}
                title={`${LENS_LABELS[id]}${activity[id] ? ` · ${activity[id]} step${activity[id] === 1 ? "" : "s"} in trajectory` : ""}`}
                className={`flex h-8 flex-none items-center gap-1.5 rounded-[8px] px-2.5 text-[12px] font-medium transition ${
                  active ? "bg-[#ffc43d] text-[#0a0a09]" : "text-white/55 hover:bg-white/[0.05] hover:text-white"
                }`}
              >
                <Icon size={13} />
                <span>{LENS_LABELS[id]}</span>
                {badge ? (
                  <span className={`rounded-full px-1.5 py-px font-mono text-[10px] tabular-nums ${active ? "bg-black/20 text-[#0a0a09]" : "bg-white/[0.09] text-white/65"}`}>
                    {badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
        <button
          onClick={togglePin}
          aria-pressed={pinned}
          title={pinned ? "Pinned: auto-switch is off. Click to release." : "Pin this lens: hold it while the agent works"}
          aria-label={pinned ? "Unpin lens" : "Pin lens"}
          className={`flex h-8 w-8 flex-none items-center justify-center rounded-[8px] transition ${
            pinned ? "bg-[#ffc43d] text-[#0a0a09]" : "text-white/45 hover:bg-white/[0.05] hover:text-white"
          }`}
        >
          {pinned ? <PinOff size={13} /> : <Pin size={13} />}
        </button>
        <button
          onClick={() => void loadAll()}
          title="Refresh lenses"
          aria-label="Refresh lenses"
          className="flex h-8 w-8 flex-none items-center justify-center rounded-[8px] text-white/45 transition hover:bg-white/[0.05] hover:text-white"
        >
          <RefreshCw size={13} />
        </button>
      </header>

      <div className="scroll min-h-0 flex-1 overflow-y-auto px-3 py-2.5">
        {lens === "computer" && (
          <ComputerLens data={computer} setup={setup} humanControl={humanControl} busyKey={busyKey} ctlError={ctlError}
            screenSrc={(() => { const sp = screenPath(computer?.data?.session); return sp ? `${daemonBase(settings)}${sp}` : null; })()}
            latency={latencyChipState} onTakeControl={() => void takeControl()}
            onAction={(a) => void actComputer(a)} onHandBack={() => void handBack()} onPickComputer={pickComputer} />
        )}
        {lens === "browser" && <BrowserLens data={browser} onHandBack={() => void handBack()} busy={busyKey === "handback"} />}
        {lens === "files" && (
          <>
            {filesError && <ErrLine msg={filesError} />}
            {files === null ? (
              <div className="px-2 py-6 text-center font-mono text-[11px] text-white/35">Loading files…</div>
            ) : files.length === 0 ? (
              <OffState title="No files yet" body="Files the agent creates in /workspace appear here first. Nothing is shown until the daemon lists real files." />
            ) : (
              <ul>
                {files.slice(0, 40).map((f) => {
                  const Icon = FILE_ICONS[f.kind];
                  return (
                    <li key={f.path} className="flex items-center gap-2 rounded-[8px] px-1.5 py-1.5 hover:bg-white/[0.03]">
                      <Icon size={14} className="flex-none text-white/40" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-mono text-[12px] text-white/85" title={f.path}>{f.name}</div>
                        <div className="truncate font-mono text-[10.5px] text-white/35">
                          {f.path.includes("/") ? `${f.path.slice(0, f.path.lastIndexOf("/"))} · ` : ""}
                          {fmtBytes(f.size)} · {fmtWhen(f.modifiedAt)}
                        </div>
                      </div>
                      <button
                        onClick={() => void downloadFile(f)}
                        disabled={busyKey === f.path}
                        aria-label={`Download ${f.name}`}
                        className="neo-btn flex h-7 flex-none items-center gap-1 rounded-[8px] px-2 font-mono text-[10.5px] disabled:opacity-30"
                      >
                        <Download size={11} />
                        {busyKey === f.path ? "…" : "Get"}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {files && files.length > 40 && (
              <div className="px-2 pt-2 font-mono text-[10.5px] text-white/35">Showing newest 40 — open Files in the agent log for the full list.</div>
            )}
          </>
        )}
        {lens === "builds" && (
          <>
            {!vmRunning ? (
              <OffState title="VM is off" body="Dev-server ports are detected inside the running VM. Recent terminal output below still shows the trajectory." />
            ) : portsNote ? (
              <div className="mb-2 font-mono text-[11px] text-amber-200/75">{portsNote}</div>
            ) : shownPorts.length === 0 ? (
              <OffState title="No dev server detected yet" body="Start one in the VM (e.g. npm run dev) and its port appears here — the same poll behind Live Preview." />
            ) : (
              <div className="mb-2.5">
                {shownPorts.map((p) => (
                  <Row key={p.port} k={`port ${p.port}`} v={p.known ? p.label : "listening"} />
                ))}
              </div>
            )}
            <div className="mt-2 font-mono text-[10px] uppercase tracking-wide text-white/35">Recent terminal / build steps</div>
            {builds.length === 0 ? (
              <div className="px-1 py-2 font-mono text-[11px] text-white/35">No shell or build steps in this session yet.</div>
            ) : (
              <ul className="mt-1 space-y-1">
                {builds.map((e, i) => (
                  <li key={i} className={`truncate font-mono text-[11px] leading-relaxed ${e.err ? "text-red-200/85" : "text-white/60"}`} title={e.text ?? ""}>
                    <span className="text-white/30">{e.tag ? `${e.tag} ` : ""}</span>
                    {(e.text ?? "").trim() || "(no output text)"}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {lens === "output" && (
          <>
            {delivError && <ErrLine msg={delivError} />}
            {!deliverables ? (
              <div className="px-2 py-6 text-center font-mono text-[11px] text-white/35">Checking deliverables…</div>
            ) : fetchOffCopy(deliverables.status, "deliverables") ? (
              <OffState {...(fetchOffCopy(deliverables.status, "deliverables") as { title: string; body: string })} />
            ) : (deliverables.data?.deliverables.length ?? 0) === 0 ? (
              <OffState title="No deliverables yet" body="Generated briefs, docs, decks and sheets land here with download links, tied to the run that produced them." />
            ) : (
              <ul>
                {(deliverables.data?.deliverables ?? []).slice(0, 30).map((d) => (
                  <li key={d.id} className="flex items-center gap-2 rounded-[8px] px-1.5 py-1.5 hover:bg-white/[0.03]">
                    <FileOutput size={14} className="flex-none text-white/40" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[12px] text-white/85" title={d.title || d.fileName}>{d.title || d.fileName}</div>
                      <div className="truncate font-mono text-[10.5px] text-white/35">
                        {d.kind} · {fmtBytes(d.bytes)} · {fmtWhen(d.createdAt)}
                      </div>
                    </div>
                    <button
                      onClick={() => void downloadDeliverable(d)}
                      disabled={busyKey === d.id}
                      aria-label={`Download ${d.fileName}`}
                      className="neo-btn flex h-7 flex-none items-center gap-1 rounded-[8px] px-2 font-mono text-[10.5px] disabled:opacity-30"
                    >
                      <Download size={11} />
                      {busyKey === d.id ? "…" : "Get"}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>

      {showNotes && notes.length > 0 && (
        <ul className="flex-none border-t border-white/[0.07] px-2.5 py-1.5 font-mono text-[10.5px] text-white/40">
          {notes.map((n, i) => (
            <li key={i} className="truncate py-px">{formatLensNote(n)} · {lensNoteTime(n.at)}</li>
          ))}
        </ul>
      )}
      <footer className="flex flex-none items-center gap-1.5 truncate border-t border-white/[0.07] px-2.5 py-1.5 font-mono text-[10.5px] text-white/40" aria-live="polite">
        <i className={`dot ${pinned ? "text-[#ffc43d]" : running ? "dot-live text-[#ffc43d]" : "text-white/25"}`} />
        <span className="truncate" title={latestNote ? formatLensNote(latestNote) : undefined}>
          {latestNote
            ? `${pinned ? "Pinned · " : ""}${formatLensNote(latestNote)} · ${lensNoteTime(latestNote.at)}`
            : pinned
              ? `Pinned to ${LENS_LABELS[lens]} — auto-switch off`
              : derived
                ? `Following the agent · ${derived.reason}`
                : "Following the agent — start a task and this pane follows its surface"}
        </span>
        {notes.length > 1 && (
          <button onClick={() => setShowNotes(!showNotes)} className="flex-none text-white/45 hover:text-white" aria-expanded={showNotes}>
            {showNotes ? "hide" : `history ${notes.length}`}
          </button>
        )}
      </footer>
    </section>
  );
}

function TakeoverBanner({ surface, onHandBack, busy }: { surface: string; onHandBack: () => void; busy: boolean }) {
  const b = takeoverBanner(true, surface);
  if (!b) return null;
  return (
    <div className="mb-2.5 rounded-[10px] border border-[#ffc43d]/40 bg-[#ffc43d]/[0.08] px-3 py-2.5" role="alert">
      <div className="text-[12px] font-semibold text-[#ffc43d]">{b.title} — capture paused</div>
      <div className="mt-0.5 text-[11.5px] leading-relaxed text-white/60">{b.body}</div>
      <button onClick={onHandBack} disabled={busy} className="mt-2 h-8 rounded-[8px] bg-[#ffc43d] px-3 text-[12px] font-semibold text-[#0a0a09] disabled:opacity-40">
        {busy ? "Handing back…" : "Hand back to agent"}
      </button>
    </div>
  );
}

function YourComputerCard({ setup, access, enabled, sessionState, onPickComputer }: {
  setup: unknown; access?: string; enabled?: boolean; sessionState?: string;
  onPickComputer?: (id: ComputerChoiceId) => void;
}) {
  const card = setupCard(setup as Parameters<typeof setupCard>[0]);
  const choices = computerChoices({ access, enabled, sessionState, setup: setup as Parameters<typeof setupCard>[0] });
  const steps = setupSteps(setup as Parameters<typeof setupCard>[0]);
  const model = twoComputers(setup as Parameters<typeof twoComputers>[0]);
  const [picked, setPicked] = useState<"server" | "local">(access === "denied" || enabled === false ? "local" : "server");
  const [pickedId, setPickedId] = useState<ComputerChoiceId | null>(null);
  const [copied, setCopied] = useState(false);
  const copyCommand = (command: string) => {
    void navigator.clipboard?.writeText(command);
    setCopied(true);
  };

  /* Admin: both computers exist and stay available (#919). Selected is the
     preference, active is where work runs now — badged distinctly, and the
     daemon's choiceNote carries the fallback honesty verbatim. */
  if (model) {
    const selectedId = pickedId ?? model.selected;
    const detail = model.cards.find((c) => c.id === selectedId) ?? model.cards[0];
    return (
      <div className="mt-2.5 min-w-0 rounded-[10px] border border-white/[0.1] bg-white/[0.02] px-3 py-3">
        <div className="text-[12.5px] font-medium text-white/90">Where should the agent work?</div>
        {model.choiceNote && (
          <div className="mt-0.5 text-[11px] leading-relaxed text-white/45" aria-live="polite">{model.choiceNote}</div>
        )}
        <div className="mt-2.5 grid gap-1.5" role="radiogroup" aria-label="Where the agent works">
          {model.cards.map((c) => {
            const isSelected = c.id === selectedId;
            return (
              <button key={c.id} type="button" role="radio" aria-checked={isSelected}
                onClick={() => { setPickedId(c.id); setCopied(false); onPickComputer?.(c.id); }}
                className={`min-w-0 rounded-[10px] border px-3 py-2.5 text-left motion-safe:transition ${isSelected ? "border-[#ffc43d]/50 bg-[#ffc43d]/[0.06]" : "border-white/[0.08] hover:border-white/[0.16]"}`}>
                <span className="flex flex-wrap items-center gap-1.5">
                  <i className={`h-2 w-2 flex-none rounded-full ${isSelected ? "bg-[#ffc43d]" : "bg-white/20"}`} />
                  <span className="text-[12px] font-medium text-white/90">{c.title}</span>
                  {isSelected && (
                    <span className="rounded-full border border-[#ffc43d]/50 px-1.5 py-px font-mono text-[9px] text-[#ffc43d]">Selected</span>
                  )}
                  {c.active && (
                    <span className="rounded-full border border-white/25 px-1.5 py-px font-mono text-[9px] text-white/70">Work runs here</span>
                  )}
                  {isSelected && !c.active && (
                    <span className="rounded-full border border-white/15 px-1.5 py-px font-mono text-[9px] text-white/45">Not online yet</span>
                  )}
                  <span className="ml-auto font-mono text-[9.5px] text-white/40">{c.state}</span>
                </span>
                {c.headline && <span className="mt-1 block pl-4 text-[11px] leading-relaxed text-white/50">{c.headline}</span>}
                {c.recommendedFor && <span className="mt-0.5 block pl-4 text-[10.5px] leading-relaxed text-white/40">{c.recommendedFor}</span>}
              </button>
            );
          })}
        </div>
        <div className="mt-2.5">
          {detail.steps.map((step, i) => (
            <div key={i} className="flex gap-2 py-0.5 text-[11.5px] leading-relaxed text-white/60">
              <span className="flex h-4 w-4 flex-none items-center justify-center rounded-full bg-[#ffc43d]/15 font-mono text-[9px] text-[#ffc43d]">{i + 1}</span>
              <span>{step}</span>
            </div>
          ))}
          {detail.command ? (
            <>
              <pre className="scroll mt-2 overflow-x-auto rounded-[8px] bg-black/40 px-2.5 py-2 font-mono text-[10.5px] text-white/75">{detail.command}</pre>
              <button onClick={() => copyCommand(detail.command ?? "")}
                className="mt-2 h-9 w-full rounded-[8px] bg-[#ffc43d] px-3 text-[12.5px] font-semibold text-[#0a0a09]">
                {copied ? "Copied — paste it in your terminal" : "Copy command — one click"}
              </button>
            </>
          ) : detail.id === "vps-persistent" ? (
            <div className="mt-1 text-[11px] leading-relaxed text-white/45">
              Nothing to install. Use Start VM above — the live screen appears in this lens, and you can take over any time.
            </div>
          ) : (
            <div className="mt-1 text-[11px] leading-relaxed text-white/40">No one-command install for this system yet — the steps above are the honest path.</div>
          )}
          {[...detail.permissions, ...detail.limits].map((n, i) => (
            <div key={i} className="pt-1 text-[10.5px] leading-relaxed text-white/40">{n}</div>
          ))}
          {detail.honestLabel && (
            <div className="pt-1 text-[10.5px] leading-relaxed text-white/35">{detail.honestLabel}</div>
          )}
        </div>
      </div>
    );
  }

  /* Non-admin: exactly one local choice — no selector, just the setup. */
  const setupObj = setup && typeof setup === "object" ? (setup as { choices?: unknown[] }) : null;
  if (card && Array.isArray(setupObj?.choices) && setupObj.choices.length === 1) {
    return (
      <div className="mt-2.5 min-w-0 rounded-[10px] border border-white/[0.1] bg-white/[0.02] px-3 py-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[12.5px] font-medium text-white/90">On this computer</span>
          <span className="ml-auto font-mono text-[9.5px] text-white/40">{card.state}</span>
        </div>
        <div className="mt-0.5 text-[11px] leading-relaxed text-white/45">{card.headline}</div>
        <div className="mt-2">
          {steps.map((step, i) => (
            <div key={i} className="flex gap-2 py-0.5 text-[11.5px] leading-relaxed text-white/60">
              <span className="flex h-4 w-4 flex-none items-center justify-center rounded-full bg-[#ffc43d]/15 font-mono text-[9px] text-[#ffc43d]">{i + 1}</span>
              <span>{step}</span>
            </div>
          ))}
          {card.command ? (
            <>
              <pre className="scroll mt-2 overflow-x-auto rounded-[8px] bg-black/40 px-2.5 py-2 font-mono text-[10.5px] text-white/75">{card.command}</pre>
              <button onClick={() => copyCommand(card.command ?? "")}
                className="mt-2 h-9 w-full rounded-[8px] bg-[#ffc43d] px-3 text-[12.5px] font-semibold text-[#0a0a09]">
                {copied ? "Copied — paste it in your terminal" : "Copy command — one click"}
              </button>
            </>
          ) : (
            <div className="mt-1 text-[11px] leading-relaxed text-white/40">No one-command install for this system yet — the steps above are the honest path.</div>
          )}
          {card.notes.map((n, i) => (
            <div key={i} className="pt-1 text-[10.5px] leading-relaxed text-white/40">{n}</div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="mt-2.5 rounded-[10px] border border-white/[0.1] bg-white/[0.02] px-3 py-3">
      <div className="text-[12.5px] font-medium text-white/90">Where should the agent work?</div>
      <div className="mt-0.5 text-[11px] leading-relaxed text-white/45">Pick where it runs — the VM, or Your computer. You can switch any time; both can exist.</div>
      <div className="mt-2.5 grid gap-1.5" role="radiogroup" aria-label="Where the agent works">
        {choices.map((c) => (
          <button key={c.id} type="button" role="radio" aria-checked={picked === c.id}
            onClick={() => setPicked(c.id)}
            className={`rounded-[10px] border px-3 py-2.5 text-left motion-safe:transition ${picked === c.id ? "border-[#ffc43d]/50 bg-[#ffc43d]/[0.06]" : "border-white/[0.08] hover:border-white/[0.16]"}`}>
            <span className="flex items-center gap-2">
              <i className={`h-2 w-2 flex-none rounded-full ${picked === c.id ? "bg-[#ffc43d]" : "bg-white/20"}`} />
              <span className="text-[12px] font-medium text-white/90">{c.title}</span>
              <span className="ml-auto font-mono text-[9.5px] text-white/40">{c.state}</span>
            </span>
            <span className="mt-1 block pl-4 text-[11px] leading-relaxed text-white/50">{c.blurb}</span>
          </button>
        ))}
      </div>
      {picked === "local" && (
        <div className="mt-2.5">
          {steps.map((step, i) => (
            <div key={i} className="flex gap-2 py-0.5 text-[11.5px] leading-relaxed text-white/60">
              <span className="flex h-4 w-4 flex-none items-center justify-center rounded-full bg-[#ffc43d]/15 font-mono text-[9px] text-[#ffc43d]">{i + 1}</span>
              <span>{step}</span>
            </div>
          ))}
          {card?.command ? (
            <>
              <pre className="scroll mt-2 overflow-x-auto rounded-[8px] bg-black/40 px-2.5 py-2 font-mono text-[10.5px] text-white/75">{card.command}</pre>
              <button onClick={() => copyCommand(card?.command ?? "")}
                className="mt-2 h-9 w-full rounded-[8px] bg-[#ffc43d] px-3 text-[12.5px] font-semibold text-[#0a0a09]">
                {copied ? "Copied — paste it in your terminal" : "Copy command — one click"}
              </button>
            </>
          ) : (
            <div className="mt-1 text-[11px] leading-relaxed text-white/40">This daemon does not offer local setup yet — the VM above is the honest option for now.</div>
          )}
          {card?.notes.map((n, i) => (
            <div key={i} className="pt-1 text-[10.5px] leading-relaxed text-white/40">{n}</div>
          ))}
        </div>
      )}
      {picked === "server" && (
        <div className="mt-2 text-[11px] leading-relaxed text-white/45">
          {choices[0].available
            ? "Use Start VM above — the live screen appears in this lens, and you can take over any time."
            : `Not available to you here (${choices[0].state}). Your own computer is one command away.`}
        </div>
      )}
    </div>
  );
}

function ComputerLens({ data, setup, humanControl, busyKey, ctlError, screenSrc, latency, onAction, onTakeControl, onHandBack, onPickComputer }: {
  data: LensFetch<ComputerStateView> | null; setup: unknown; humanControl: boolean;
  busyKey: string; ctlError: string; screenSrc: string | null; latency: ReturnType<typeof latencyChip>;
  onAction: (a: "ensure" | "kill" | "pause" | "resume") => void; onTakeControl: () => void; onHandBack: () => void;
  onPickComputer?: (id: ComputerChoiceId) => void;
}) {
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [ripples, setRipples] = useState<Ripple[]>([]);
  const frameLoaded = loadedSrc !== null && loadedSrc === screenSrc;
  const stage = stageMode({ hasScreen: !!screenSrc, frameLoaded, humanControl });
  const chip = latency;
  if (!data) return <div className="px-2 py-6 text-center font-mono text-[11px] text-white/35">Checking VM…</div>;
  const off = fetchOffCopy(data.status, "VM");
  if (off) return <><OffState {...off} /><YourComputerCard setup={setup} enabled={false} onPickComputer={onPickComputer} /></>;
  const d = data.data;
  if (!d) return <OffState title="No VM state" body="The daemon answered without a state body." />;
  const view = deriveComputerLens({ status: data.status, enabled: d.enabled, access: d.access, session: d.session, humanControl });
  const session = d.session ?? null;
  const btn = "h-8 rounded-[8px] px-3 text-[12px] font-medium disabled:opacity-40";
  return (
    <div>
      {humanControl && <TakeoverBanner surface="computer" onHandBack={onHandBack} busy={busyKey === "handback"} />}
      {ctlError && <ErrLine msg={ctlError} />}
      <div className="flex items-center gap-2">
        <i className={`dot ${view.state === "on" ? "dot-live text-[#ffc43d]" : view.state === "paused-by-human" ? "text-[#ffc43d]" : "text-white/25"}`} />
        <span className="text-[12.5px] font-medium text-white/85">{view.label}</span>
      </div>
      <div className="mt-1 text-[11.5px] leading-relaxed text-white/45">{view.detail}</div>
      {screenSrc && view.state !== "paused" && (
        <div className={`relative mt-2.5 overflow-hidden rounded-[10px] border bg-black ${stage.mode === "controlling" ? "border-[#ffc43d]/60" : "border-white/[0.1]"}`}>
          <iframe title="Computer screen" src={screenSrc} onLoad={() => setLoadedSrc(screenSrc)} className="aspect-[4/3] w-full" />
          {stage.mode === "watching" && (
            <div
              className="absolute inset-0 cursor-none touch-none"
              aria-label="Watching the agent drive — clicks are not sent. Use Dive in to take control."
              onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); setCursor(pointerPct(e.clientX - r.left, e.clientY - r.top, r.width, r.height)); }}
              onPointerLeave={() => setCursor(null)}
              onPointerDown={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                const at = pointerPct(e.clientX - r.left, e.clientY - r.top, r.width, r.height);
                if (at) setRipples((cur) => pruneRipples([...cur, { id: Date.now() + Math.random(), ...at, at: Date.now() }], Date.now()));
              }}
            >
              {cursor && <span className="pointer-events-none absolute h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[#ffc43d] bg-[#ffc43d]/15" style={{ left: `${cursor.x}%`, top: `${cursor.y}%` }} />}
              {ripples.map((r) => (
                <span key={r.id} className="pointer-events-none absolute h-10 w-10 -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#ffc43d]/80 motion-safe:animate-ping" style={{ left: `${r.x}%`, top: `${r.y}%` }} />
              ))}
            </div>
          )}
          <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center gap-1.5 bg-gradient-to-b from-black/70 to-transparent px-2.5 pb-4 pt-2">
            <span className={`whitespace-nowrap rounded-full px-2 py-0.5 font-mono text-[10px] ${stage.mode === "controlling" ? "bg-[#ffc43d] font-semibold text-[#0a0a09]" : "bg-black/60 text-white/85"}`}>{stage.chip}</span>
            {chip && <span className="whitespace-nowrap rounded-full bg-black/60 px-2 py-0.5 font-mono text-[10px] tabular-nums text-white/60 max-[420px]:hidden" title={chip.note}>{chip.label}</span>}
            {stage.mode === "watching" && (
              <button onClick={onTakeControl} disabled={busyKey === "takeover"} className="pointer-events-auto ml-auto h-8 whitespace-nowrap rounded-[8px] bg-[#ffc43d] px-2.5 text-[12px] font-semibold text-[#0a0a09] disabled:opacity-40">
                {busyKey === "takeover" ? "Diving in…" : "Dive in — take control"}
              </button>
            )}
          </div>
          {frameLoaded && <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent px-2.5 pb-2 pt-4 text-[10.5px] text-white/65">{stage.hint}</div>}
          {!frameLoaded && <div className="absolute inset-0 grid place-items-center bg-[#0a0a09] text-center"><div><div className="text-[13px] font-medium text-white/85">Desktop starting…</div><div className="mt-1 text-[11.5px] text-white/45">The screen appears when the first frame arrives.</div></div></div>}
        </div>
      )}
      {!screenSrc && view.state === "on" && <div className="mt-2.5 grid aspect-[4/3] place-items-center rounded-[10px] border border-white/[0.08] bg-black/40 text-center"><div><div className="text-[13px] font-medium text-white/85">Desktop starting…</div><div className="mt-1 text-[11.5px] text-white/45">VM is on, no desktop frame yet — showing nothing until it arrives.</div></div></div>}
      {d.access === "denied" ? null : view.state !== "denied" && view.state !== "off" && (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {(view.state === "no-session" || view.state === "crashed") && (
            <button onClick={() => onAction("ensure")} disabled={!!busyKey} className={`${btn} bg-[#ffc43d] font-semibold text-[#0a0a09]`}>
              {busyKey === "ensure" ? "Starting…" : "Start VM"}
            </button>
          )}
          {view.state === "paused" && (
            <button onClick={() => onAction("resume")} disabled={!!busyKey} className={`${btn} bg-[#ffc43d] font-semibold text-[#0a0a09]`}>Resume</button>
          )}
          {view.state === "on" && (
            <button onClick={() => onAction("pause")} disabled={!!busyKey} className={`${btn} neo-btn`}>Pause</button>
          )}
          {session && view.state !== "crashed" && (
            <button onClick={() => onAction("kill")} disabled={!!busyKey} className={`${btn} border border-red-300/25 text-red-200/85`}>Kill switch</button>
          )}
        </div>
      )}
      <details className="mt-2"><summary className="cursor-pointer text-[11px] text-white/35 hover:text-white/65">VM details</summary><div className="mt-1">
        <Row k="vm" v={d.label || "Persistent VM"} />
        <Row k="mode" v={`${d.mode ?? "—"}${d.persistent ? " · persistent" : ""}${d.adminOnly ? " · admin-only" : ""}`} />
        {session && <Row k="session" v={`${session.state ?? "—"}${session.id ? ` · ${session.id}` : ""}`} />}
        {session?.quota?.limitBytes ? <Row k="disk" v={`${gb(session.quota.bytes ?? 0)} / ${gb(session.quota.limitBytes)}`} amber={session.quota.over === true} /> : null}
        {d.egress ? <Row k="egress" v={`${d.egress.policy ?? "—"} · ${(d.egress.allowlist ?? []).length} hosts`} /> : null}
        {d.durable?.phase ? <Row k="durable" v={`${d.durable.phase}${d.durable.journalSeq ? ` · seq ${d.durable.journalSeq}` : ""}`} /> : null}
      </div></details>
      <YourComputerCard setup={setup} access={d.access} enabled={d.enabled} sessionState={session?.state} onPickComputer={onPickComputer} />
    </div>
  );
}

function BrowserLens({ data, onHandBack, busy }: { data: LensFetch<BrowserStatusView> | null; onHandBack: () => void; busy: boolean }) {
  if (!data) return <div className="px-2 py-6 text-center font-mono text-[11px] text-white/35">Checking browser…</div>;
  const off = fetchOffCopy(data.status, "browser operator");
  if (off) return <OffState {...off} />;
  const d = data.data;
  if (!d) return <OffState title="No browser status" body="The daemon answered without a status body." />;
  if (d.available === false) {
    return (
      <div>
        <OffState title="Browser operator unavailable on this host" body={d.reason || "No browser driver is configured on this daemon."} />
        <div className="mt-2">
          <Row k="saved profile" v={d.profilePersisted ? "present" : "none yet"} />
        </div>
      </div>
    );
  }
  const session = d.session ?? null;
  return (
    <div>
      {d.hitl && <TakeoverBanner surface="browser" onHandBack={onHandBack} busy={busy} />}
      <Row k="operator" v="available" />
      <Row k="saved profile" v={d.profilePersisted ? "present (sign-ins persist)" : "none yet"} />
      {session ? (
        <>
          <Row k="session" v={session.id ?? "live"} />
          <Row k="page" v={session.title || session.url || "—"} />
          {session.startedAt ? <Row k="started" v={fmtWhen(session.startedAt)} /> : null}
        </>
      ) : (
        <>
          <Row k="session" v="none live" />
          {d.lastUrl ? <Row k="last page" v={d.lastTitle || d.lastUrl} /> : null}
        </>
      )}
      <Row k="control" v={d.hitl ? "human has control — operator paused" : "agent"} amber={d.hitl === true} />
      <div className="pt-2 text-[11px] leading-relaxed text-white/40">
        Page screenshots and DOM reads ride the agent&apos;s browser steps in the trajectory; this lens is status only, never a fabricated view.
      </div>
    </div>
  );
}
