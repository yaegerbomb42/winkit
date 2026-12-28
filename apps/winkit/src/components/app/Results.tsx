"use client";

import { Download } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { Entry } from "@/lib/agent";
import { fetchWorkspaceFileBlob, fetchWorkspaceFiles, type WorkspaceFile } from "@/lib/daemon";
import { report } from "@/lib/report";
import { getSettings } from "@/lib/settings";
import { Prose } from "./Prose";

const HIDDEN = /(^|\/)(\.|node_modules\/|__pycache__\/|uploads\/)/;
const isPage = (f: WorkspaceFile) => /\.html?$/i.test(f.name);
/** What a person would open first: pages, then documents and images, then the rest. */
const rank = (f: WorkspaceFile) => (isPage(f) ? 0 : f.kind === "markdown" || f.kind === "image" ? 1 : f.kind === "code" ? 3 : 2);

export const madeSince = (files: readonly WorkspaceFile[], startedAt: number) =>
  files.filter((f) => !HIDDEN.test(f.path) && Date.parse(f.modifiedAt) >= startedAt - 2000).sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path)).slice(0, 40);

/** Files the last task left behind, read from the workspace itself, however they were made. */
export function useResults(entries: readonly Entry[], running: boolean) {
  const startedAt = entries.reduce((t, e) => (e.kind === "user" && !e.aside && e.at ? e.at : t), 0);
  const [found, setFound] = useState<{ for: number; files: WorkspaceFile[] }>({ for: 0, files: [] });
  const refresh = useCallback(() => {
    if (startedAt) void fetchWorkspaceFiles(getSettings()).then((r) => setFound({ for: startedAt, files: madeSince(r.files, startedAt) }), report("read results"));
  }, [startedAt]);
  useEffect(() => { if (!running) refresh(); }, [running, refresh]);
  return { files: found.for === startedAt ? found.files : [], refresh };
}

export function ResultChips({ files, onOpen }: { files: WorkspaceFile[]; onOpen: (f: WorkspaceFile) => void }) {
  if (!files.length) return null;
  const top = files.slice(0, 4);
  return (
    <div className="wk-made" role="group" aria-label="Results">
      {top.map((f) => <button key={f.path} type="button" onClick={() => onOpen(f)}>{f.name}</button>)}
      {files.length > top.length && <button type="button" className="more" onClick={() => onOpen(files[top.length])}>{files.length - top.length} more</button>}
    </div>
  );
}

type Shown = { path: string; text?: string; url?: string; error?: string };

export function ResultsPanel({ files, open, onOpen }: { files: WorkspaceFile[]; open: string; onOpen: (f: WorkspaceFile) => void }) {
  const file = files.find((f) => f.path === open) ?? files[0];
  const [shown, setShown] = useState<Shown | null>(null);
  const path = file?.path ?? "", version = file?.modifiedAt, kind = file?.kind, page = !!file && isPage(file), big = (file?.size ?? 0) > 2_000_000;
  useEffect(() => {
    if (!path || kind === "other" || (big && kind !== "image")) return;
    let live = true, url = "";
    void fetchWorkspaceFileBlob(getSettings(), path, kind === "image").then(async (b) => {
      if (kind === "image") { url = URL.createObjectURL(b); if (live) setShown({ path, url }); else URL.revokeObjectURL(url); }
      else { const text = await b.text(); if (live) setShown({ path, text }); }
    }, (e: Error) => { if (live) setShown({ path, error: e.message }); });
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [path, kind, version, big]);

  if (!file) return <div className="wk-screen empty"><p>Files Winkit makes for you appear here.</p></div>;
  const save = () => void fetchWorkspaceFileBlob(getSettings(), file.path).then((b) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(b); a.download = file.name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }, (e: Error) => setShown({ path, error: e.message }));
  const now = shown?.path === path ? shown : null;
  return (
    <>
      <div className="wk-file">
        {files.length > 1
          ? <select aria-label="File" value={file.path} onChange={(e) => { const f = files.find((x) => x.path === e.target.value); if (f) onOpen(f); }}>{files.map((f) => <option key={f.path} value={f.path}>{f.path}</option>)}</select>
          : <span>{file.path}</span>}
        <button type="button" className="wk-btn" onClick={save}><Download size={14} aria-hidden="true" /> Download</button>
      </div>
      {now?.error ? <p className="wk-err" role="alert">This file could not be opened: {now.error}</p>
        : kind === "other" || (big && kind !== "image") ? <p className="wk-hint">No preview for this kind of file. Download it to open it.</p>
        : !now ? <p className="wk-hint">Opening…</p>
        // Sandboxed without same-origin: a page the agent wrote cannot read this app or its session.
        : page ? <iframe className="wk-page" sandbox="allow-scripts allow-forms allow-modals" srcDoc={now.text} title={file.name} />
        // eslint-disable-next-line @next/next/no-img-element -- a local blob; there is nothing to optimize
        : now.url ? <div className="wk-doc"><img src={now.url} alt={file.name} /></div>
        : <div className="wk-doc">{kind === "markdown" ? <Prose text={now.text ?? ""} /> : <pre>{now.text}</pre>}</div>}
    </>
  );
}
