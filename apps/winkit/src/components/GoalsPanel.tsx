"use client";

import { Bell, Check, ChevronDown, Clock, Download, Plus, Target, Trash2, Upload, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { getSettings } from "@/lib/settings";
import {
  actReminder, createGoal, createReminder, createTracked, decideProposal, deleteGoal,
  deleteReminder, deleteTracked, exportGoals, fetchGoals, goalProgress, importGoalsToDaemon,
  isTrackedOverdue, loadGoalsMirror, logGoalActivity, needsAttention, saveGoalsMirror,
  updateGoal, updateTracked,
  type ActivityKind, type Goal, type GoalsSnapshot, type Recurrence, type Reminder, type TrackedItem, type TrackedKind,
} from "@/lib/goals";

const inputCls = "w-full rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1.5 text-[12px] text-white/85 outline-none placeholder:text-white/25 focus:border-teal-300/40";
const btnCls = "flex items-center gap-1 rounded-md border border-white/[0.1] px-2 py-1 text-[11px] text-white/60 transition hover:border-teal-300/40 hover:text-white/90 disabled:opacity-40";
const chip = "rounded-full border px-1.5 py-px text-[9.5px] leading-4";

const fmtWhen = (at: number) =>
  new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const toLocalInput = (at: number) => {
  const d = new Date(at - new Date(at).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
};

/**
 * Goals tab: durable goals with subgoals/activity, tracked commitments,
 * reminders, and agent proposals awaiting approval. Daemon-backed
 * (~/.winkit/goals.json); the localStorage mirror keeps it readable
 * web-only and feeds the Goals context bubble.
 */
export function GoalsPanel() {
  const workspaceId = getSettings().workspaceId || "default";
  const [snap, setSnap] = useState<GoalsSnapshot | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(0);
  const [openGoal, setOpenGoal] = useState<string | null>(null);
  const [adding, setAdding] = useState<"goal" | "tracked" | "reminder" | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const apply = useCallback((s: GoalsSnapshot) => { setSnap(s); setError(""); }, []);
  const refresh = useCallback(async () => {
    try { apply(await fetchGoals(getSettings())); }
    catch (e) {
      const mirror = loadGoalsMirror();
      setSnap({ ...mirror, attention: needsAttention(mirror, workspaceId, Date.now()) });
      setError(e instanceof Error ? `${e.message} — showing local mirror` : "daemon unreachable — showing local mirror");
    }
  }, [apply, workspaceId]);

  useEffect(() => {
    let alive = true;
    const load = () => void refresh().then(() => { if (alive) setNow(Date.now()); });
    load();
    const t = setInterval(load, 15_000);
    return () => { alive = false; clearInterval(t); };
  }, [refresh]);

  const act = async (fn: () => Promise<GoalsSnapshot>) => {
    setBusy(true);
    try { apply(await fn()); } catch (e) { setError(e instanceof Error ? e.message : "action failed"); }
    finally { setBusy(false); }
  };
  const s = () => getSettings();
  const goals = (snap?.goals ?? []).filter((g) => g.status !== "archived");
  const roots = goals.filter((g) => !g.parentId);
  const tracked = (snap?.tracked ?? []).filter((t) => t.status === "open" || t.status === "waiting");
  const reminders = (snap?.reminders ?? []).filter((r) => r.status !== "completed" && r.status !== "cancelled");
  const proposals = (snap?.proposals ?? []).filter((p) => p.status === "pending");
  const attention = snap?.attention ?? [];

  const doExport = () => {
    if (!snap) return;
    const blob = new Blob([exportGoals(snap, workspaceId)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "winkit-goals.json";
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const doImport = async (file: File) => {
    const text = await file.text();
    await act(async () => {
      try { return await importGoalsToDaemon(s(), text); }
      catch { const { importGoals } = await import("@/lib/goals"); const store = importGoals(text); saveGoalsMirror(store); return { ...store, attention: needsAttention(store, workspaceId) }; }
    });
  };

  return (
    <div className="scroll min-h-0 flex-1 overflow-y-auto px-3 pb-4 pt-2">
      <div className="flex items-center gap-1.5">
        <Target size={13} className="text-emerald-300/80" />
        <span className="text-[12px] font-medium text-white/85">Goals & tracking</span>
        {attention.length > 0 && (
          <span className={`${chip} border-amber-300/30 bg-amber-300/[0.08] text-amber-200/90`}>{attention.length} need attention</span>
        )}
        <span className="flex-1" />
        <button className={btnCls} title="Export goals/tracking/reminders JSON" onClick={doExport}><Download size={11} /></button>
        <button className={btnCls} title="Import JSON" onClick={() => fileRef.current?.click()}><Upload size={11} /></button>
        <input ref={fileRef} type="file" accept="application/json" className="hidden"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void doImport(f); e.target.value = ""; }} />
      </div>
      {error && <div className="mt-2 rounded-lg border border-amber-300/20 bg-amber-300/[0.05] px-2.5 py-1.5 text-[11px] text-amber-200/80">{error}</div>}

      {proposals.length > 0 && (
        <section className="mt-3">
          <h3 className="text-[10px] uppercase tracking-wider text-white/35">Agent proposals — your approval applies them</h3>
          {proposals.map((p) => (
            <div key={p.id} className="mt-1.5 rounded-xl border border-violet-300/20 bg-violet-300/[0.04] px-2.5 py-2">
              <div className="text-[12px] text-white/85">{p.title}</div>
              {p.text && <div className="mt-0.5 text-[11px] leading-relaxed text-white/50">{p.text}</div>}
              <div className="mt-1.5 flex gap-1.5">
                <button className={btnCls} disabled={busy} onClick={() => void act(() => decideProposal(s(), p.id, true))}><Check size={11} /> Approve</button>
                <button className={btnCls} disabled={busy} onClick={() => void act(() => decideProposal(s(), p.id, false))}><X size={11} /> Reject</button>
                <span className={`${chip} border-white/[0.1] text-white/40`}>{p.kind}</span>
              </div>
            </div>
          ))}
        </section>
      )}

      <section className="mt-3">
        <div className="flex items-center">
          <h3 className="text-[10px] uppercase tracking-wider text-white/35">Goals</h3>
          <span className="flex-1" />
          <button className={btnCls} onClick={() => setAdding(adding === "goal" ? null : "goal")}><Plus size={11} /> Goal</button>
        </div>
        {adding === "goal" && <GoalForm busy={busy} onSubmit={(title, description) => void act(async () => { const out = await createGoal(s(), { title, description }); setAdding(null); return out; })} />}
        {roots.length === 0 && adding !== "goal" && (
          <p className="mt-1.5 text-[11.5px] leading-relaxed text-white/35">No goals yet. Add a durable outcome — it rides the Goals context bubble so every run knows what it serves.</p>
        )}
        {roots.map((g) => (
          <GoalRow key={g.id} goal={g} snap={snap} now={now} busy={busy}
            open={openGoal === g.id} onToggle={() => setOpenGoal(openGoal === g.id ? null : g.id)}
            act={act} s={s} />
        ))}
      </section>

      <section className="mt-4">
        <div className="flex items-center">
          <h3 className="text-[10px] uppercase tracking-wider text-white/35">Tracked commitments</h3>
          <span className="flex-1" />
          <button className={btnCls} onClick={() => setAdding(adding === "tracked" ? null : "tracked")}><Plus size={11} /> Track</button>
        </div>
        {adding === "tracked" && <TrackedForm busy={busy} onSubmit={(input) => void act(async () => { const out = await createTracked(s(), input); setAdding(null); return out; })} />}
        {tracked.map((t) => <TrackedRow key={t.id} item={t} now={now} busy={busy} act={act} s={s} />)}
        {tracked.length === 0 && adding !== "tracked" && <p className="mt-1.5 text-[11.5px] text-white/35">Reservations, deliveries, projects — with due dates and overdue flags.</p>}
      </section>

      <section className="mt-4">
        <div className="flex items-center">
          <h3 className="text-[10px] uppercase tracking-wider text-white/35">Reminders</h3>
          <span className="flex-1" />
          <button className={btnCls} onClick={() => setAdding(adding === "reminder" ? null : "reminder")}><Plus size={11} /> Reminder</button>
        </div>
        {adding === "reminder" && <ReminderForm busy={busy} onSubmit={(input) => void act(async () => { const out = await createReminder(s(), input); setAdding(null); return out; })} />}
        {reminders.map((r) => <ReminderRow key={r.id} item={r} busy={busy} act={act} s={s} />)}
        {reminders.length === 0 && adding !== "reminder" && <p className="mt-1.5 text-[11.5px] text-white/35">One-off or recurring; delivered here, optionally via a runner job.</p>}
      </section>
    </div>
  );
}

type Act = (fn: () => Promise<GoalsSnapshot>) => Promise<void>;

function GoalRow({ goal, snap, now, busy, open, onToggle, act, s }: {
  goal: Goal; snap: GoalsSnapshot | null; now: number; busy: boolean; open: boolean;
  onToggle: () => void; act: Act; s: () => ReturnType<typeof getSettings>;
}) {
  const [note, setNote] = useState("");
  const [kind, setKind] = useState<ActivityKind>("progress");
  const [sub, setSub] = useState("");
  const subs = (snap?.goals ?? []).filter((g) => g.parentId === goal.id && g.status !== "archived");
  const p = snap ? goalProgress(snap, goal) : { done: 0, total: 1, pct: 0 };
  const done = goal.status === "completed";
  return (
    <div className="mt-1.5 rounded-xl border border-white/[0.06] bg-white/[0.02] px-2.5 py-2">
      <button className="flex w-full items-center gap-2 text-left" onClick={onToggle}>
        <span className={`min-w-0 flex-1 truncate text-[12.5px] ${done ? "text-white/40 line-through" : "text-white/88"}`}>{goal.title}</span>
        {subs.length > 0 && <span className="text-[10.5px] text-white/40">{p.done}/{p.total}</span>}
        {!goal.inContext && <span className={`${chip} border-white/[0.1] text-white/35`}>not in context</span>}
        <ChevronDown size={12} className={`text-white/35 transition ${open ? "rotate-180" : ""}`} />
      </button>
      {subs.length > 0 && (
        <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/[0.06]">
          <div className="h-full rounded-full bg-emerald-300/70 transition-all" style={{ width: `${p.pct}%` }} />
        </div>
      )}
      {open && (
        <div className="mt-2">
          {goal.description && <p className="text-[11.5px] leading-relaxed text-white/50">{goal.description}</p>}
          {subs.map((subGoal) => (
            <label key={subGoal.id} className="mt-1 flex cursor-pointer items-center gap-2 text-[12px] text-white/70">
              <input type="checkbox" className="accent-emerald-300" checked={subGoal.status === "completed"} disabled={busy}
                onChange={(e) => void act(() => updateGoal(s(), subGoal.id, { status: e.target.checked ? "completed" : "active" }))} />
              <span className={subGoal.status === "completed" ? "text-white/35 line-through" : ""}>{subGoal.title}</span>
            </label>
          ))}
          <div className="mt-1.5 flex gap-1.5">
            <input className={inputCls} placeholder="Add subgoal…" value={sub} onChange={(e) => setSub(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && sub.trim()) void act(async () => { const out = await createGoal(s(), { title: sub.trim(), parentId: goal.id }); setSub(""); return out; }); }} />
          </div>
          {goal.activity.slice(-5).reverse().map((a) => (
            <div key={a.id} className="mt-1.5 text-[11px] leading-relaxed text-white/50">
              <span className={`${chip} mr-1.5 ${a.kind === "setback" ? "border-red-300/25 text-red-200/80" : a.kind === "decision" ? "border-violet-300/25 text-violet-200/80" : "border-emerald-300/25 text-emerald-200/80"}`}>{a.kind}</span>
              {a.text} <span className="text-white/25">· {fmtWhen(a.at)}</span>
            </div>
          ))}
          <div className="mt-2 flex gap-1.5">
            <select className="rounded-lg border border-white/[0.08] bg-white/[0.03] px-1.5 text-[11px] text-white/70 outline-none" value={kind} onChange={(e) => setKind(e.target.value as ActivityKind)}>
              <option value="progress">progress</option><option value="setback">setback</option>
              <option value="decision">decision</option><option value="note">note</option>
            </select>
            <input className={inputCls} placeholder="Log activity…" value={note} onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && note.trim()) void act(async () => { const out = await logGoalActivity(s(), goal.id, { kind, text: note.trim() }); setNote(""); return out; }); }} />
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <button className={btnCls} disabled={busy} onClick={() => void act(() => updateGoal(s(), goal.id, { status: done ? "active" : "completed" }))}>
              <Check size={11} /> {done ? "Reopen" : "Complete"}
            </button>
            <button className={btnCls} disabled={busy} onClick={() => void act(() => updateGoal(s(), goal.id, { inContext: !goal.inContext }))}>
              {goal.inContext ? "Remove from context" : "Add to context"}
            </button>
            <button className={btnCls} disabled={busy} onClick={() => void act(() => deleteGoal(s(), goal.id))}><Trash2 size={11} /> Delete</button>
            {(goal.links.runs.length > 0 || goal.links.jobs.length > 0) && (
              <span className="self-center text-[10.5px] text-white/30">{goal.links.runs.length} runs · {goal.links.jobs.length} jobs linked</span>
            )}
          </div>
          <span className="hidden">{now}</span>
        </div>
      )}
    </div>
  );
}

