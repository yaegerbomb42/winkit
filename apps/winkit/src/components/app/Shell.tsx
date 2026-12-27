"use client";

import { PanelLeft, PanelRight, Settings2, SquarePen, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAgent, type Attachment, type Entry } from "@/lib/agent";
import { useAccount } from "@/lib/authClient";
import { isHosted } from "@/lib/apiBase";
import { useAutoCompute } from "@/lib/autoCompute";
import { fetchHitl, pairDaemon, resolveApproval, startVm, useDaemon, type ApprovalRecord } from "@/lib/daemon";
import { classifyError } from "@/lib/errorInfo";
import { buildRailRecents, type RailRecent } from "@/lib/leftRail";
import { customFrom, fetchQuotes, strongerLane, type Choice, type Custom, type Offer, type Quotes } from "@/lib/market";
import { applyEffort, effortOf, getLimits, isFreeRoute, setLimits, useLimits } from "@/lib/runLimits";
import { getSettings, updateSettings, useSettings } from "@/lib/settings";
import { getSettingsV2, refreshProfiles, useSettingsV2 } from "@/lib/settingsV2";
import { WinkitPersistenceClient } from "@/lib/storage";
import { Composer } from "./Composer";
import { ComputerPanel, useComputer } from "./Computer";
import { QuoteCards } from "./Quotes";
import { ResultsPanel, useResults } from "./Results";
import { RunTrace } from "./RunTrace";
import { Sheet, type SheetTab } from "./Settings";
import { Stream } from "./Stream";
import "./app.css";
import { report } from "@/lib/report";

type Side = "computer" | "results";
type Kept = { offerId?: string; model?: string; custom: Custom };
/** A reopened conversation goes on with the model its last receipt names. */
const lastChoice = (entries: Entry[]): Kept | null => { const s = [...entries].reverse().find((e) => e.settlement)?.settlement; return s ? { model: s.model, custom: {} } : null; };
type Pending = { text: string; atts: Attachment[]; quotes: Quotes };
type Notice = { text: string; action?: { label: string; run: () => void } };

