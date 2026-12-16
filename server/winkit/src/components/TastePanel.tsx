"use client";

/**
 * Taste panel: implicit-feedback rules distilled from how the user actually
 * reacts (reverts, cancels, retries, accepted diffs), plus the Focus
 * Watchdog's alerts and session graveyard. Calm, single-column, same
 * language as the Memory pane. Rules steer sessions only with evidence
 * (>= 2 signals), a pin, or manual authorship.
 */

import { ChevronRight, Pin, Plus, RefreshCw, Sparkles, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  TASTE_CHANGED_EVENT,
  isActiveTasteRule,
  isSteeringTasteRule,
  tasteClient,
  tasteRuleWeight,
  type CompassSnapshot,
  type TasteRule,
} from "@/lib/tasteLedger";
import { buildHandoffPacket } from "@/lib/contextEngine";
import { turnsFromEntries, type AgentEntryLike } from "@/lib/contextEngine";

export function useCompassSnapshot() {
  const [snapshot, setSnapshot] = useState<CompassSnapshot | null>(null);
  const reload = useCallback(async () => {
    setSnapshot(await tasteClient().snapshot().catch(() => null));
  }, []);
  useEffect(() => {
    let alive = true;
    const load = () =>
      tasteClient()
        .snapshot()
        .then((snap) => {
          if (alive) setSnapshot(snap);
        })
        .catch(() => {});
    void load();
    const onChange = () => void load();
    window.addEventListener(TASTE_CHANGED_EVENT, onChange);
    return () => {
      alive = false;
      window.removeEventListener(TASTE_CHANGED_EVENT, onChange);
    };
  }, []);
  return { snapshot, reload };
}

function relative(iso: string): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  const sec = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (sec < 60) return "just now";
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

const VERDICT_STYLE: Record<string, string> = {
  CONTINUE: "text-emerald-300/80 border-emerald-300/20 bg-emerald-300/[0.06]",
  PIVOT: "text-amber-200/90 border-amber-300/25 bg-amber-300/[0.07]",
  ESCALATE_TO_USER: "text-red-200/90 border-red-300/25 bg-red-300/[0.07]",
};

