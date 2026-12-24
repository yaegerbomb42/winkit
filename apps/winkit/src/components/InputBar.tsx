"use client";

import {
  ArrowUp,
  AtSign,
  FileText,
  Gauge,
  GitBranch,
  Image as ImageIcon,
  Infinity as InfinityIcon,
  ListPlus,
  Mic,
  Paperclip,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useRuntimePlan, type Attachment } from "@/lib/agent";
import {
  autonomousStatusLabel,
  loadAutonomousPrefs,
  saveAutonomousPrefs,
  startAutonomous,
  stopAutonomous,
  useAutonomousStatus,
  type AutonomousConfig,
} from "@/lib/autonomous";
import { DEPTH_LEVELS, depthInfo, inferDepthLevel, normalizeDepthLevel } from "@/lib/sculptor";
import {
  clearDraft as clearStoredDraft,
  draftLabel,
  loadDraft,
  saveDraft,
  type ComposerDraft,
} from "@/lib/composerDraft";
import {
  dequeuePrompt,
  enqueuePrompt,
  loadQueue,
  makeQueuedPrompt,
  queueChipLabel,
  queueSummary,
  removeQueued,
  saveQueue,
  shouldAutoSend,
  type QueuedPrompt,
} from "@/lib/composerQueue";
import { applyMention, mentionAt, rankFiles, type MentionFile } from "@/lib/fileMention";
import {
  historyLabel,
  loadHistory,
  pushHistory,
  recallStep,
  saveHistory,
  shouldRecall,
  type RecallState,
} from "@/lib/promptHistory";
import { REUSE_EVENT, parseReuseDetail } from "@/lib/promptActions";
import { slashNoMatchLabel } from "@/lib/disclosureMeta";
import { fetchWorkspaceFiles } from "@/lib/daemon";
import { getSettings, providerOf, useSettings } from "@/lib/settings";
import {
  cancelSpeech,
  collectTranscript,
  composeDictation,
  dictationErrorMessage,
  dictationSupported,
  loadSpokenSummaryPref,
  recognitionCtor,
  saveSpokenSummaryPref,
  speechSupported,
  type SpeechRecognitionLike,
} from "@/lib/voice";

const GH = /https?:\/\/github\.com\/[\w.-]+\/[\w.-]+/g;

function parseRepo(v: string): string | null {
  const t = v.trim().replace(/\.git$/, "").replace(/\/+$/, "");
  const m = t.match(/^(?:https?:\/\/)?(?:www\.)?(?:github\.com\/)?([\w.-]+)\/([\w.-]+)$/);
  return m ? `https://github.com/${m[1]}/${m[2]}` : null;
}

const uid = () => Math.random().toString(36).slice(2, 9);

type SlashCommand = {
  id: string;
  label: string;
  hint: string;
  icon: LucideIcon;
};