function TrackedRow({ item, now, busy, act, s }: { item: TrackedItem; now: number; busy: boolean; act: Act; s: () => ReturnType<typeof getSettings> }) {
  const overdue = now > 0 && isTrackedOverdue(item, now);
  return (
    <div className={`mt-1.5 flex items-center gap-2 rounded-xl border px-2.5 py-2 ${overdue ? "border-red-300/25 bg-red-300/[0.04]" : "border-white/[0.06] bg-white/[0.02]"}`}>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[12.5px] text-white/88">{item.title}</div>
        <div className="text-[10.5px] text-white/40">
          {item.kind}{item.dueAt ? ` · due ${fmtWhen(item.dueAt)}` : ""}{overdue ? " · overdue" : ""}{item.status === "waiting" ? " · waiting" : ""}
        </div>
      </div>
      <button className={btnCls} disabled={busy} title="Mark done" onClick={() => void act(() => updateTracked(s(), item.id, { status: "done" }))}><Check size={11} /></button>
      <button className={btnCls} disabled={busy} title="Delete" onClick={() => void act(() => deleteTracked(s(), item.id))}><Trash2 size={11} /></button>
    </div>
  );
}

function ReminderRow({ item, busy, act, s }: { item: Reminder; busy: boolean; act: Act; s: () => ReturnType<typeof getSettings> }) {
  const due = item.status === "delivered";
  return (
    <div className={`mt-1.5 flex items-center gap-2 rounded-xl border px-2.5 py-2 ${due ? "border-amber-300/30 bg-amber-300/[0.05]" : "border-white/[0.06] bg-white/[0.02]"}`}>
      <Bell size={12} className={due ? "text-amber-200" : "text-white/35"} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[12.5px] text-white/88">{item.title}</div>
        <div className="text-[10.5px] text-white/40">
          {due ? `due ${fmtWhen(item.deliveredAt ?? item.dueAt)}` : fmtWhen(item.status === "snoozed" && item.snoozedUntil ? item.snoozedUntil : item.dueAt)}
          {item.recurrence ? ` · every ${item.recurrence.interval > 1 ? `${item.recurrence.interval} ` : ""}${item.recurrence.every}s` : ""}
          {item.deliverViaAgent ? " · via agent" : ""}{item.status === "snoozed" ? " · snoozed" : ""}
        </div>
      </div>
      <button className={btnCls} disabled={busy} title="Snooze 1h" onClick={() => void act(() => actReminder(s(), item.id, "snooze", 3600_000))}><Clock size={11} /></button>
      <button className={btnCls} disabled={busy} title="Complete" onClick={() => void act(() => actReminder(s(), item.id, "complete"))}><Check size={11} /></button>
      <button className={btnCls} disabled={busy} title="Delete" onClick={() => void act(() => deleteReminder(s(), item.id))}><Trash2 size={11} /></button>
    </div>
  );
}

