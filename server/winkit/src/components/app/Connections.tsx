"use client";

import { useEffect, useState } from "react";
import { connectedList, connectMail, connectMcp, connectService, mailHosts, recognize, SERVICES, type Outcome } from "@/lib/connect";
import type { ConnectorHostState } from "@/lib/connectors";
import { refreshConnectors } from "@/lib/connectorsClient";
import { fetchContextState, setContextState, type ContextStateEntry } from "@/lib/daemon";
import { getSettings } from "@/lib/settings";

export function Connections() {
  const [state, setState] = useState<ConnectorHostState | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [text, setText] = useState("");
  const [key, setKey] = useState("");
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [mail, setMail] = useState({ address: "", password: "", imap: "", smtp: "" });
  useEffect(() => { void refreshConnectors().then((s) => { setState(s); setLoaded(true); }); }, []);

  const run = async (fn: () => Promise<Outcome>) => {
    setBusy(true); setNote(null);
    try {
      const r = await fn();
      if (r.state) setState(r.state);
      setNote({ ok: r.ok, text: r.note });
      if (r.ok) { setText(""); setKey(""); setPick(""); setMail({ address: "", password: "", imap: "", smtp: "" }); }
    } catch (e) { setNote({ ok: false, text: (e as Error).message }); }
    setBusy(false);
  };

  const found = recognize(text);
  const unknown = !!text.trim() && !found;
  const picked = SERVICES.find((s) => s.id === pick);
  const connect = () => {
    if (found?.kind === "mcp") return run(() => connectMcp(found.url, found.name, key.trim()));
    if (found) return run(() => connectService(found.service, found.token));
    if (picked) return run(() => connectService(picked, text.trim()));
  };
  const connected = connectedList(state);
  const hosts = mailHosts(mail.address) ?? (mail.imap && mail.smtp ? [mail.imap, mail.smtp] as const : null);

  return (
    <>
      <section>
        <h3>Connect a service</h3>
        <p>Paste a token, or the address of any MCP server. Tokens are encrypted on the server, and models never see them.</p>
        <form className="wk-inline" onSubmit={(e) => { e.preventDefault(); void connect(); }}>
          <input type="password" autoComplete="off" spellCheck={false} aria-label="Token or server address" placeholder="github_pat_…, xoxb-…, https://…" value={text} onChange={(e) => { setText(e.target.value); setNote(null); }} />
          <button type="submit" className="wk-btn primary" disabled={busy || !(found || (unknown && picked))}>{busy ? "Checking…" : "Connect"}</button>
        </form>
        {found && <p className="wk-hint">{found.kind === "mcp" ? `MCP server at ${new URL(found.url).host}` : `${found.service.name} token`}</p>}
        {found?.kind === "mcp" && <input type="password" autoComplete="off" aria-label="Key for this server" placeholder="Its key, if it needs one" value={key} onChange={(e) => setKey(e.target.value)} />}
        {unknown && (
          <div className="wk-actions"><span className="wk-hint">Which service is this for?</span>
            <select aria-label="Service" value={pick} onChange={(e) => setPick(e.target.value)}><option value="">Choose…</option>{SERVICES.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
        )}
        {note && <p className={note.ok ? "wk-hint" : "wk-err"} role="status">{note.text}</p>}
        <details>
          <summary>Get a token</summary>
          <ul className="wk-list">{SERVICES.map((s) => <li key={s.id}><span className="wk-row"><b>{s.name}</b><span>{s.does}</span></span><a href={s.from} target="_blank" rel="noopener noreferrer">Open<span className="wk-sr"> {s.name} token page</span></a></li>)}</ul>
        </details>
        <details>
          <summary>Connect email</summary>
          <form className="wk-grid" onSubmit={(e) => { e.preventDefault(); if (hosts) void run(() => connectMail(mail.address.trim(), mail.password, hosts[0], hosts[1])); }}>
            <label>Email address<input type="email" autoComplete="off" value={mail.address} onChange={(e) => setMail({ ...mail, address: e.target.value })} /></label>
            <label>App password<input type="password" autoComplete="off" value={mail.password} onChange={(e) => setMail({ ...mail, password: e.target.value })} /></label>
            {/@.+\../.test(mail.address) && !mailHosts(mail.address) && <>
              <label>Incoming server (IMAP)<input autoComplete="off" placeholder="imap.example.com" value={mail.imap} onChange={(e) => setMail({ ...mail, imap: e.target.value })} /></label>
              <label>Outgoing server (SMTP)<input autoComplete="off" placeholder="smtp.example.com" value={mail.smtp} onChange={(e) => setMail({ ...mail, smtp: e.target.value })} /></label>
            </>}
            <p className="wk-hint">Use an app password from your provider, not your normal one. Winkit asks before it sends or deletes anything.</p>
            <button type="submit" className="wk-btn" disabled={busy || !hosts || !mail.password}>Connect</button>
          </form>
        </details>
      </section>
      <section>
        <h3>Connected</h3>
        <ul className="wk-list">
          <li><span className="wk-row"><b>Web</b><span>Search and page reading. Always on, no key needed.</span></span></li>
          {connected.map((c) => (
            <li key={c.key}><span className="wk-row"><b>{c.name}</b><span>{c.does}</span></span>
              <button type="button" className="wk-text-btn" disabled={busy} onClick={() => { if (window.confirm(`Disconnect ${c.name} and delete its token?`)) void run(async () => ({ ok: true, note: `${c.name} disconnected.`, state: await c.remove() })); }}>Remove</button></li>
          ))}
        </ul>
        {loaded && !state && <p className="wk-err" role="alert">Your connections could not be loaded. Close settings and try again.</p>}
      </section>
      <Tools />
    </>
  );
}

/** Winkit chooses tools per task; this exists only to block one. */
function Tools() {
  const [items, setItems] = useState<ContextStateEntry[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { void fetchContextState(getSettings()).then((r) => setItems(r.contexts ?? []), (e: Error) => setError(e.message)); }, []);
  if (!error && !items?.length) return null;
  return (
    <details>
      <summary>Block a tool or skill</summary>
      <p className="wk-hint">Winkit loads what a task needs and leaves the rest out. Turn something off to keep it out always.</p>
      {error && <p className="wk-err" role="alert">Your tools could not be loaded: {error}</p>}
      <ul className="wk-list">
        {items?.map((c) => (
          <li key={c.id}><label className="wk-check" aria-label={c.name}><span><b>{c.name}</b><span>{c.kind}</span></span>
            <input type="checkbox" role="switch" checked={c.state !== "pruned"} onChange={(e) => void setContextState(getSettings(), c.id, e.target.checked ? "auto" : "pruned").then((r) => setItems(r.contexts ?? []), (x: Error) => setError(x.message))} /></label></li>
        ))}
      </ul>
    </details>
  );
}
