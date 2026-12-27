"use client";

import { Check, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { login, logout, register, useAccount } from "@/lib/authClient";
import { computerAction, configureDesk, fetchContextState, setContextState, type ContextStateEntry } from "@/lib/daemon";
import { addAnything, addManual, confirmHost, connectFree, fetchSetup, removeProvider, setMain, type SetupReply, type SetupRow, type SetupState } from "@/lib/providerSetup";
import { getSettings } from "@/lib/settings";
import type { ComputerView } from "./Computer";

export type SheetTab = "models" | "computer" | "tools" | "account";
const TABS: { id: SheetTab; label: string }[] = [{ id: "models", label: "Models" }, { id: "computer", label: "Computer" }, { id: "tools", label: "Tools" }, { id: "account", label: "Account" }];

export function Sheet({ tab, setTab, onClose, signedIn, computer, onModels }: { tab: SheetTab; setTab: (t: SheetTab) => void; onClose: () => void; signedIn: boolean; computer: ComputerView; onModels: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (!d.open) { d.showModal(); d.querySelector<HTMLElement>('[aria-selected="true"]')?.focus(); }
    // A press on the backdrop lands on the dialog itself. Escape is built in.
    const outside = (e: MouseEvent) => { if (e.target === d) d.close(); };
    d.addEventListener("click", outside);
    return () => d.removeEventListener("click", outside);
  }, []);
  return (
    <dialog ref={ref} className="wk-sheet" aria-label="Settings" onClose={onClose}>
      <div className="wk-sheet-in">
        <nav role="tablist" aria-label="Settings">
          {TABS.map((t) => <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>{t.label}</button>)}
          <button type="button" className="wk-icon" aria-label="Close settings" onClick={() => ref.current?.close()}><X size={16} /></button>
        </nav>
        <div className="wk-sheet-body" role="tabpanel">
          {tab === "account" || !signedIn ? <><Account signedIn={signedIn} reason={tab} />{tab === "account" && <section><h3>Plans</h3><p>Winkit is free with your own keys or local models. Pro, $12/mo test price, is waitlist only: nothing is charged yet. <a href="/pricing/">See what it adds</a></p></section>}<p className="wk-foot">{([["/about/", "About"], ["/pricing/", "Pricing"], ["/faq/", "FAQ"], ["/privacy/", "Privacy"], ["/terms/", "Terms"], ["/security/", "Security"], ["https://github.com/yaegerbomb42/winkit", "GitHub"]]).map(([href, label]) => <a key={href} href={href}>{label}</a>)}</p></> : tab === "models" ? <Models onChange={onModels} /> : tab === "computer" ? <ComputerSettings view={computer} /> : <Tools />}
        </div>
      </div>
    </dialog>
  );
}

function Rows({ rows, onConfirm, busy }: { rows: SetupRow[]; onConfirm: (id: string) => void; busy: boolean }) {
  return (
    <ul className="wk-rows" role="status">
      {rows.map((r, i) => (
        <li key={i} data-s={r.status}>
          <div>
            <b>{r.name}</b>
            <span>{r.status === "confirm" ? <>Sends your key to <strong>{r.host}</strong>. Winkit found this address; check it is right.</>
              : r.status === "failed" ? r.detail || "The key was not accepted."
              : r.status === "already" ? "Already connected"
              : r.status === "backup" ? "Saved as a spare key"
              : r.model ? "Connected, using " + r.model : "Connected"}</span>
          </div>
          {r.status === "confirm" ? <button type="button" className="wk-btn" disabled={busy} onClick={() => onConfirm(r.id)}>Connect</button> : r.status !== "failed" && <Check size={15} aria-hidden="true" />}
        </li>
      ))}
    </ul>
  );
}

