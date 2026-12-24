"use client";

import { Download, File, FileCode2, FileImage, FileText, RefreshCw, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { fetchWorkspaceFileBlob, fetchWorkspaceFiles, type WorkspaceFile } from "@/lib/daemon";
import { getSettings } from "@/lib/settings";
import { fmtBytes } from "./ui";

const TEXT_PREVIEW_MAX = 2 * 1024 * 1024;
const IMAGE_PREVIEW_MAX = 25 * 1024 * 1024;

const KIND_ICON = { image: FileImage, markdown: FileText, text: FileText, code: FileCode2, other: File } as const;

const fmtWhen = (iso: string) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/**
 * Minimal, safe Markdown rendering: builds React elements from escaped text only.
 * Raw HTML in the file is shown as text, never injected; links are http(s)-only.
 */
function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith("**")) parts.push(<strong key={`${keyPrefix}-${i++}`}>{tok.slice(2, -2)}</strong>);
    else if (tok.startsWith("`"))
      parts.push(
        <code key={`${keyPrefix}-${i++}`} className="rounded bg-white/[0.08] px-1 font-mono text-[11px]">
          {tok.slice(1, -1)}
        </code>,
      );
    else {
      const label = tok.slice(1, tok.indexOf("]"));
      const href = tok.slice(tok.indexOf("(") + 1, -1);
      parts.push(
        <a key={`${keyPrefix}-${i++}`} href={href} target="_blank" rel="noreferrer noopener" className="text-sky-300 underline decoration-sky-300/40">
          {label}
        </a>,
      );
    }
    last = m.index + tok.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

function MarkdownPreview({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  const lines = text.split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith("```")) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) buf.push(lines[i++]);
      i++;
      blocks.push(
        <pre key={blocks.length} className="scroll overflow-x-auto rounded-lg bg-black/40 p-2.5 font-mono text-[11px] leading-[1.5] text-white/80">
          {buf.join("\n")}
        </pre>,
      );
    } else if (/^#{1,6}\s/.test(line)) {
      const level = line.match(/^#+/)![0].length;
      blocks.push(
        <div key={blocks.length} className={level <= 2 ? "pt-2 text-[15px] font-semibold text-white" : "pt-1.5 text-[13px] font-semibold text-white/90"}>
          {renderInline(line.replace(/^#+\s*/, ""), `h${blocks.length}`)}
        </div>,
      );
      i++;
    } else if (/^\s*[-*]\s/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*]\s*/, ""));
      blocks.push(
        <ul key={blocks.length} className="list-disc space-y-0.5 pl-5">
          {items.map((it, j) => (
            <li key={j}>{renderInline(it, `li${blocks.length}-${j}`)}</li>
          ))}
        </ul>,
      );
    } else if (line.trim()) {
      blocks.push(<p key={blocks.length}>{renderInline(line, `p${blocks.length}`)}</p>);
      i++;
    } else i++;
  }
  return <div className="space-y-1.5 text-[12.5px] leading-[1.6] text-white/80">{blocks}</div>;
}

type Preview = { file: WorkspaceFile; url?: string; text?: string; error?: string };