export function TastePanel({ entries = [], running = false }: { entries?: AgentEntryLike[]; running?: boolean }) {
  const { snapshot, reload } = useCompassSnapshot();
  const [busy, setBusy] = useState(false);
  const [newText, setNewText] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [handoff, setHandoff] = useState<string | null>(null);
  const [notice, setNotice] = useState("");

  const rules = useMemo(
    () =>
      (snapshot?.rules ?? [])
        .filter(isActiveTasteRule)
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || tasteRuleWeight(b) - tasteRuleWeight(a)),
    [snapshot],
  );
  const steering = rules.filter(isSteeringTasteRule).length;
  const alerts = (snapshot?.alerts ?? []).slice().sort((a, b) => b.at.localeCompare(a.at)).slice(0, 6);
  const graveyard = (snapshot?.graveyard ?? []).slice().sort((a, b) => b.at.localeCompare(a.at)).slice(0, 6);
  const modeLabel = snapshot?.mode === "postgres" ? "Postgres" : "on-device";

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      await reload();
    } finally {
      setBusy(false);
    }
  };

  const addRule = () => {
    const text = newText.trim();
    if (!text) return;
    void run(async () => {
      await tasteClient().addRule(text);
      setNewText("");
      setNotice("Rule added — it steers sessions from the next run.");
    });
  };

  const manualHandoff = () => {
    const goal = [...entries].reverse().find((e) => e.kind === "user")?.text ?? "Current session";
    const packet = buildHandoffPacket({
      goal,
      turns: turnsFromEntries(entries.slice(-160)),
      tasteRules: rules.filter(isSteeringTasteRule).map((r) => r.text),
      graveyard: graveyard.map((g) => `${g.approach} — ${g.whyKilled}`),
    });
    setHandoff(packet.text);
    setNotice(`Fresh-slate packet: ~${packet.tokens} tokens replacing ~${packet.replacedTokens} of raw context.`);
  };

  const ruleRow = (rule: TasteRule) => {
    const open = expanded === rule.id;
    const weight = tasteRuleWeight(rule);
    const active = isSteeringTasteRule(rule);
    return (
      <div key={rule.id} className={active ? "" : "opacity-55"}>
        <div
          role="button"
          tabIndex={0}
          aria-expanded={open}
          aria-label={`Taste rule: ${rule.text}`}
          className="group flex cursor-pointer items-center gap-2 px-1.5 py-1.5 transition-colors hover:bg-white/[0.025]"
          onClick={() => {
            setExpanded(open ? null : rule.id);
            setDraft(rule.text);
            setConfirmDelete(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setExpanded(open ? null : rule.id);
              setDraft(rule.text);
            }
          }}
        >
          <button
            type="button"
            title={rule.pinned ? "Pinned — always steers sessions" : "Pin so this rule always steers sessions"}
            aria-label={rule.pinned ? "Unpin taste rule" : "Pin taste rule"}
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              void run(async () => {
                await tasteClient().updateRule(rule.id, { pinned: !rule.pinned });
              });
            }}
            className={"flex h-5 w-5 shrink-0 items-center justify-center rounded-md transition disabled:opacity-30 " + (rule.pinned ? "text-amber-200" : "text-white/20 hover:text-white/55")}
          >
            <Pin size={11} fill={rule.pinned ? "currentColor" : "none"} />
          </button>
          <span className="min-w-0 flex-1 truncate text-[12px] leading-snug text-white/75" title={rule.text}>
            {rule.text}
          </span>
          <span className="hidden shrink-0 font-mono text-[9.5px] tabular-nums text-white/30 sm:inline" title={`Evidence ${rule.evidence} · weight ${weight.toFixed(2)}${active ? "" : " · not steering yet (needs more evidence)"}`}>
            ×{rule.evidence} · {weight.toFixed(1)}
          </span>
          <ChevronRight size={12} className={"shrink-0 text-white/25 transition-transform " + (open ? "rotate-90" : "")} />
        </div>
        {open && (
          <div className="rise space-y-2 px-1.5 pb-2.5 pl-9 pr-2">
            <textarea className="field min-h-14 w-full text-[12px] leading-relaxed" aria-label="Edit taste rule" value={draft} onChange={(e) => setDraft(e.target.value)} />
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                className="neo-btn h-7 rounded-lg px-2.5 text-[11px]"
                disabled={busy || !draft.trim()}
                onClick={() =>
                  void run(async () => {
                    await tasteClient().updateRule(rule.id, { text: draft });
                    setExpanded(null);
                  })
                }
              >
                Save
              </button>
              <button
                type="button"
                className="neo-btn h-7 rounded-lg px-2.5 text-[11px]"
                title="Boost this rule's weight"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await tasteClient().updateRule(rule.id, { boost: Math.min(4, (rule.boost || 1) * 1.5) });
                  })
                }
              >
                Boost ×{(rule.boost || 1).toFixed(1)}
              </button>
              {confirmDelete === rule.id ? (
                <button
                  type="button"
                  className="neo-btn h-7 gap-1 rounded-lg px-2.5 text-[11px] text-red-200"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await tasteClient().deleteRule(rule.id);
                      setExpanded(null);
                    })
                  }
                >
                  <Trash2 size={11} /> Confirm delete
                </button>
              ) : (
                <button type="button" className="neo-btn h-7 gap-1 rounded-lg px-2.5 text-[11px]" disabled={busy} onClick={() => setConfirmDelete(rule.id)}>
                  <X size={11} /> Delete
                </button>
              )}
              <span className="text-[10px] text-white/30">
                {rule.source === "manual" ? "hand-written" : `distilled from ${rule.kind}`} · {relative(rule.updatedAt)}
              </span>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 py-3">
      <div className="flex items-center gap-2">
        <Sparkles size={13} className="text-violet-300/80" />
        <h2 className="text-[12.5px] font-medium text-white/85">Taste & Focus</h2>
        <span className="text-[10px] text-white/30">
          {steering} steering · {rules.length} rules · {modeLabel}
        </span>
        <span className="flex-1" />
        <button type="button" className="icon-btn h-6 w-6" title="Refresh" aria-label="Refresh taste panel" disabled={busy} onClick={() => void reload()}>
          <RefreshCw size={11} />
        </button>
      </div>
      <p className="mt-1 text-[11px] leading-relaxed text-white/40">
        Learned from what you revert, cancel, retry, and accept — not just what you type. Rules need repeated evidence before they steer a session.
      </p>

      <div className="mt-3 flex items-center gap-1.5">
        <input
          className="field h-8 min-w-0 flex-1 text-[12px]"
          placeholder="Add a taste rule…"
          aria-label="Add a taste rule"
          value={newText}
          onChange={(e) => setNewText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") addRule();
          }}
        />
        <button type="button" className="neo-btn h-8 gap-1 rounded-lg px-2.5 text-[11px]" disabled={busy || !newText.trim()} onClick={addRule}>
          <Plus size={11} /> Add
        </button>
      </div>
      {notice && <p className="mt-2 text-[11px] text-teal-100/70">{notice}</p>}

      <div className="mt-2 divide-y divide-white/[0.04]">
        {rules.length ? (
          rules.map(ruleRow)
        ) : (
          <p className="px-1.5 py-3 text-[11.5px] leading-relaxed text-white/35">
            No taste rules yet. Revert a checkpoint, cancel a drifting run, or accept a diff as-is a couple of times and Winkit will distill the pattern here.
          </p>
        )}
      </div>

      <div className="mt-4 flex items-center gap-2">
        <h3 className="text-[11px] font-medium uppercase tracking-[0.1em] text-white/40">Focus watchdog</h3>
        <span className="flex-1" />
        <button type="button" className="neo-btn h-7 rounded-lg px-2.5 text-[11px]" disabled={busy || !entries.length} onClick={manualHandoff} title="Distill verified facts, taste rules and graveyard constraints into a fresh-slate packet">
          Clean-context handoff
        </button>
      </div>
      {running && <p className="mt-1 text-[10.5px] text-white/30">Monitoring the live tool-call stream for loops, drift, and token burn.</p>}
      {handoff && (
        <pre className="mt-2 max-h-56 overflow-y-auto whitespace-pre-wrap rounded-lg border border-white/[0.06] bg-white/[0.02] p-2.5 font-mono text-[10.5px] leading-relaxed text-white/60">{handoff}</pre>
      )}
      <div className="mt-2 space-y-1.5">
        {alerts.length ? (
          alerts.map((alert) => (
            <div key={alert.id} className="rounded-lg border border-white/[0.05] px-2.5 py-2">
              <div className="flex items-center gap-2">
                <span className={"rounded-full border px-1.5 py-px text-[9.5px] font-medium uppercase tracking-[0.08em] " + (VERDICT_STYLE[alert.verdict] ?? VERDICT_STYLE.CONTINUE)}>
                  {alert.verdict.replace(/_/g, " ")}
                </span>
                <span className="min-w-0 flex-1 truncate text-[11.5px] text-white/70" title={alert.reason}>
                  {alert.reason}
                </span>
                <span className="shrink-0 font-mono text-[9.5px] tabular-nums text-white/25">{relative(alert.at)}</span>
              </div>
              {alert.alternative && <p className="mt-1 text-[11px] leading-relaxed text-white/45">{alert.alternative}</p>}
            </div>
          ))
        ) : (
          <p className="px-1.5 text-[11.5px] text-white/35">No watchdog alerts. Loops and drift will surface here with a CONTINUE / PIVOT / ESCALATE verdict.</p>
        )}
      </div>

      {!!graveyard.length && (
        <>
          <h3 className="mt-4 text-[11px] font-medium uppercase tracking-[0.1em] text-white/40">Session graveyard</h3>
          <div className="mt-2 space-y-1">
            {graveyard.map((entry) => (
              <div key={entry.id} className="px-1.5 text-[11.5px] leading-relaxed text-white/45">
                <span className="text-white/60">{entry.approach}</span> — killed: {entry.whyKilled}
                <span className="ml-1.5 font-mono text-[9.5px] tabular-nums text-white/25">{relative(entry.at)}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