function GoalForm({ busy, onSubmit }: { busy: boolean; onSubmit: (title: string, description: string) => void }) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  return (
    <div className="mt-1.5 rounded-xl border border-white/[0.08] bg-white/[0.02] p-2.5">
      <input className={inputCls} autoFocus placeholder="Goal title" value={title} onChange={(e) => setTitle(e.target.value)} />
      <textarea className={`${inputCls} mt-1.5`} rows={2} placeholder="Why it matters / what done looks like" value={description} onChange={(e) => setDescription(e.target.value)} />
      <button className={`${btnCls} mt-1.5`} disabled={busy || !title.trim()} onClick={() => onSubmit(title.trim(), description.trim())}><Plus size={11} /> Add goal</button>
    </div>
  );
}

function TrackedForm({ busy, onSubmit }: { busy: boolean; onSubmit: (i: { kind: TrackedKind; title: string; dueAt: number | null }) => void }) {
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<TrackedKind>("project");
  const [due, setDue] = useState("");
  return (
    <div className="mt-1.5 rounded-xl border border-white/[0.08] bg-white/[0.02] p-2.5">
      <input className={inputCls} autoFocus placeholder="What are you tracking?" value={title} onChange={(e) => setTitle(e.target.value)} />
      <div className="mt-1.5 flex gap-1.5">
        <select className="rounded-lg border border-white/[0.08] bg-white/[0.03] px-1.5 text-[11px] text-white/70 outline-none" value={kind} onChange={(e) => setKind(e.target.value as TrackedKind)}>
          <option value="project">project</option><option value="reservation">reservation</option>
          <option value="delivery">delivery</option><option value="other">other</option>
        </select>
        <input type="datetime-local" className={inputCls} value={due} onFocus={() => { if (!due) setDue(toLocalInput(Date.now() + 3600_000)); }} onChange={(e) => setDue(e.target.value)} />
      </div>
      <button className={`${btnCls} mt-1.5`} disabled={busy || !title.trim()}
        onClick={() => onSubmit({ kind, title: title.trim(), dueAt: due ? new Date(due).getTime() : null })}><Plus size={11} /> Track it</button>
    </div>
  );
}