/** Workspace deliverables drawer: list, preview (image/markdown/text), and download /workspace files. */
export function FilesDrawer({ onClose }: { onClose: () => void }) {
  const [files, setFiles] = useState<WorkspaceFile[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busyPath, setBusyPath] = useState("");
  const objectUrl = useRef<string | null>(null);

  const load = useCallback(async () => {
    setError("");
    try {
      const r = await fetchWorkspaceFiles(getSettings());
      setFiles(r.files);
      setTruncated(r.truncated);
    } catch (e) {
      setFiles([]);
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(first);
      window.removeEventListener("keydown", onKey);
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    };
  }, [load, onClose]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (files ?? []).filter((f) => !q || f.path.toLowerCase().includes(q));
  }, [files, query]);

  const download = async (f: WorkspaceFile) => {
    setBusyPath(f.path);
    try {
      const blob = await fetchWorkspaceFileBlob(getSettings(), f.path);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = f.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyPath("");
    }
  };

  const openPreview = async (f: WorkspaceFile) => {
    if (preview?.file.path === f.path) return setPreview(null);
    setPreview({ file: f });
    try {
      if (f.kind === "image") {
        if (f.size > IMAGE_PREVIEW_MAX) throw new Error("Image is too large to preview — download it instead.");
        const blob = await fetchWorkspaceFileBlob(getSettings(), f.path, true);
        if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
        objectUrl.current = URL.createObjectURL(blob);
        setPreview({ file: f, url: objectUrl.current });
      } else if (f.kind === "markdown" || f.kind === "text" || f.kind === "code") {
        if (f.size > TEXT_PREVIEW_MAX) throw new Error("File is too large to preview — download it instead.");
        const blob = await fetchWorkspaceFileBlob(getSettings(), f.path, true);
        setPreview({ file: f, text: await blob.text() });
      } else {
        setPreview({ file: f, error: "No preview for this file type — download it instead." });
      }
    } catch (e) {
      setPreview({ file: f, error: (e as Error).message });
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex justify-end bg-black/55 backdrop-blur-[3px]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="flex h-full w-[min(460px,94vw)] flex-col border-l border-white/[0.08] bg-[#101014] shadow-2xl" aria-label="Workspace files">
        <header className="flex h-12 flex-none items-center gap-2 border-b border-white/[0.06] px-4">
          <span className="text-[13px] font-medium text-white/90">Deliverables</span>
          <span className="font-mono text-[10.5px] text-white/35">/workspace</span>
          <span className="flex-1" />
          <button onClick={() => void load()} className="neo-btn h-7 w-7 rounded-lg" aria-label="Refresh files" title="Refresh">
            <RefreshCw size={13} />
          </button>
          <button onClick={onClose} className="neo-btn h-7 w-7 rounded-lg" aria-label="Close files" title="Close (Esc)">
            <X size={14} />
          </button>
        </header>
        <div className="flex-none px-4 py-2.5">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter files…"
            className="h-8 w-full rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 font-mono text-[12px] text-white/85 outline-none placeholder:text-white/30 focus:border-white/20"
          />
        </div>
        {error && <div className="mx-4 mb-2 rounded-lg border border-red-300/20 bg-red-400/[0.07] px-3 py-2 font-mono text-[11.5px] text-red-200/90">{error}</div>}
        <div className="scroll min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {files === null ? (
            <div className="px-3 py-8 text-center font-mono text-[11.5px] text-white/35">Loading files…</div>
          ) : shown.length === 0 ? (
            <div className="px-3 py-8 text-center font-mono text-[11.5px] leading-relaxed text-white/35">
              {query ? "No files match the filter." : "No deliverables yet. Files the agent creates in /workspace will appear here."}
            </div>
          ) : (
            <ul>
              {shown.map((f) => {
                const Icon = KIND_ICON[f.kind];
                const open = preview?.file.path === f.path;
                return (
                  <li key={f.path} className="rounded-lg hover:bg-white/[0.03]">
                    <div className="flex items-center gap-2 px-2 py-1.5">
                      <Icon size={14} className="flex-none text-white/40" />
                      <button onClick={() => void openPreview(f)} className="min-w-0 flex-1 text-left" title={f.path}>
                        <span className="block truncate font-mono text-[12px] text-white/85">{f.name}</span>
                        <span className="block truncate font-mono text-[10.5px] text-white/35">
                          {f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) + " · " : ""}
                          {fmtBytes(f.size)} · {fmtWhen(f.modifiedAt)}
                        </span>
                      </button>
                      <button
                        onClick={() => void download(f)}
                        disabled={busyPath === f.path}
                        className="neo-btn flex h-7 flex-none items-center gap-1 rounded-lg px-2 font-mono text-[10.5px] disabled:opacity-30"
                        aria-label={`Download ${f.name}`}
                        title={`Download ${f.name}`}
                      >
                        <Download size={11} />
                        {busyPath === f.path ? "…" : "Get"}
                      </button>
                    </div>
                    {open && (
                      <div className="mx-2 mb-2 rounded-lg border border-white/[0.07] bg-black/30 p-3">
                        {preview.error ? (
                          <div className="font-mono text-[11.5px] text-white/45">{preview.error}</div>
                        ) : preview.url ? (
                          // eslint-disable-next-line @next/next/no-img-element -- blob URL preview of a workspace file
                          <img src={preview.url} alt={f.name} className="max-h-80 w-full rounded-md object-contain" />
                        ) : preview.text !== undefined ? (
                          f.kind === "markdown" ? (
                            <MarkdownPreview text={preview.text} />
                          ) : (
                            <pre className="scroll max-h-80 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-[1.55] text-white/75">{preview.text}</pre>
                          )
                        ) : (
                          <div className="font-mono text-[11.5px] text-white/35">Loading preview…</div>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {truncated && <div className="px-3 pt-2 font-mono text-[10.5px] text-amber-200/60">Listing truncated — showing the newest files only.</div>}
        </div>
      </aside>
    </div>
  );
}