function Models({ onChange }: { onChange: () => void }) {
  const [state, setState] = useState<SetupState | null>(null);
  const [failed, setFailed] = useState(false);
  const [key, setKey] = useState("");
  const [text, setText] = useState("");
  const [rows, setRows] = useState<SetupRow[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"" | "free" | "add" | "row">("");
  const [manual, setManual] = useState({ name: "", baseUrl: "", apiKey: "", model: "" });
  const load = useCallback(() => fetchSetup().then((s) => { setState(s); setFailed(!s); }), []);
  useEffect(() => { const t = setTimeout(() => void load(), 0); return () => clearTimeout(t); }, [load]);

  const run = async (what: typeof busy, fn: () => Promise<SetupReply>, then?: (r: SetupReply) => void) => {
    setBusy(what); setError("");
    const r = await fn();
    if (r.state) { setState(r.state); onChange(); }
    if (r.error) setError(r.error);
    then?.(r);
    setBusy("");
  };
  if (!state) return <p className="wk-hint">{failed ? <>Your models could not be loaded. <button type="button" className="wk-text-btn" onClick={() => void load()}>Try again</button></> : "Loading…"}</p>;
  return (
    <>
      <section>
        <h3>Free models</h3>
        {state.free ? (
          <p>Connected through OpenRouter. {state.free.models.length} free models, refreshed daily. Winkit also uses them to set up any other key you add. OpenRouter allows about 50 free requests a day, or 1,000 once you have bought $10 of credit; a long task can use that up, so add a second provider below.</p>
        ) : (
          <>
            <p>Connect OpenRouter once. Winkit runs on its free models and uses them to set up every other key for you.</p>
            <form className="wk-inline" onSubmit={(e) => { e.preventDefault(); void run("free", () => connectFree(key), (r) => { if (r.ok) setKey(""); }); }}>
              <input type="password" autoComplete="off" spellCheck={false} aria-label="OpenRouter key" placeholder="sk-or-…" value={key} onChange={(e) => setKey(e.target.value)} />
              <button type="submit" className="wk-btn primary" disabled={!key.trim() || !!busy}>{busy === "free" ? "Checking…" : "Connect"}</button>
            </form>
            <p className="wk-hint"><a href="https://openrouter.ai/keys" target="_blank" rel="noopener noreferrer">Get a free key</a>. No card needed.</p>
          </>
        )}
      </section>
      <section>
        <h3>Add more</h3>
        <p>Paste keys in any form: a .env file, a dashboard copy, a code example. Winkit works out the rest.</p>
        <textarea rows={4} spellCheck={false} autoComplete="off" aria-label="Keys to add" value={text} onChange={(e) => setText(e.target.value)} placeholder={"GROQ_API_KEY=…\nmy deepseek key is sk-…"} />
        <div className="wk-actions">
          <button type="button" className="wk-btn primary" disabled={!text.trim() || !!busy} onClick={() => void run("add", () => addAnything(text), (r) => { setRows(r.rows ?? []); if (r.ok && !r.error) setText(""); })}>{busy === "add" ? "Setting up…" : "Set up"}</button>
          <span className="wk-hint">Models only see placeholders, never the keys.</span>
        </div>
        {error && <p className="wk-err" role="alert">{error}</p>}
        {rows.length > 0 && <Rows rows={rows} busy={!!busy} onConfirm={(id) => void run("row", () => confirmHost(id), (r) => setRows((cur) => cur.flatMap((x) => (x.status === "confirm" && x.id === id ? r.rows ?? [{ status: "failed", name: x.name, detail: r.error }] : [x]))))} />}
        <details>
          <summary>Add by address instead</summary>
          <form className="wk-grid" onSubmit={(e) => { e.preventDefault(); void run("add", () => addManual(manual), (r) => { setRows(r.rows ?? []); if (r.rows?.[0]?.status === "connected") setManual({ name: "", baseUrl: "", apiKey: "", model: "" }); }); }}>
            {([["name", "Name", "Acme"], ["baseUrl", "API address", "https://api.acme.dev/v1"], ["apiKey", "Key", ""], ["model", "Model (optional)", ""]] as const).map(([k, label, ph]) => (
              <label key={k}>{label}<input type={k === "apiKey" ? "password" : "text"} autoComplete="off" spellCheck={false} placeholder={ph} value={manual[k]} onChange={(e) => setManual({ ...manual, [k]: e.target.value })} /></label>
            ))}
            <button type="submit" className="wk-btn" disabled={!manual.baseUrl || !manual.apiKey || !!busy}>Connect</button>
          </form>
        </details>
      </section>
      {state.providers.length > 0 && (
        <section>
          <h3>Connected</h3>
          <ul className="wk-list">
            {state.providers.map((p) => (
              <li key={p.id}>
                <label className="wk-radio" aria-label={p.name}><input type="radio" name="wk-main" checked={p.main} disabled={!!busy} onChange={() => void run("row", () => setMain(p.id))} /><span><b>{p.name}</b><span>{p.main ? "Main model" : p.host}</span></span></label>
                <select aria-label={`${p.name} model`} value={p.model} disabled={!!busy} onChange={(e) => void run("row", () => setMain(p.id, e.target.value))}>
                  {[...new Set([p.model, ...p.models])].map((m) => <option key={m}>{m}</option>)}
                </select>
                <button type="button" className="wk-text-btn" disabled={!!busy} onClick={() => { if (window.confirm(`Remove ${p.name} and delete its key?`)) void run("row", () => removeProvider(p.id)); }}>Remove</button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

const METHODS = { ax: ["Apps", "Reads and presses buttons in desktop apps directly"], browser: ["Browser", "Works inside web pages"], vision: ["Vision", "Reads the screen and clicks by position. Works on anything"] } as const;

function ComputerSettings({ view }: { view: ComputerView }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const s = view.data?.session;
  const act = async (fn: () => Promise<unknown>) => { setBusy(true); setError(""); try { await fn(); } catch (e) { setError((e as Error).message); } setBusy(false); view.refresh(); };
  if (!view.data?.enabled || view.data.access === "denied") {
    return <section><h3>Computer</h3><p>{view.data?.access === "denied" ? "This computer belongs to the site owner." : "No computer is set up on this server."} To get your own, run Winkit on your machine:</p><pre className="wk-cmd">make winkit-local</pre></section>;
  }
  const on = s?.state === "running";
  return (
    <>
      <section>
        <h3>{on ? "The computer is on" : "The computer is off"}</h3>
        <p>A Linux desktop with a browser, a terminal and Claude Code. Files and sign-ins stay when it is turned off.</p>
        <div className="wk-actions"><button type="button" className="wk-btn" disabled={busy} onClick={() => void act(() => computerAction(getSettings(), on ? "kill" : "ensure"))}>{busy ? "Working…" : on ? "Turn off" : "Turn on"}</button></div>
        {error && <p className="wk-err" role="alert">{error}</p>}
      </section>
      {view.desk && (
        <section>
          <h3>How models control it</h3>
          <p>Winkit uses the cheapest way that works. Turn off any you don’t want.</p>
          <ul className="wk-list">
            {view.desk.methods.map((m) => (
              <li key={m.id}><label className="wk-check" aria-label={METHODS[m.id][0]}><span><b>{METHODS[m.id][0]}</b><span>{m.ready ? METHODS[m.id][1] : "Not ready yet"}</span></span>
                <input type="checkbox" role="switch" checked={m.enabled} disabled={busy} onChange={(e) => void act(() => configureDesk(getSettings(), { [m.id]: e.target.checked }))} /></label></li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function Tools() {
  const [items, setItems] = useState<ContextStateEntry[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { void fetchContextState(getSettings()).then((r) => setItems(r.contexts ?? []), (e: Error) => setError(e.message)); }, []);
  return (
    <section>
      <h3>Tools and skills</h3>
      <p>Winkit loads what a task needs and leaves the rest out, so nothing here costs tokens until it is used. You only need this list to block something.</p>
      {error && <p className="wk-err" role="alert">Your tools could not be loaded: {error}</p>}
      {!items && !error && <p className="wk-hint">Loading…</p>}
      {items?.length === 0 && <p className="wk-hint">Nothing loaded yet. This fills in after your first task.</p>}
      <ul className="wk-list">
        {items?.map((c) => (
          <li key={c.id}><label className="wk-check" aria-label={c.name}><span><b>{c.name}</b><span>{c.kind}</span></span>
            <input type="checkbox" role="switch" checked={c.state !== "pruned"} onChange={(e) => void setContextState(getSettings(), c.id, e.target.checked ? "auto" : "pruned").then((r) => setItems(r.contexts ?? []), (x: Error) => setError(x.message))} /></label></li>
        ))}
      </ul>
    </section>
  );
}

function Account({ signedIn, reason }: { signedIn: boolean; reason: SheetTab }) {
  const a = useAccount();
  const [mode, setMode] = useState<"in" | "up">("in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (a.user) return <section><h3>{a.user.email}</h3><p>{a.user.role === "admin" ? "Site owner" : "Signed in"}</p><div className="wk-actions"><button type="button" className="wk-btn" onClick={() => void logout()}>Sign out</button></div></section>;
  if (signedIn) return <section><h3>This machine</h3><p>Winkit is running on your computer. No account needed.</p></section>;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError("");
    try { const r = await (mode === "in" ? login : register)(email, password); if (!r.ok) setError(r.error || "That did not work. Check the email and password."); else setPassword(""); }
    catch { setError("Winkit could not be reached. Try again."); }
    setBusy(false);
  };
  const lead: ReactNode = reason === "account" ? "Your tasks keep running after you close the tab." : "Sign in to set this up.";
  return (
    <section>
      <h3>{mode === "in" ? "Sign in" : "Create an account"}</h3>
      <p>{lead}</p>
      <form className="wk-grid" onSubmit={(e) => void submit(e)}>
        <label>Email<input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label>Password<input type="password" autoComplete={mode === "in" ? "current-password" : "new-password"} minLength={8} required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {error && <p className="wk-err" role="alert">{error}</p>}
        <button type="submit" className="wk-btn primary" disabled={busy}>{busy ? "One moment…" : mode === "in" ? "Sign in" : "Create account"}</button>
      </form>
      {a.signupAllowed && <button type="button" className="wk-text-btn" onClick={() => setMode(mode === "in" ? "up" : "in")}>{mode === "in" ? "Create an account" : "I already have an account"}</button>}
    </section>
  );
}