function ReminderForm({ busy, onSubmit }: { busy: boolean; onSubmit: (i: { title: string; dueAt: number; recurrence: Recurrence; deliverViaAgent: boolean }) => void }) {
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  const [repeat, setRepeat] = useState<"none" | "day" | "week" | "month">("none");
  const [viaAgent, setViaAgent] = useState(false);
  return (
    <div className="mt-1.5 rounded-xl border border-white/[0.08] bg-white/[0.02] p-2.5">
      <input className={inputCls} autoFocus placeholder="Remind me to…" value={title} onChange={(e) => setTitle(e.target.value)} />
      <div className="mt-1.5 flex gap-1.5">
        <input type="datetime-local" className={inputCls} value={due} onFocus={() => { if (!due) setDue(toLocalInput(Date.now() + 3600_000)); }} onChange={(e) => setDue(e.target.value)} />
        <select className="rounded-lg border border-white/[0.08] bg-white/[0.03] px-1.5 text-[11px] text-white/70 outline-none" value={repeat} onChange={(e) => setRepeat(e.target.value as typeof repeat)}>
          <option value="none">once</option><option value="day">daily</option><option value="week">weekly</option><option value="month">monthly</option>
        </select>
      </div>
      <label className="mt-1.5 flex cursor-pointer items-center gap-2 text-[11px] text-white/55">
        <input type="checkbox" className="accent-teal-300" checked={viaAgent} onChange={(e) => setViaAgent(e.target.checked)} />
        Also enqueue a runner job so the agent acts on it
      </label>
      <button className={`${btnCls} mt-1.5`} disabled={busy || !title.trim() || !due}
        onClick={() => onSubmit({ title: title.trim(), dueAt: new Date(due).getTime(), recurrence: repeat === "none" ? null : { every: repeat, interval: 1 }, deliverViaAgent: viaAgent })}>
        <Plus size={11} /> Set reminder
      </button>
    </div>
  );
}