export function InputBar({
  running,
  onSend,
  onStop,
  textareaRef,
}: {
  running: boolean;
  onSend: (prompt: string, atts: Attachment[]) => void;
  onStop: () => void;
  /** Lets the workspace focus the prompt input. */
  textareaRef?: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const s = useSettings();
  const provider = providerOf(s.provider);
  const model = s.model || provider.model;

  const [text, setText] = useState("");
  // Draft autosave (v2): unsent prompt survives reload, per workspace.
  // Text only — attachments are File objects, honestly not persisted.
  const [draftInfo, setDraftInfo] = useState<{ draft: ComposerDraft; restored: boolean } | null>(null);
  const lastSavedDraft = useRef<string | null>(null);
  const [atts, setAtts] = useState<Attachment[]>([]);
  // Queued follow-ups: type the next prompt while a run is live; it sends
  // FIFO when the run finishes. Text persists per workspace; attachment
  // Files stay in memory (queueAtts) and chips label that honestly.
  const [queue, setQueue] = useState<QueuedPrompt[]>([]);
  const [queueNote, setQueueNote] = useState("");
  const queueAtts = useRef(new Map<string, Attachment[]>());
  const [queueHeldIds, setQueueHeldIds] = useState<ReadonlySet<string>>(new Set());
  const markHeld = (id: string, held: boolean) =>
    setQueueHeldIds((cur) => {
      const next = new Set(cur);
      if (held) next.add(id); else next.delete(id);
      return next;
    });
  const queueLoaded = useRef(false);
  const prevRunning = useRef(running);
  const lastAutoSent = useRef<string | null>(null);
  const [repoOpen, setRepoOpen] = useState(false);
  const [repo, setRepo] = useState("");
  const [drag, setDrag] = useState(false);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  // @file mention: typing @ lists real workspace files from the daemon;
  // picking one inserts @path into the prompt. Offline = honest empty.
  const [caret, setCaret] = useState(0);
  const [mentionDismissed, setMentionDismissed] = useState(false);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionFiles, setMentionFiles] = useState<MentionFile[] | null>(null);
  const [mentionState, setMentionState] = useState<"idle" | "ready" | "error">("idle");
  const [mentionTruncated, setMentionTruncated] = useState(false);
  // Prompt history: Up recalls sent prompts (per workspace), Down walks
  // back to the stashed draft. Typing exits recall; send records.
  const [promptHistory, setPromptHistory] = useState<string[]>([]);
  const [recall, setRecall] = useState<RecallState>({ index: null, stash: "" });
  const ta = useRef<HTMLTextAreaElement>(null);
  const imgIn = useRef<HTMLInputElement>(null);
  const fileIn = useRef<HTMLInputElement>(null);

  const dragDepth = useRef(0);
  const [dropNote, setDropNote] = useState("");

  // Voice in/out (Web Speech API): feature-detected after mount so SSR markup
  // stays stable; unsupported browsers simply never see the buttons.
  const [voice, setVoice] = useState({ dictation: false, speech: false });
  const [listening, setListening] = useState(false);
  const [voiceNote, setVoiceNote] = useState("");
  const [spokenOn, setSpokenOn] = useState(false);
  const recognition = useRef<SpeechRecognitionLike | null>(null);
  const dictation = useRef({ base: "", final: "", last: "" });

  useEffect(() => {
    // Deferred a tick to keep SSR markup stable (same pattern as Workspace).
    const t = setTimeout(() => {
      setVoice({ dictation: dictationSupported(window), speech: speechSupported(window) });
      setSpokenOn(loadSpokenSummaryPref(window.localStorage));
    }, 0);
    return () => {
      clearTimeout(t);
      // Never leave the microphone (or a summary) running past unmount.
      try {
        recognition.current?.abort();
      } catch {}
      recognition.current = null;
    };
  }, []);

  const fitTextarea = () => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(160, el.scrollHeight) + "px";
  };

  // Reuse (from a sent prompt in the trajectory): load the exact text
  // back into the composer for editing/resending. The click is explicit,
  // so replacing the current draft is intended; it also works while a
  // run is live, where the reused prompt can be queued like any other.
  useEffect(() => {
    const onReuse = (event: Event) => {
      const reused = parseReuseDetail((event as CustomEvent).detail);
      if (reused === null) return;
      setText(reused);
      setRecall({ index: null, stash: "" });
      requestAnimationFrame(() => {
        fitTextarea();
        const el = ta.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(reused.length, reused.length);
        setCaret(reused.length);
      });
    };
    window.addEventListener(REUSE_EVENT, onReuse);
    return () => window.removeEventListener(REUSE_EVENT, onReuse);
    // fitTextarea only touches refs; the listener is registered once.
  }, []);

  const stopDictation = () => {
    try {
      recognition.current?.stop();
    } catch {}
  };

  const toggleDictation = () => {
    if (listening) {
      stopDictation();
      return;
    }
    const Ctor = recognitionCtor(window);
    if (!Ctor) return;
    let rec: SpeechRecognitionLike;
    try {
      rec = new Ctor();
    } catch {
      setVoiceNote("Dictation isn't available in this browser.");
      return;
    }
    dictation.current = { base: text, final: "", last: text };
    rec.lang = navigator.language || "en-US";
    rec.interimResults = true;
    rec.continuous = true;
    rec.maxAlternatives = 1;
    rec.onresult = (ev) => {
      const { finalText, interimText } = collectTranscript(ev);
      if (finalText) dictation.current.final += finalText;
      const composed = composeDictation(dictation.current.base, dictation.current.final, interimText);
      dictation.current.last = composed;
      setText(composed);
      requestAnimationFrame(fitTextarea);
    };
    rec.onerror = (ev) => {
      const msg = dictationErrorMessage(ev.error);
      if (msg) setVoiceNote(msg);
    };
    rec.onend = () => {
      recognition.current = null;
      setListening(false);
      // Settle on base + final only; any trailing interim guess is dropped.
      // Only settle if the user hasn't typed over the dictation meanwhile.
      setText((cur) => (cur === dictation.current.last
        ? composeDictation(dictation.current.base, dictation.current.final, "")
        : cur));
      requestAnimationFrame(fitTextarea);
    };
    recognition.current = rec;
    setVoiceNote("");
    try {
      rec.start();
      setListening(true);
      ta.current?.focus();
    } catch {
      recognition.current = null;
      setVoiceNote("Dictation couldn't start — try again.");
    }
  };

  const toggleSpoken = () => {
    const next = !spokenOn;
    setSpokenOn(next);
    saveSpokenSummaryPref(window.localStorage, next);
    if (!next) cancelSpeech(window);
  };

  // 24/7 Autonomous: toggle, target depth and safety limits persist per workspace;
  // the daemon supervisor is authoritative for status, polled while active.
  const [autoPrefs, setAutoPrefs] = useState(() => loadAutonomousPrefs(getSettings().workspaceId || "default"));
  const [autoOpen, setAutoOpen] = useState(false);
  const [autoNote, setAutoNote] = useState("");
  const { status: autoStatus, setStatus: setAutoStatus, active: autoActive } = useAutonomousStatus(autoPrefs.enabled);
  const { plan } = useRuntimePlan();
  const inferredDepth = inferDepthLevel(plan.attributes);
  const depth = normalizeDepthLevel(autoPrefs.targetDepth ?? inferredDepth);

  const updateAutoPrefs = (patch: Partial<typeof autoPrefs>) => {
    setAutoPrefs((prev) => {
      const next = { ...prev, ...patch, config: { ...prev.config, ...(patch.config ?? {}) } };
      saveAutonomousPrefs(getSettings().workspaceId || "default", next);
      return next;
    });
  };
  const updateAutoConfig = (patch: Partial<AutonomousConfig>) => updateAutoPrefs({ config: { ...autoPrefs.config, ...patch } });

  const toggleAuto = () => {
    const next = !autoPrefs.enabled;
    updateAutoPrefs({ enabled: next });
    setAutoOpen(next);
  };

  const stopAuto = async () => {
    const st = await stopAutonomous(getSettings());
    if (st) setAutoStatus(st);
    setAutoNote("24/7 autonomous stopped.");
  };

  // Dropping a file anywhere else must not navigate the browser away from the app.
  useEffect(() => {
    const prevent = (e: DragEvent) => {
      if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) e.preventDefault();
    };
    window.addEventListener("dragover", prevent);
    window.addEventListener("drop", prevent);
    return () => {
      window.removeEventListener("dragover", prevent);
      window.removeEventListener("drop", prevent);
    };
  }, []);

  const addFiles = (files: FileList | File[]) => {
    const all = [...files];
    const videos = all.filter((f) => f.type.startsWith("video/") || /\.(mp4|mov|webm|mkv|avi)$/i.test(f.name));
    setDropNote(videos.length ? "Video uploads aren't supported yet: " + videos.map((f) => f.name).join(", ") : "");
    const next: Attachment[] = all.filter((f) => !videos.includes(f)).map((f) => {
      const image = f.type.startsWith("image/");
      return { id: uid(), kind: image ? "image" : "file", name: f.name || "pasted.png", file: f, preview: image ? URL.createObjectURL(f) : undefined };
    });
    setAtts((a) => [...a, ...next]);
  };

  const addRepo = () => {
    const url = parseRepo(repo);
    if (!url) return;
    setAtts((a) => (a.some((x) => x.url === url) ? a : [...a, { id: uid(), kind: "repo", name: url.replace("https://github.com/", ""), url }]));
    setRepo("");
    setRepoOpen(false);
    ta.current?.focus();
  };

  const resetHeight = () => {
    if (ta.current) ta.current.style.height = "auto";
  };

  useEffect(() => {
    const t = setTimeout(() => {
      const draft = loadDraft(window.localStorage, getSettings().workspaceId);
      if (draft) {
        lastSavedDraft.current = draft.text;
        setText((cur) => (cur ? cur : draft.text));
        setDraftInfo({ draft, restored: true });
        requestAnimationFrame(fitTextarea);
      } else {
        lastSavedDraft.current = "";
      }
    }, 0);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      setQueue(loadQueue(window.localStorage, getSettings().workspaceId));
      setPromptHistory(loadHistory(window.localStorage, getSettings().workspaceId));
      queueLoaded.current = true;
    }, 0);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (!queueLoaded.current) return;
    saveQueue(window.localStorage, getSettings().workspaceId, queue);
  }, [queue]);

  useEffect(() => {
    if (lastSavedDraft.current === null || text === lastSavedDraft.current) return;
    const t = setTimeout(() => {
      const draft = saveDraft(window.localStorage, getSettings().workspaceId, text);
      lastSavedDraft.current = draft ? draft.text : "";
      setDraftInfo(draft ? { draft, restored: false } : null);
    }, 400);
    return () => clearTimeout(t);
  }, [text]);

  const discardDraft = () => {
    clearStoredDraft(window.localStorage, getSettings().workspaceId);
    lastSavedDraft.current = "";
    setDraftInfo(null);
    setText("");
    resetHeight();
    ta.current?.focus();
  };


  const withRepoAtts = (prompt: string, base: Attachment[]): Attachment[] => {
    const all = [...base];
    for (const u of prompt.match(GH) ?? []) {
      const url = parseRepo(u);
      if (url && !all.some((a) => a.url === url)) all.push({ id: uid(), kind: "repo", name: url.replace("https://github.com/", ""), url });
    }
    return all;
  };

  const sendQueued = (item: QueuedPrompt) => {
    const held = queueAtts.current.get(item.id) ?? [];
    queueAtts.current.delete(item.id);
    markHeld(item.id, false);
    onSend(item.text, withRepoAtts(item.text, held));
  };

  // Auto-send on the running -> idle edge only; a restored queue in an
  // idle composer waits for "Send next" instead of firing on reload.
  useEffect(() => {
    const was = prevRunning.current;
    prevRunning.current = running;
    if (!shouldAutoSend(was, running, queue)) return;
    const { next, rest } = dequeuePrompt(queue);
    if (!next || lastAutoSent.current === next.id) return;
    lastAutoSent.current = next.id;
    setQueue(rest);
    setQueueNote("");
    sendQueued(next);
    // sendQueued/onSend are stable enough for this edge; queue+running drive it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, queue]);

  const queueFollowUp = () => {
    const prompt = text.trim();
    if (!prompt) return;
    if (autoPrefs.enabled) {
      setQueueNote("24/7 mode is on — queued follow-ups send as normal prompts, so turn 24/7 off to queue.");
      return;
    }
    const item = makeQueuedPrompt(uid(), prompt, atts.map((a) => a.name));
    const r = enqueuePrompt(queue, item);
    if (!r.accepted) {
      setQueueNote(r.reason);
      return;
    }
    if (atts.length > 0) {
      queueAtts.current.set(item.id, [...atts]);
      markHeld(item.id, true);
    }
    setQueue(r.queue);
    setQueueNote("");
    clearStoredDraft(window.localStorage, getSettings().workspaceId);
    lastSavedDraft.current = "";
    setDraftInfo(null);
    if (listening) stopDictation();
    setText("");
    setAtts([]);
    resetHeight();
    ta.current?.focus();
  };

  const editQueued = (item: QueuedPrompt) => {
    if (text.trim() || atts.length > 0) {
      setQueueNote("Composer isn't empty — send or clear it before editing a queued prompt.");
      return;
    }
    setQueue((cur) => removeQueued(cur, item.id));
    const held = queueAtts.current.get(item.id);
    queueAtts.current.delete(item.id);
    markHeld(item.id, false);
    setText(item.text);
    setAtts(held ?? []);
    setQueueNote(
      !held && item.attachmentNames.length > 0
        ? `Attachments didn't survive reload (${item.attachmentNames.join(", ")}) — re-attach before sending.`
        : "",
    );
    requestAnimationFrame(fitTextarea);
    ta.current?.focus();
  };

  const submit = () => {
    const prompt = text.trim();
    if (!prompt) return;
    const nextHistory = pushHistory(promptHistory, prompt);
    setPromptHistory(nextHistory);
    saveHistory(window.localStorage, getSettings().workspaceId, nextHistory);
    setRecall({ index: null, stash: "" });
    if (running) {
      queueFollowUp();
      return;
    }
    clearStoredDraft(window.localStorage, getSettings().workspaceId);
    lastSavedDraft.current = "";
    setDraftInfo(null);
    if (listening) stopDictation();
    if (autoPrefs.enabled) {
      // The prompt becomes the 24/7 objective; the daemon supervisor runs bounded
      // cycles from state.md until STATUS: COMPLETE or Stop.
      setText("");
      setAtts([]);
      resetHeight();
      setAutoNote("Starting 24/7 autonomous…");
      void startAutonomous(getSettings(), prompt, autoPrefs.config, depth).then((st) => {
        if (st) {
          setAutoStatus(st);
          setAutoNote(autonomousStatusLabel(st));
        } else {
          setAutoNote("Could not start 24/7 autonomous — is the daemon paired and the VM running?");
        }
      });
      return;
    }
    onSend(prompt, withRepoAtts(prompt, atts));
    setText("");
    setAtts([]);
    resetHeight();
  };

  /* ── / quick actions ─────────────────────────────────── */

  const slashQuery = (() => {
    const m = text.match(/^\/([^\s]*)$/);
    return m ? m[1].toLowerCase() : null;
  })();

  const clearDraft = () => {
    clearStoredDraft(window.localStorage, getSettings().workspaceId);
    lastSavedDraft.current = "";
    setDraftInfo(null);
    setAtts([]);
    setDropNote("");
    setAutoNote("");
  };

  const commands: SlashCommand[] = [
    { id: "attach", label: "Attach file", hint: "Documents, code, or data", icon: Paperclip },
    { id: "image", label: "Attach image", hint: "Screenshots and visual context", icon: ImageIcon },
    { id: "repo", label: "Add GitHub repo", hint: "owner/repo or a full URL", icon: GitBranch },
    {
      id: "auto",
      label: autoPrefs.enabled ? "Turn off 24/7 mode" : "Turn on 24/7 mode",
      hint: "Run bounded cycles until complete",
      icon: InfinityIcon,
    },
    {
      id: "depth",
      label: "Cycle target depth",
      hint: `Now ${depthInfo(depth).label} · ${depthInfo(depth).summary}`,
      icon: Gauge,
    },
    ...(running ? [{ id: "stop", label: "Stop the agent", hint: "End the current run", icon: Square }] : []),
    { id: "clear", label: "Clear draft", hint: "Prompt and attachments", icon: Trash2 },
  ];
  const slashCmds = slashQuery === null ? [] : commands.filter((c) => `${c.id} ${c.label}`.toLowerCase().includes(slashQuery));
  const activeSlash = Math.min(slashIndex, Math.max(0, slashCmds.length - 1));
  const slashOpen = slashQuery !== null && !slashDismissed && slashCmds.length > 0;
  const slashNoMatch = slashDismissed ? null : slashNoMatchLabel(slashQuery, slashCmds.length);

  const mention = slashOpen || mentionDismissed ? null : mentionAt(text, caret);
  const mentionPicks = mention ? rankFiles(mentionFiles ?? [], mention.query) : [];
  const activeMention = Math.min(mentionIndex, Math.max(0, mentionPicks.length - 1));
  const mentionOpen = mention !== null;

  useEffect(() => {
    if (!mentionOpen || mentionState !== "idle") return;
    fetchWorkspaceFiles(getSettings())
      .then((r) => {
        setMentionFiles(r.files);
        setMentionTruncated(r.truncated);
        setMentionState("ready");
      })
      .catch(() => setMentionState("error"));
  }, [mentionOpen, mentionState]);

  const pickMention = (f: MentionFile) => {
    if (!mention) return;
    const r = applyMention(text, mention, f.path);
    setText(r.text);
    setCaret(r.caret);
    setMentionIndex(0);
    setMentionState("idle"); // refetch next open so new files appear
    requestAnimationFrame(() => {
      ta.current?.focus();
      ta.current?.setSelectionRange(r.caret, r.caret);
      fitTextarea();
    });
  };

  const runSlash = (cmd: SlashCommand) => {
    switch (cmd.id) {
      case "attach":
        fileIn.current?.click();
        break;
      case "image":
        imgIn.current?.click();
        break;
      case "repo":
        setRepoOpen(true);
        break;
      case "auto":
        toggleAuto();
        break;
      case "depth":
        updateAutoPrefs({ targetDepth: normalizeDepthLevel(depth === 5 ? 1 : depth + 1) });
        break;
      case "stop":
        onStop();
        break;
      case "clear":
        clearDraft();
        break;
    }
    setText("");
    setSlashDismissed(false);
    resetHeight();
  };

  return (
    <div
      className="bar relative flex-none"
      data-drag={drag}
      onDragEnter={(e) => {
        e.preventDefault();
        dragDepth.current++;
        setDrag(true);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        if (!drag) setDrag(true);
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDrag(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepth.current = 0;
        setDrag(false);
        if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
      }}
    >
      {drag && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-[inherit] border-2 border-dashed border-teal-300/50 bg-teal-300/[0.05] text-[12.5px] font-medium text-teal-100/90 backdrop-blur-[2px]">
          Drop files to attach
        </div>
      )}

      {slashOpen && (
        <div
          className="menu rise absolute bottom-[calc(100%+8px)] left-0 right-0 z-30 max-h-[300px] overflow-y-auto p-1 scroll"
          role="listbox"
          aria-label="Quick actions"
        >
          {slashCmds.map((c, i) => {
            const Icon = c.icon;
            return (
              <button
                key={c.id}
                type="button"
                role="option"
                aria-selected={i === activeSlash}
                aria-label={c.label}
                onMouseEnter={() => setSlashIndex(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => runSlash(c)}
                className={`flex w-full items-center gap-2.5 rounded-[10px] px-2 py-1.5 text-left transition-colors duration-150 ${
                  i === activeSlash ? "bg-white/[0.07]" : "hover:bg-white/[0.04]"
                }`}
              >
                <span className="flex h-7 w-7 flex-none items-center justify-center rounded-[8px] border border-white/[0.06] bg-white/[0.04] text-white/55">
                  <Icon size={14} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[12.5px] font-medium text-white/85">{c.label}</span>
                  <span className="block truncate text-[11px] text-white/35">{c.hint}</span>
                </span>
                <kbd className="kbd">/{c.id}</kbd>
              </button>
            );
          })}
        </div>
      )}

      {slashNoMatch && (
        <div
          className="menu rise absolute bottom-[calc(100%+8px)] left-0 right-0 z-30 p-1"
          role="status"
          aria-live="polite"
        >
          <div className="px-2 py-2">
            <div className="text-[12.5px] font-medium text-white/75">{slashNoMatch}</div>
            <div className="mt-0.5 text-[11px] text-white/40">
              Keep typing to filter, press Enter to send it as a prompt, or Esc to dismiss.
            </div>
          </div>
        </div>
      )}

      {mentionOpen && (
        <div
          className="menu rise absolute bottom-[calc(100%+8px)] left-0 right-0 z-30 max-h-[300px] overflow-y-auto p-1 scroll"
          role="listbox"
          aria-label="Mention a workspace file"
        >
          <div className="px-2 pb-1 pt-1.5 text-[10.5px] font-medium uppercase tracking-wide text-white/35">
            Mention a workspace file
          </div>
          {mentionState === "idle" ? (
            <div className="px-2 py-2 text-[12px] text-white/45">Loading workspace files…</div>
          ) : mentionState === "error" ? (
            <div className="px-2 py-2 text-[12px] text-amber-200/80">
              Couldn&rsquo;t list workspace files — is the daemon paired and running?
            </div>
          ) : mentionPicks.length === 0 ? (
            <div className="px-2 py-2 text-[12px] text-white/45">
              {mentionFiles && mentionFiles.length === 0
                ? "No workspace files yet — files the agent creates will appear here."
                : `No files match "@${mention.query}".`}
            </div>
          ) : (
            mentionPicks.map((f, i) => (
              <button
                key={f.path}
                type="button"
                role="option"
                aria-selected={i === activeMention}
                aria-label={`Mention ${f.path}`}
                onMouseEnter={() => setMentionIndex(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pickMention(f)}
                className={`flex w-full items-center gap-2.5 rounded-[10px] px-2 py-1.5 text-left transition-colors duration-150 motion-reduce:transition-none ${
                  i === activeMention ? "bg-white/[0.07]" : "hover:bg-white/[0.04]"
                }`}
              >
                <span className="flex h-7 w-7 flex-none items-center justify-center rounded-[8px] border border-[#ffc43d]/25 bg-[#ffc43d]/[0.06] text-[#ffc43d]/90">
                  <AtSign size={13} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono text-[12px] text-white/85">{f.path}</span>
                  <span className="block text-[10.5px] text-white/35">{f.kind}</span>
                </span>
              </button>
            ))
          )}
          {mentionState === "ready" && mentionTruncated && (
            <div className="px-2 py-1 text-[10.5px] text-amber-200/60">Listing truncated — newest files only.</div>
          )}
        </div>
      )}

      {dropNote && <div className="px-3.5 pt-2 text-[11.5px] text-amber-200/80">{dropNote}</div>}
      {(listening || voiceNote) && (
        <div className={`px-3.5 pt-2 text-[11.5px] ${listening ? "text-teal-200/85" : "text-amber-200/80"}`} role={listening ? undefined : "alert"}>
          {listening ? "Listening — speak, then tap the microphone again to stop." : voiceNote}
        </div>
      )}

      {atts.length > 0 && (
        <div className="flex flex-wrap gap-1.5 px-2.5 pt-2.5">
          {atts.map((a) => (
            <div
              key={a.id}
              className="rise flex h-7 items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] pl-1 pr-1.5 text-[11.5px] text-white/70 transition-colors duration-150 hover:border-white/20"
            >
              {a.preview ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={a.preview} alt="" className="h-5 w-5 rounded-full object-cover" />
              ) : a.kind === "repo" ? (
                <GitBranch size={12} className="ml-0.5 text-white/45" />
              ) : (
                <FileText size={12} className="ml-0.5 text-white/45" />
              )}
              <span className="max-w-[160px] truncate">{a.name}</span>
              <button
                type="button"
                onClick={() => setAtts((l) => l.filter((x) => x.id !== a.id))}
                className="icon-btn h-4 w-4 rounded-full"
                aria-label={`Remove ${a.name}`}
              >
                <X size={11} />
              </button>
            </div>
          ))}
        </div>
      )}

      {repoOpen && (
        <div className="rise flex items-center gap-2 px-2.5 pt-2.5">
          <GitBranch size={13} className="flex-none text-white/40" />
          <input
            autoFocus
            value={repo}
            onChange={(e) => setRepo(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") addRepo();
              if (e.key === "Escape") setRepoOpen(false);
            }}
            placeholder="owner/repo"
            aria-label="GitHub repository"
            className="field !h-8 flex-1 !rounded-full font-mono !text-[11.5px]"
          />
          <button type="button" onClick={addRepo} disabled={!parseRepo(repo)} className="neo-btn !h-8 !rounded-full !px-3 !text-[11.5px]">
            Add
          </button>
          <button type="button" onClick={() => setRepoOpen(false)} className="icon-btn h-8 w-8 rounded-full" aria-label="Close repo input">
            <X size={13} />
          </button>
        </div>
      )}

      {(autoPrefs.enabled || autoActive || autoStatus?.status === "paused") && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3.5 pt-2 text-[11.5px] text-white/50">
          <i className={`dot ${autoActive ? "dot-live" : ""}`} data-tone={autoActive ? "on" : "off"} />
          <span className={autoActive ? "text-teal-200/90" : "text-white/55"}>{autonomousStatusLabel(autoStatus)}</span>
          {autoStatus?.objective && <span className="max-w-[320px] truncate text-white/35">{autoStatus.objective}</span>}
          {autoStatus?.pauseReason === "stuck" && <span className="text-amber-200/80">stuck-loop breaker tripped — check .winkit/autonomous/state.md</span>}
          {autoActive && (
            <button
              type="button"
              onClick={() => void stopAuto()}
              className="rounded-full border border-white/[0.15] px-2 py-0.5 text-white/70 transition-colors duration-150 hover:border-white/25 hover:text-white"
            >
              Stop 24/7
            </button>
          )}
          {autoNote && !autoActive && <span className="text-white/35">{autoNote}</span>}
        </div>
      )}

      {autoOpen && (
        <div className="rise mx-2.5 mt-2 rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-2.5">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] font-medium text-white/55">24/7 safety limits</span>
            <button type="button" onClick={() => setAutoOpen(false)} className="icon-btn h-6 w-6 rounded-full" aria-label="Hide safety limits">
              <X size={12} />
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <label className="min-w-0 text-[10.5px] text-white/40">
              Cooldown (s)
              <input
                type="number"
                min={0}
                max={3600}
                value={Math.round(autoPrefs.config.cooldownMs / 1000)}
                onChange={(e) => updateAutoConfig({ cooldownMs: Math.max(0, Number(e.target.value) || 0) * 1000 })}
                className="field mt-1 !h-7 !rounded-lg !px-2 font-mono !text-[11px]"
              />
            </label>
            <label className="min-w-0 text-[10.5px] text-white/40">
              Max stalled cycles
              <input
                type="number"
                min={1}
                max={100}
                value={autoPrefs.config.maxNoProgressCycles}
                onChange={(e) => updateAutoConfig({ maxNoProgressCycles: Math.max(1, Number(e.target.value) || 3) })}
                className="field mt-1 !h-7 !rounded-lg !px-2 font-mono !text-[11px]"
              />
            </label>
            <label className="min-w-0 text-[10.5px] text-white/40">
              Daily token cap
              <input
                type="number"
                min={0}
                value={autoPrefs.config.dailyTokenCap || ""}
                placeholder="∞"
                onChange={(e) => updateAutoConfig({ dailyTokenCap: Math.max(0, Number(e.target.value) || 0) })}
                className="field mt-1 !h-7 !rounded-lg !px-2 font-mono !text-[11px]"
              />
            </label>
            <label className="min-w-0 text-[10.5px] text-white/40">
              Daily $ cap
              <input
                type="number"
                min={0}
                step="0.5"
                value={autoPrefs.config.dailySpendCapUsd || ""}
                placeholder="∞"
                onChange={(e) => updateAutoConfig({ dailySpendCapUsd: Math.max(0, Number(e.target.value) || 0) })}
                className="field mt-1 !h-7 !rounded-lg !px-2 font-mono !text-[11px]"
              />
            </label>
          </div>
        </div>
      )}

      {queue.length > 0 && (
        <div className="px-3.5 pt-2" role="status" aria-label="Queued follow-ups">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-white/40">
            <ListPlus size={12} className="flex-none text-[#ffc43d]/90" aria-hidden />
            <span className="text-[#ffc43d]/90">{queueSummary(queue, running)}</span>
            {!running && (
              <button
                type="button"
                onClick={() => {
                  const { next, rest } = dequeuePrompt(queue);
                  if (!next) return;
                  setQueue(rest);
                  setQueueNote("");
                  sendQueued(next);
                }}
                className="rounded-full border border-[#ffc43d]/40 px-2 py-px text-[#ffc43d] transition-colors duration-150 hover:border-[#ffc43d]/70 motion-reduce:transition-none"
              >
                Send next
              </button>
            )}
          </div>
          <ol className="mt-1.5 flex flex-col gap-1">
            {queue.map((item, i) => (
              <li
                key={item.id}
                className="rise flex min-w-0 items-center gap-2 rounded-[10px] border border-white/[0.07] bg-white/[0.03] px-2 py-1 text-[12px] text-white/70"
              >
                <span className="flex-none font-mono text-[10px] uppercase tracking-wide text-[#ffc43d]/80">
                  {queueChipLabel(item, i, queue.length)}
                </span>
                <button
                  type="button"
                  onClick={() => editQueued(item)}
                  className="min-w-0 flex-1 truncate text-left transition-colors duration-150 hover:text-white motion-reduce:transition-none"
                  title={`Edit queued prompt: ${item.text}`}
                  aria-label={`Edit queued prompt ${i + 1}: ${item.text}`}
                >
                  {item.text}
                </button>
                {item.attachmentNames.length > 0 && (
                  <span
                    className="max-w-[140px] flex-none truncate text-[10.5px] text-white/35"
                    title={
                      queueHeldIds.has(item.id)
                        ? `Attached: ${item.attachmentNames.join(", ")}`
                        : `Attachment names only after reload: ${item.attachmentNames.join(", ")}`
                    }
                  >
                    {item.attachmentNames.join(", ")}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => {
                    queueAtts.current.delete(item.id);
                    markHeld(item.id, false);
                    setQueue((cur) => removeQueued(cur, item.id));
                  }}
                  className="icon-btn h-5 w-5 flex-none rounded-full"
                  aria-label={`Remove queued prompt ${i + 1}`}
                >
                  <X size={11} />
                </button>
              </li>
            ))}
          </ol>
        </div>
      )}
      {queueNote && (
        <div className="px-3.5 pt-2 text-[11.5px] text-amber-200/80" role="alert">
          {queueNote}
        </div>
      )}

      {recall.index !== null && (
        <div className="flex items-center gap-1.5 px-3.5 pt-2 text-[11px] text-white/40" role="status">
          <span className="h-1 w-1 flex-none rounded-full bg-[#ffc43d]" aria-hidden />
          <span className="text-[#ffc43d]/90">{historyLabel(recall.index, promptHistory.length)}</span>
          <span>· edit and Enter to resend</span>
        </div>
      )}

      {draftInfo && text.trim() && (
        <div className="flex items-center gap-1.5 px-3.5 pt-2 text-[11px] text-white/40" role="status">
          <span className="h-1 w-1 flex-none rounded-full bg-[#ffc43d]" aria-hidden />
          <span className="text-[#ffc43d]/90">{draftLabel(draftInfo.draft, draftInfo.restored)}</span>
          {atts.length > 0 && <span>· attachments aren&rsquo;t saved</span>}
          <button
            type="button"
            onClick={discardDraft}
            className="rounded-full border border-white/[0.12] px-1.5 py-px text-white/55 transition-colors duration-150 hover:border-white/25 hover:text-white motion-reduce:transition-none"
            aria-label="Discard saved draft"
          >
            Discard
          </button>
        </div>
      )}

      <div className="px-2 pt-2">
        <textarea
          ref={(el) => {
            ta.current = el;
            if (textareaRef) textareaRef.current = el;
          }}
          value={text}
          rows={1}
          aria-label="Prompt"
          aria-haspopup="listbox"
          onBlur={() => {
            setSlashDismissed(true);
            setMentionDismissed(true);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
          onChange={(e) => {
            setText(e.target.value);
            setRecall((cur) => (cur.index === null ? cur : { index: null, stash: "" }));
            setCaret(e.target.selectionStart ?? e.target.value.length);
            setSlashDismissed(false);
            setSlashIndex(0);
            setMentionDismissed(false);
            setMentionIndex(0);
            e.target.style.height = "auto";
            e.target.style.height = Math.min(160, e.target.scrollHeight) + "px";
          }}
          onKeyDown={(e) => {
            if (mentionOpen) {
              if (e.key === "Escape") {
                e.preventDefault();
                setMentionDismissed(true);
                setMentionState("idle");
                return;
              }
              if (mentionPicks.length > 0 && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
                e.preventDefault();
                const delta = e.key === "ArrowDown" ? 1 : -1;
                setMentionIndex((i) => (i + delta + mentionPicks.length) % mentionPicks.length);
                return;
              }
              if (mentionPicks.length > 0 && ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab")) {
                if (!e.nativeEvent.isComposing) {
                  e.preventDefault();
                  pickMention(mentionPicks[activeMention]);
                  return;
                }
              }
            }
            if (slashNoMatch && e.key === "Escape") {
              e.preventDefault();
              setSlashDismissed(true);
              return;
            }
            if (slashOpen) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const delta = e.key === "ArrowDown" ? 1 : -1;
                setSlashIndex((i) => (i + delta + slashCmds.length) % slashCmds.length);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setSlashDismissed(true);
                return;
              }
              if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
                if (!e.nativeEvent.isComposing) {
                  e.preventDefault();
                  runSlash(slashCmds[activeSlash]);
                  return;
                }
              }
            }
            if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.nativeEvent.isComposing) {
              const dir = e.key === "ArrowUp" ? "up" : "down";
              const at = e.currentTarget.selectionStart ?? text.length;
              if (shouldRecall(text, at, dir)) {
                const step = recallStep(recall, promptHistory, dir, text);
                if (step) {
                  e.preventDefault();
                  setRecall({ index: step.index, stash: step.stash });
                  setText(step.text);
                  requestAnimationFrame(() => {
                    ta.current?.setSelectionRange(step.text.length, step.text.length);
                    fitTextarea();
                  });
                  return;
                }
              }
            }
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          onPaste={(e) => {
            const f = [...e.clipboardData.files];
            if (f.length) {
              e.preventDefault();
              addFiles(f);
            }
          }}
          placeholder={autoPrefs.enabled ? "24/7 objective — runs in cycles until complete…" : running ? "Queue a follow-up — sends when this run finishes…" : "Ask winkit to build, fix, or explain… (@ file · ↑ history)"}
          className="scroll block max-h-40 min-h-11 w-full resize-none bg-transparent px-1.5 py-1 text-[14.5px] leading-[22px] text-white outline-none placeholder:text-white/30"
        />
      </div>

      <div className="flex items-center justify-between gap-2 px-2 pb-2">
        <div className="flex min-w-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => {
              setText("/");
              setSlashDismissed(false);
              setSlashIndex(0);
              ta.current?.focus();
            }}
            className="icon-btn h-8 w-8 font-mono text-[13px]"
            aria-label="Quick actions"
            title="Quick actions (/)"
          >
            /
          </button>
          <button
            type="button"
            onClick={() => {
              const at = ta.current?.selectionStart ?? text.length;
              const needsSpace = at > 0 && !/\s/.test(text[at - 1]);
              const insert = needsSpace ? " @" : "@";
              const next = text.slice(0, at) + insert + text.slice(at);
              setText(next);
              setCaret(at + insert.length);
              setMentionDismissed(false);
              setMentionIndex(0);
              requestAnimationFrame(() => {
                ta.current?.focus();
                ta.current?.setSelectionRange(at + insert.length, at + insert.length);
              });
            }}
            className="icon-btn h-8 w-8"
            aria-label="Mention a workspace file"
            title="Mention a workspace file (@)"
          >
            <AtSign size={16} />
          </button>
          <button type="button" onClick={() => imgIn.current?.click()} className="icon-btn h-8 w-8" aria-label="Attach image" title="Attach image">
            <ImageIcon size={16} />
          </button>
          <button type="button" onClick={() => fileIn.current?.click()} className="icon-btn h-8 w-8" aria-label="Attach file" title="Attach file">
            <Paperclip size={16} />
          </button>
          <button
            type="button"
            onClick={() => setRepoOpen((o) => !o)}
            className="icon-btn h-8 w-8"
            aria-label="Add GitHub repo"
            title="Add GitHub repo"
            data-on={repoOpen}
          >
            <GitBranch size={16} />
          </button>
          <button
            type="button"
            onClick={toggleAuto}
            onContextMenu={(e) => {
              e.preventDefault();
              setAutoOpen((o) => !o);
            }}
            className="icon-btn h-8 w-8"
            aria-label="24/7 Autonomous mode"
            aria-pressed={autoPrefs.enabled}
            title="24/7 Autonomous: run bounded cycles from state.md until complete (right-click for safety limits)"
            data-on={autoPrefs.enabled || autoActive}
          >
            <InfinityIcon size={16} />
          </button>
          {voice.dictation && (
            <button
              type="button"
              onClick={toggleDictation}
              className={`icon-btn h-8 w-8 ${listening ? "animate-pulse" : ""}`}
              aria-label={listening ? "Stop dictation" : "Dictate prompt"}
              aria-pressed={listening}
              title={listening ? "Stop dictation" : "Dictate prompt (speech to text)"}
              data-on={listening}
            >
              <Mic size={16} />
            </button>
          )}
          {voice.speech && (
            <button
              type="button"
              onClick={toggleSpoken}
              className="icon-btn h-8 w-8"
              aria-label="Spoken run summary"
              aria-pressed={spokenOn}
              title={spokenOn ? "Spoken summary on — winkit reads the result aloud when a run finishes" : "Spoken summary off — turn on to hear the result when a run finishes"}
              data-on={spokenOn}
            >
              {spokenOn ? <Volume2 size={16} /> : <VolumeX size={16} />}
            </button>
          )}
          <span className="mx-1 h-4 w-px flex-none bg-white/10" aria-hidden />
          <select
            value={depth}
            onChange={(e) => updateAutoPrefs({ targetDepth: normalizeDepthLevel(e.target.value) })}
            className="field !h-8 !w-[118px] !rounded-full !px-2 font-mono !text-[10.5px] max-sm:hidden sm:!w-[146px]"
            aria-label="Target depth"
            title={"Target depth: " + depthInfo(depth).summary + (autoPrefs.targetDepth === undefined ? " (inferred from Quality/Speed)" : "")}
          >
            {DEPTH_LEVELS.map((d) => (
              <option key={d.level} value={d.level}>
                D{d.level} · {d.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex min-w-0 items-center gap-2">
          <div
            className="hidden min-w-0 items-center gap-1.5 text-[11px] text-white/35 sm:flex"
            title={`${provider.label} · ${model} · ${depthInfo(depth).summary}`}
          >
            {autoPrefs.enabled && (
              <>
                <span className="whitespace-nowrap text-teal-200/80">24/7</span>
                <span className="text-white/20">·</span>
              </>
            )}
            <span className="h-1 w-1 flex-none rounded-full bg-white/30" />
            <span className="max-w-[140px] truncate">{model}</span>
            <span className="text-white/20">·</span>
            <span className="whitespace-nowrap">{depthInfo(depth).label}</span>
          </div>
          {running ? (
            <>
              <button
                type="button"
                onClick={queueFollowUp}
                disabled={!text.trim()}
                className="go-btn flex h-9 flex-none items-center gap-1.5 rounded-full px-3 text-[12px] font-medium disabled:opacity-40"
                aria-label="Queue follow-up"
                title="Queue follow-up — sends when this run finishes (Enter)"
              >
                <ListPlus size={15} />
                <span className="max-sm:hidden">Queue</span>
              </button>
              <button type="button" onClick={onStop} className="stop-btn flex h-9 w-9 flex-none items-center justify-center rounded-full" aria-label="Stop">
                <Square size={13} fill="currentColor" />
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={submit}
              disabled={!text.trim()}
              className="go-btn flex h-9 w-9 flex-none items-center justify-center rounded-full"
              aria-label="Send"
            >
              <ArrowUp size={17} strokeWidth={2.4} />
            </button>
          )}
        </div>
      </div>

      <input ref={imgIn} type="file" accept="image/*" multiple hidden onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
      <input ref={fileIn} type="file" multiple hidden onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
    </div>
  );
}