export function Shell() {
  const s = useSettings();
  const { state, link, refresh } = useDaemon(s);
  const agent = useAgent(undefined, { onVmReset: refresh });
  const account = useAccount();
  const v2 = useSettingsV2();
  const limits = useLimits();
  const [sheet, setSheet] = useState<SheetTab | null>(null);
  const [rail, setRail] = useState(false);
  const [side, setSide] = useState<Side | null>(null);
  const [openFile, setOpenFile] = useState("");
  const [returned, setReturned] = useState<{ text: string } | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  // What this conversation runs on. A follow-up keeps it instead of asking again.
  const chosen = useRef<Kept | null>(null);
  const [recents, setRecents] = useState<RailRecent[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRecord[]>([]);
  const input = useRef<HTMLTextAreaElement>(null);
  const online = link === "online";
  const computer = useComputer(online && (side === "computer" || sheet === "computer"));
  const results = useResults(agent.entries, agent.running);

  const auto = useAutoCompute({ link, state, refresh, onStatus: ({ error }) => { if (error) setNotice({ text: classifyError(error, "vm-boot").cause }); } });

  useEffect(() => { applyEffort(); }, []);
  useEffect(() => { if (online) void refreshProfiles().catch(report("refresh models")); }, [online]);
  useEffect(() => { refresh(); }, [account.user?.id, refresh]);

  // One-time pairing link from a local daemon, and settings deep links.
  useEffect(() => {
    const t = setTimeout(() => {
      const code = window.location.hash.match(/pair=([A-Za-z0-9_-]+)/)?.[1];
      if (code) {
        history.replaceState(null, "", window.location.pathname + window.location.search);
        pairDaemon(getSettings().daemonUrl, code).then((token) => updateSettings({ daemonToken: token }), () => setNotice({ text: "That pairing link has expired. Restart Winkit on your machine to get a new one." }));
      }
      const want = new URLSearchParams(window.location.search).get("settings");
      if (want) setSheet(({ model: "models", compute: "computer", tools: "connections", connections: "connections", account: "account" } as Record<string, SheetTab>)[want] ?? "models");
    }, 0);
    return () => clearTimeout(t);
  }, []);

  const runs = state?.runs;
  const activeIds = useMemo(() => (runs ?? []).map((r) => r.sessionId), [runs]);
  useEffect(() => {
    let live = true;
    void new WinkitPersistenceClient().listSessions().then((rows) => { if (live) setRecents(buildRailRecents(rows, { currentSessionId: agent.sessionId, activeSessionIds: activeIds, limit: 30 })); }, () => {});
    return () => { live = false; };
    // Daemon polls rebuild activeIds constantly; these are the moments the list really changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent.sessionId, agent.running, agent.sessionTitle]);

  useEffect(() => {
    if (!agent.running) return;
    let live = true;
    const poll = () => void fetchHitl(getSettings()).then((h) => { if (live) setApprovals(h.approvals.filter((a) => a.status === "pending")); }, () => {});
    poll();
    const t = setInterval(poll, 2500);
    return () => { live = false; clearInterval(t); setApprovals([]); };
  }, [agent.running]);

  // Show the computer the moment a run starts using it; closing it sticks for that run.
  const shownFor = useRef("");
  const last = agent.entries[agent.entries.length - 1];
  useEffect(() => {
    if (!agent.running || last?.kind !== "computer") return;
    const run = last.runId ?? "run";
    if (shownFor.current === run) return;
    shownFor.current = run;
    const t = setTimeout(() => setSide("computer"), 0);
    return () => clearTimeout(t);
  }, [agent.running, last]);

  const profile = v2.activeProfileId ? v2.profiles[v2.activeProfileId] : null;
  const free = !!profile && isFreeRoute(profile.baseUrl, profile.model);
  const [hosted, setHosted] = useState(false); // known only in the browser
  useEffect(() => { const t = setTimeout(() => setHosted(isHosted()), 0); return () => clearTimeout(t); }, []);
  const signedIn = online || !!account.user || !hosted;

  const launch = useCallback(async (text: string, atts: Attachment[], choice?: Choice): Promise<string | null> => {
    if (!state?.runner?.runnerEnabled && state?.vm !== "running") {
      auto.markUserStarted();
      const err = await startVm(getSettings(), () => {}).catch(() => "Daemon unreachable");
      if (err) return classifyError(err, "vm-boot").cause;
      refresh();
    }
    void agent.send(text, atts, choice);
    return null;
  }, [agent, auto, refresh, state?.runner?.runnerEnabled, state?.vm]);

  const send = useCallback(async (text: string, atts: Attachment[], ask?: { lane: string }): Promise<boolean> => {
    setNotice(null);
    if (link !== "online") {
      if (isHosted() && !account.user) setSheet("account");
      else setNotice({ text: isHosted() ? "Winkit’s server is not answering. Your task is still here; try again in a moment." : "Winkit is not running on this machine. Start it with make winkit-local, then try again." });
      return false;
    }
    // The page may not have read the connected models yet; look before asking for one.
    if (!profile) await refreshProfiles().catch(report("refresh models"));
    const v = getSettingsV2();
    const using = profile ?? (v.activeProfileId ? v.profiles[v.activeProfileId] : null);
    if (!using) { setSheet("models"); return false; }
    const limits = getLimits(), custom = customFrom(limits), kept = ask ? null : chosen.current ?? lastChoice(agent.entries);
    const quotes = await fetchQuotes(getSettings(), text, ask?.lane ?? effortOf(limits.effort).lane, kept ? { ...custom, ...kept.custom } : custom).catch((e: Error & { status?: number }) => { report("quote")(e); return null; });
    if (quotes) {
      const same = kept && quotes.offers.find((o) => (o.id === kept.offerId || o.model === kept.model) && o.available && o.priceUsd === 0);
      if (same) {
        const err = await launch(text, atts, { id: quotes.id, offerId: same.id, customize: { ...custom, ...kept.custom } });
        if (err) setNotice({ text: err });
        return !err;
      }
      setPending({ text, atts, quotes });
      return true;
    }
    // No quotes from this server: run on the chosen model within the dials, as before.
    if (!isFreeRoute(using.baseUrl, using.model) && limits.usd === 0) {
      setNotice({ text: `${using.label} is a paid model and your spending limit is Free only. Raise the limit, or pick a free model.`, action: { label: "Pick a model", run: () => setSheet("models") } });
      return false;
    }
    const err = await launch(text, atts);
    if (err) setNotice({ text: err });
    return !err;
  }, [account.user, agent.entries, launch, link, profile]);

  const accept = async (o: Offer, picked: Custom): Promise<string | null> => {
    if (!pending) return null;
    const custom = { ...customFrom(getLimits()), ...picked };
    if (picked.autonomy) setLimits({ autonomy: picked.autonomy });
    const err = await launch(pending.text, pending.atts, { id: pending.quotes.id, offerId: o.id, customize: custom });
    if (!err) { chosen.current = { offerId: o.id, custom: picked }; setPending(null); }
    return err;
  };
  const back = () => { if (pending) setReturned({ text: pending.text }); setPending(null); };

  const fresh = useCallback(() => { agent.reset(); setPending(null); chosen.current = null; setNotice(null); setRail(false); input.current?.focus(); }, [agent]);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); fresh(); }
      else if (e.key === "Escape" && agent.running && !sheet && !document.querySelector(".wk-pop")) { e.preventDefault(); agent.stop(); }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [agent, fresh, sheet]);

  // A task that ended before reading a message starts the next one with it; a task
  // the person stopped gives the text back to the box instead.
  const stopped = useRef(false);
  const waiting = !agent.running && agent.entries.some((e) => e.waiting);
  const { takeWaiting } = agent;
  useEffect(() => {
    if (agent.running) stopped.current = false;
    if (!waiting) return;
    const t = setTimeout(() => {
      const text = takeWaiting();
      if (!text) return;
      if (stopped.current) setReturned({ text });
      else void send(text, []).then((ok) => { if (!ok) setReturned({ text }); });
    }, 0);
    return () => clearTimeout(t);
  }, [agent.running, waiting, takeWaiting, send]);
  const stop = () => { stopped.current = true; agent.stop(); };
  const say = async (text: string) => {
    setNotice(null);
    const ok = await agent.say(text);
    if (!ok) setNotice({ text: "That did not reach the running task. Your message is still in the box." });
    return ok;
  };

  const retry = () => { const u = [...agent.entries].reverse().find((e) => e.kind === "user" && !e.aside); if (u) void send(u.text, []); };
  const asked = () => [...agent.entries].reverse().find((e) => e.kind === "user" && !e.aside)?.text ?? "";
  const stronger = (lane: string) => void send(asked(), [], { lane: strongerLane(lane) });
  const fork = () => { const text = asked(); fresh(); setReturned({ text }); };
  const empty = agent.entries.length === 0 && !pending;
  const composer = <Composer running={agent.running} onSend={send} onSay={say} onStop={stop} inputRef={input} returned={returned} autoFocus />;
  const note = notice && <p className="wk-notice" role="alert">{notice.text}{notice.action && <button type="button" className="wk-text-btn" onClick={notice.action.run}>{notice.action.label}</button>}</p>;

  return (
    <div className="wk" data-rail={rail || undefined} data-screen={side ? true : undefined}>
      <aside className="wk-rail" aria-label="Tasks">
        <div className="wk-brand"><svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M2 4l3.5 10L9 6l3.5 8L16 4" /><circle cx="2" cy="4" r="1.6" /><circle cx="16" cy="4" r="1.6" /></svg>Winkit</div>
        <button type="button" className="wk-new" onClick={fresh}><SquarePen size={15} />New task</button>
        <ul>
          {recents.filter((r) => !(r.current && empty)).map((r) => (
            <li key={r.id}><button type="button" aria-current={r.current || undefined} onClick={() => { setPending(null); chosen.current = null; void agent.switchSession(r.id); setRail(false); }}><span>{r.title}</span>{r.running && <i title="Working" />}</button></li>
          ))}
        </ul>
        <button type="button" className="wk-new" onClick={() => setSheet(signedIn ? "models" : "account")}><Settings2 size={15} />{signedIn ? "Settings" : "Sign in"}</button>
      </aside>
      <button type="button" className="wk-scrim" aria-label="Close menu" tabIndex={rail ? 0 : -1} onClick={() => setRail(false)} />

      <main className="wk-main" data-empty={empty || undefined}>
        <header className="wk-top">
          <button type="button" className="wk-icon wk-menu" aria-label="Tasks" aria-expanded={rail} onClick={() => setRail((o) => !o)}><PanelLeft size={17} /></button>
          <h1>{empty || (pending && !agent.entries.length) ? "" : agent.sessionTitle}</h1>
          <button type="button" className="wk-icon" aria-label="Computer and results" title="Computer and results" aria-pressed={!!side} onClick={() => setSide((o) => (o ? null : results.files.length && !agent.running ? "results" : "computer"))}><PanelRight size={17} /></button>
        </header>
        {empty ? (
          <div className="wk-home">
            <h2>What should get done?</h2>
            {composer}
            {note}
            {!note && online && !profile && <p className="wk-hint">One step first: <button type="button" className="wk-text-btn" onClick={() => setSheet("models")}>connect a free model</button></p>}
          </div>
        ) : (
          <>
            <div className="wk-scroll"><Stream entries={agent.entries} running={agent.running} onStronger={stronger} onFork={fork}
              pending={pending && { text: pending.text, cards: <QuoteCards key={pending.quotes.id} quotes={pending.quotes} onStart={accept} onCancel={back} /> }} approvals={approvals} results={results.files} onOpen={(f) => { setOpenFile(f.path); setSide("results"); }} onRetry={retry}
              onApprove={(id, d) => { setApprovals((a) => a.filter((x) => x.id !== id)); void resolveApproval(getSettings(), id, d).catch(() => setNotice({ text: "Your answer did not reach Winkit. It will ask again." })); }} /></div>
            <div className="wk-dock">
              {note}
              {!pending && <RunTrace entries={agent.entries} running={agent.running} stats={agent.stats} limits={limits} free={free} />}
              {!pending && composer}
            </div>
          </>
        )}
      </main>
      {side && (
        <aside className="wk-side" aria-label="Computer and results">
          <header role="tablist" aria-label="Side panel">
            <button type="button" role="tab" aria-selected={side === "computer"} onClick={() => setSide("computer")}>Computer</button>
            <button type="button" role="tab" aria-selected={side === "results"} onClick={() => { results.refresh(); setSide("results"); }}>Results{results.files.length > 0 && <span>{results.files.length}</span>}</button>
            <button type="button" className="wk-icon" aria-label="Close panel" onClick={() => setSide(null)}><X size={16} /></button>
          </header>
          {side === "computer" ? <ComputerPanel view={computer} state={state} /> : <ResultsPanel files={results.files} open={openFile} onOpen={(f) => setOpenFile(f.path)} />}
        </aside>
      )}
      {sheet && <Sheet tab={sheet} setTab={setSheet} onClose={() => setSheet(null)} signedIn={signedIn} computer={computer} onModels={() => void refreshProfiles().catch(report("refresh models"))} />}
    </div>
  );
}
