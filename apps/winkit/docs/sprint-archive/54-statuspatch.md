# 54 — StatusView merge patches (STATUSVIEW PORT BUILDER-54)

Merge-ready unified diff implementing sprint/03-design.md P0-1/P0-2/P0-3 on
top of the BUILDER-41 error taxonomy. Generated via staged `git diff` in a
temp copy; verified with `git apply --check`, per-stage and full-project
`tsc --noEmit`, and relevant existing tests (see notes after the diff).

**Paths are rooted at the REPO ROOT** (`a/apps/winkit/...`, `-p1` default).
Apply from `/Users/yaeger/Desktop/winkit`:

```sh
git apply apps/winkit/sprint/54-statuspatch.md        # A+B+C, in order
# equivalent from apps/winkit/ itself:
git apply -p2 sprint/54-statuspatch.md
```

| Patch | Files | What |
|---|---|---|
| **A** | `src/lib/statusView.ts` (new) | Faithful TS port of `sprint/18-statusview.mjs` (`deriveStatus`, tones `ok\|warn\|danger\|idle\|unknown`, stale rules, downstream last-known cap, approvals outrank, missing→unknown). No consumers yet — safe alone. |
| **B** | `src/lib/daemon.ts`, `src/components/TopBar.tsx`, `src/components/Workspace.tsx` | P0-2: `useDaemon` keeps last-known `DaemonState` on poll failure and returns `lastSeenMs` (age). P0-1: TopBar pill derives from `deriveStatus` (one vocabulary; label never hidden on mobile). Workspace passes `lastSeenMs` + run signal. |
| **C** | `src/components/RunPill.tsx` (new), `src/components/Workspace.tsx` | P0-3: global run pill under the TopBar, visible only while running/blocked, driven by the same `deriveStatus` output (agent node + approvals precedence). |

**Order: A → B → C.** Apply selectively from the repo root with `--include`:
A = `apps/winkit/src/lib/statusView.ts`; B = `daemon.ts` + `TopBar.tsx`
(+ the Workspace hunks); C = `RunPill.tsx` (+ its Workspace import/render
hunk). B and C both touch `Workspace.tsx` in separate hunks — applying the
whole file is the supported path; C without B is not supported (its render
line references the `runSignal`/`lastSeenMs` wiring from B). Each stage was
typechecked separately in the temp tree (A, A+B, A+B+C all exit 0).

Compatibility — grep-complete importer list for `useDaemon` / `TopBar` /
`statusView` / `deriveStatus` in `src/` (no other callers exist):

| Site | Change / risk |
|---|---|
| `Workspace.tsx` (only `useDaemon` + only `<TopBar>` consumer) | B adds destructured `lastSeenMs` + `runSignal`, passes both (new TopBar props are **optional**, defaulting null). C adds one `<RunPill` render line. Risk: none beyond below. |
| `useDaemon` consumers of `state` (Workspace pass-through to TopBar/Telemetry/VmScreen/SettingsDrawer/PreviewPane) | Behaviour change (intended, P0-2): on poll failure `state` is now last-known instead of `null`, `link` still flips to `offline`/`auth`. Audited consumers: `onSend` checks `link!=="online"` before `state.vm` ✓; `VmScreen.live` requires `link==="online"` ✓; palette Start/Stop label may read stale `vm` while offline (minor, stop is a no-op post); `Telemetry` `on` flag would show last-known numbers beside its Offline label (**known follow-up**, Telemetry migration is out of scope); `PreviewPane.vmRunning` may poll ports against a down daemon for one stale window (fails soft, existing error row). |
| `TopBar.tsx` local `status()`/`Tone` | Replaced by the adapter documented in-file. Divergences preserved deliberately: `unpaired` keeps its "Connect compute" label (canonical has no unpaired state); dockerRuntime `"unavailable"`→`"down"`; pill **label now always visible** (was `hidden sm:inline`); detail gains the host machine string when online (old title behaviour). Approvals/preview nodes read `unknown` in the pill until their polls are lifted (follow-up) — pill precedence is unaffected (approvals count is the only input that could outrank, and the TopBar pill headline simply won't claim it yet). |
| `Telemetry.tsx`, `VmScreen.tsx` | **Explicitly out of scope** (follow-ups below). Unchanged by this patch. |
| `ContextPanels.tsx` `useDaemonContexts` | Different hook, untouched. |
| Tests | No existing test imports `statusView`/`TopBar`/`useDaemon` directly (grep-verified); `tests/ux-polish.test.mjs` + `tests/agent-status.test.mjs` re-run against the patched tree: 11/11 pass. |

Follow-ups (out of scope here, with targets): migrate `Telemetry.tsx`
(local `STATUS` record → `deriveStatus` pill/nodes + `ui.Spark` wiring);
lift `VmScreen`'s HITL poll into a shared `useHitlStatus` so
`approvalsPending` reaches TopBar/RunPill/Workspace; lift PreviewPane's port
poll so `preview.port` feeds the pill; feed fleet `machines[]` (profile
id/name + `shapeMachineStatus` probe) for outer-ring nodes; VmScreen
off-state artwork → radar stage variant.

diff --git a/apps/winkit/src/components/RunPill.tsx b/apps/winkit/src/components/RunPill.tsx
new file mode 100644
index 0000000..48040df
--- /dev/null
+++ b/apps/winkit/src/components/RunPill.tsx
@@ -0,0 +1,81 @@
+"use client";
+
+import { deriveStatus, type StatusTone } from "@/lib/statusView";
+import type { Link } from "@/lib/daemon";
+
+/**
+ * Global run pill (P0-3): a slim strip under the TopBar that is visible ONLY
+ * while the agent is running (or blocked on the human: approvals pending,
+ * human control, paused/error runs). Driven entirely by the canonical
+ * statusView output — same vocabulary as the TopBar pill, so the two can
+ * never disagree. Approvals count is optional until the HITL poll is lifted
+ * out of VmScreen (follow-up); everything else is derived from the agent
+ * run signal Workspace already owns.
+ */
+const DOT_COLOR: Partial<Record<StatusTone, string>> = {
+  danger: "#f87171",
+  unknown: "rgb(148 163 184)",
+  idle: "rgb(255 255 255 / 0.25)",
+};
+
+export function RunPill({
+  link,
+  vmState = null,
+  running,
+  runState = null,
+  lastTool = null,
+  approvalsPending = null,
+}: {
+  link: Link;
+  vmState?: string | null;
+  running: boolean;
+  runState?: string | null;
+  lastTool?: string | null;
+  approvalsPending?: number | null;
+}) {
+  const view = deriveStatus({
+    daemon:
+      link === "online"
+        ? { reachable: true, lastSeenMs: 900 }
+        : link === "auth"
+          ? { reachable: false, lastSeenMs: null, auth: true }
+          : link === "offline"
+            ? { reachable: false, lastSeenMs: null }
+            : null,
+    vm: vmState ? { state: vmState } : null,
+    agent: { running, runState, lastTool },
+    approvals: approvalsPending === null ? null : { pending: approvalsPending },
+  });
+  const agent = view.nodes.find((n) => n.id === "agent");
+  const approvals = view.nodes.find((n) => n.id === "approvals");
+  const blocked =
+    runState === "human-control" ||
+    runState === "waiting-approval" ||
+    runState === "paused" ||
+    runState === "error" ||
+    (approvalsPending ?? 0) > 0;
+  if (!agent || (!running && !blocked)) return null;
+
+  const tone: StatusTone = approvals?.tone === "warn" ? "warn" : agent.tone;
+  const label =
+    (approvalsPending ?? 0) > 0 ? view.pill.label : agent.label;
+  const detail = (approvalsPending ?? 0) > 0 ? view.pill.detail : agent.detail;
+  const dotTone = tone === "ok" ? "on" : tone === "warn" || tone === "danger" ? "warn" : "off";
+
+  return (
+    <div
+      role="status"
+      aria-label={`${label}. ${detail}`}
+      className="glass flex h-8 flex-none items-center gap-2 rounded-xl px-3 text-[11.5px]"
+    >
+      <i
+        className={`dot ${running || blocked ? "dot-live" : ""}`}
+        data-tone={dotTone}
+        style={DOT_COLOR[tone] ? { color: DOT_COLOR[tone] } : undefined}
+      />
+      <span className="font-medium text-white/85">{label}</span>
+      <span className="min-w-0 truncate text-white/45">{detail}</span>
+      <span className="ml-auto flex-none font-mono text-[10px] text-white/30">{view.headline}</span>
+    </div>
+  );
+}
diff --git a/apps/winkit/src/components/TopBar.tsx b/apps/winkit/src/components/TopBar.tsx
index 5551a18..314bfe5 100644
--- a/apps/winkit/src/components/TopBar.tsx
+++ b/apps/winkit/src/components/TopBar.tsx
@@ -2,27 +2,71 @@
 
 import { Layers, Search, Settings2, Sparkles } from "lucide-react";
 import type { DaemonState, Link } from "@/lib/daemon";
+import { deriveStatus, type StatusSignals, type StatusTone } from "@/lib/statusView";
 import { AccountButton } from "./AuthModal";
 import { updateSettings, type Settings } from "@/lib/settings";
 
 export type SettingsTab = "model" | "compute" | "tools" | "account";
 
-type Tone = "on" | "warn" | "off";
-
-function status(s: Settings, link: Link, state: DaemonState | null): { tone: Tone; label: string; detail: string } {
-  const host = state?.host;
-  const machine = host ? `${host.platform === "darwin" ? "Mac" : host.platform === "win32" ? "Windows" : "Linux"} · ${host.cores} cores` : "No compute paired";
-  if (link === "unpaired") return { tone: "off", label: "Connect compute", detail: "Pair a machine to run the VM" };
-  if (link === "auth") return { tone: "warn", label: "Re-pair", detail: "The pairing token expired" };
-  if (link === "offline") return { tone: "off", label: "Offline", detail: `Daemon unreachable at ${s.daemonUrl}` };
-  const vm = state?.vm ?? "off";
-  if (vm === "running") return { tone: "on", label: "VM running", detail: machine };
-  if (vm === "paused") return { tone: "warn", label: "VM paused", detail: machine };
-  if (vm === "building") return { tone: "warn", label: "Building VM", detail: state?.build || machine };
-  if (vm === "starting") return { tone: "warn", label: "Starting VM", detail: machine };
-  return { tone: "off", label: "VM off", detail: machine };
+/**
+ * Adapter: real polled shapes (Link + DaemonState + agent run signal) →
+ * canonical statusView signals (P0-1: one vocabulary for TopBar/Telemetry/
+ * VmScreen/radar). Divergences from statusView inputs, handled here:
+ *  - link "unpaired" has no canonical equivalent → caller special-cases it.
+ *  - dockerRuntime "unavailable" → "down" (canonical danger; port alone
+ *    would read it as unknown).
+ *  - approvals/preview stay null until their polls are lifted out of
+ *    VmScreen/PreviewPane (follow-up; pill precedence is unaffected).
+ */
+function signalsFor(
+  link: Link,
+  state: DaemonState | null,
+  lastSeenMs: number | null,
+  run?: { running: boolean; runState?: string; lastTool?: string } | null,
+): StatusSignals {
+  const diskFreePct =
+    state?.diskQuota?.usedPct != null
+      ? 100 - state.diskQuota.usedPct
+      : state?.vmStats.diskTotal
+        ? Math.round(100 * (1 - state.vmStats.diskUsed / state.vmStats.diskTotal))
+        : null;
+  return {
+    daemon:
+      link === "online"
+        ? { reachable: true, lastSeenMs }
+        : link === "auth"
+          ? { reachable: false, lastSeenMs, auth: true }
+          : link === "offline"
+            ? { reachable: false, lastSeenMs }
+            : null,
+    docker: state?.dockerRuntime
+      ? {
+          status: state.dockerRuntime.status === "unavailable" ? "down" : state.dockerRuntime.status,
+          provider: state.dockerRuntime.provider,
+          error: state.dockerRuntime.error,
+        }
+      : state
+        ? { status: state.docker ? "running" : "stopped", error: state.dockerError || undefined }
+        : null,
+    vm: state ? { state: state.vm, detail: state.build || undefined } : null,
+    agent: run ?? null,
+    approvals: null,
+    preview: null,
+    context: state?.context ? { pct: state.context.usedPct } : null,
+    disk: {
+      freePct: diskFreePct,
+      exceeded: state?.diskQuota?.exceeded,
+      paused: state?.diskQuota?.paused,
+    },
+  };
 }
 
+const DOT_COLOR: Partial<Record<StatusTone, string>> = {
+  danger: "#f87171",
+  unknown: "rgb(148 163 184)",
+  idle: "rgb(255 255 255 / 0.25)",
+};
+
 function BrandMark() {
   return (
     <svg width="22" height="22" viewBox="0 0 26 26" fill="none" aria-hidden className="flex-none">
@@ -44,6 +88,8 @@ export function TopBar({
   s,
   link,
   state,
+  lastSeenMs = null,
+  run = null,
   open,
   onAccount,
   onPalette,
@@ -51,12 +97,32 @@ export function TopBar({
   s: Settings;
   link: Link;
   state: DaemonState | null;
+  /** ms since last successful daemon poll (statusView stale input). */
+  lastSeenMs?: number | null;
+  /** Agent run signal for the pill's run-aware label (agent running/paused). */
+  run?: { running: boolean; runState?: string; lastTool?: string } | null;
   open: (t: SettingsTab) => void;
   onAccount: () => void;
   /** Opens the global command palette (⌘K). */
   onPalette: () => void;
 }) {
-  const st = status(s, link, state);
+  // Unpaired has no canonical statusView state — keep the old call-to-action.
+  const unpaired = link === "unpaired";
+  const view = unpaired ? null : deriveStatus(signalsFor(link, state, lastSeenMs, run));
+  const host = state?.host;
+  const machine = host
+    ? `${host.platform === "darwin" ? "Mac" : host.platform === "win32" ? "Windows" : "Linux"} · ${host.cores} cores`
+    : "No compute paired";
+  const st = {
+    tone: (unpaired ? "idle" : view!.pill.tone) as StatusTone,
+    label: unpaired ? "Connect compute" : view!.pill.label,
+    detail: unpaired
+      ? "Pair a machine to run the VM"
+      : link === "online"
+        ? `${view!.pill.detail} · ${machine}`
+        : view!.pill.detail,
+  };
+  const dotTone = st.tone === "ok" ? "on" : st.tone === "warn" || st.tone === "danger" ? "warn" : "off";
   const workspace = s.workspaceId || "default";
 
   return (
@@ -84,8 +150,8 @@ export function TopBar({
           title={st.detail}
           aria-label={`Compute status: ${st.label}. ${st.detail}`}
         >
-          <i className="dot" data-tone={st.tone} />
-          <span className="hidden text-white/70 sm:inline">{st.label}</span>
+          <i className="dot" data-tone={dotTone} style={DOT_COLOR[st.tone] ? { color: DOT_COLOR[st.tone] } : undefined} />
+          <span className="text-white/70">{st.label}</span>
         </button>
 
         <div
diff --git a/apps/winkit/src/components/Workspace.tsx b/apps/winkit/src/components/Workspace.tsx
index 194960b..b63208a 100644
--- a/apps/winkit/src/components/Workspace.tsx
+++ b/apps/winkit/src/components/Workspace.tsx
@@ -38,6 +38,7 @@ import { SessionHistory } from "./SessionHistory";
 import { SplitHandle } from "./SplitHandle";
 import { Telemetry } from "./Telemetry";
 import { TopBar, type SettingsTab } from "./TopBar";
+import { RunPill } from "./RunPill";
 import { VmScreen } from "./VmScreen";
 import { PreviewPane } from "./PreviewPane";
 
@@ -278,7 +279,7 @@ function AttributeStudio({ v2, open, lastTurn }: { v2: SettingsV2; open: (t: Set
 
 export default function Workspace() {
   const s = useSettings();
-  const { state, link, hist, rate, refresh } = useDaemon(s);
+  const { state, link, hist, rate, refresh, lastSeenMs } = useDaemon(s);
   const agent = useAgent(undefined, { onVmReset: refresh });
   const v2 = useSettingsV2();
   const [accountOpen, setAccountOpen] = useState(false);
@@ -554,6 +555,14 @@ export default function Workspace() {
   const showError =
     !!errorInfo &&
     !(linkInfo && (errorInfo.kind === "daemon-unreachable" || errorInfo.kind === "auth-expired" || errorInfo.kind === "auth-required"));
+  // Run signal for the canonical status pill (TopBar) / run pill (RunPill):
+  // runState is derived from the newest log entry (thinking vs running).
+  const lastEntry = [...agent.entries].reverse().find((e) => e.tag || e.text);
+  const runSignal = {
+    running: agent.running,
+    runState: agent.running ? (lastEntry?.kind === "thinking" ? "thinking" : "running") : "idle",
+    lastTool: lastEntry?.tag,
+  };
   const bannerAction = (info: NonNullable<typeof linkInfo>) => () => {
     const primary = [...info.actions].reverse().find((a) => a.kind === "primary") ?? info.actions[0];
     if (primary?.id === "re-pair") setTab("compute");
@@ -567,7 +576,8 @@ export default function Workspace() {
     <>
       <LoadingScreen />
       <div className="flex h-dvh flex-col gap-3 p-4 pt-3 max-lg:h-auto max-lg:min-h-dvh">
-        <TopBar s={s} link={link} state={state} open={open} onAccount={() => setAccountOpen(true)} onPalette={() => setPaletteOpen(true)} />
+        <TopBar s={s} link={link} state={state} lastSeenMs={lastSeenMs} run={runSignal} open={open} onAccount={() => setAccountOpen(true)} onPalette={() => setPaletteOpen(true)} />
+        <RunPill link={link} vmState={state?.vm ?? null} running={agent.running} runState={runSignal.runState} lastTool={runSignal.lastTool ?? null} />
         {linkInfo && dismissedLink !== linkKey && (
           <ErrorBanner info={linkInfo} onAction={bannerAction(linkInfo)} onDismiss={() => setDismissedLink(linkKey)} />
         )}
diff --git a/apps/winkit/src/lib/daemon.ts b/apps/winkit/src/lib/daemon.ts
index 0be60a5..8ab2dd4 100644
--- a/apps/winkit/src/lib/daemon.ts
+++ b/apps/winkit/src/lib/daemon.ts
@@ -395,6 +395,10 @@ export function useDaemon(s: Settings) {
     sRef.current = s;
   }, [s]);
   const [nonce, setNonce] = useState(0);
+  // Age of the last successful poll (P0-2): on poll failure the last-known
+  // DaemonState is KEPT (not nulled) and consumers read stale vs offline
+  // from this age via statusView (src/lib/statusView.ts).
+  const [lastGoodAt, setLastGoodAt] = useState<number | null>(null);
   const refresh = useCallback(() => setNonce((n) => n + 1), []);
   const route = useComputeRoute();
 
@@ -408,6 +412,7 @@ export function useDaemon(s: Settings) {
         const { state: st, rtt } = await fetchState(sRef.current);
         if (!alive) return;
         setState(st);
+        setLastGoodAt(Date.now());
         setLink("online");
         const v = st.vmStats;
         const now = performance.now();
@@ -435,7 +440,8 @@ export function useDaemon(s: Settings) {
         }));
       } catch (e) {
         if (!alive) return;
-        setState(null);
+        // Keep the last-known state: statusView caps its nodes to
+        // unknown/"Last known · …" while stale instead of flashing offline.
         setLink((e as Error).message === "auth" ? "auth" : "offline");
       }
       if (alive) timer = setTimeout(poll, 1800);
@@ -448,7 +454,16 @@ export function useDaemon(s: Settings) {
   }, [s.daemonToken, s.daemonUrl, nonce, route]);
 
   const paired = route === "vps" || !!s.daemonToken;
-  return { state: paired ? polledState : null, link: paired ? polledLink : "unpaired", hist, rate, refresh, route };
+  return {
+    state: paired ? polledState : null,
+    link: paired ? polledLink : "unpaired",
+    hist,
+    rate,
+    refresh,
+    route,
+    /** ms since the last successful poll (null = never); feed statusView. */
+    lastSeenMs: paired && lastGoodAt !== null ? Date.now() - lastGoodAt : null,
+  };
 }
 
 /* ───────────── Phase D: HITL takeover, approvals, contexts, plugins ───────────── */
diff --git a/apps/winkit/src/lib/statusView.ts b/apps/winkit/src/lib/statusView.ts
new file mode 100644
index 0000000..6237a15
--- /dev/null
+++ b/apps/winkit/src/lib/statusView.ts
@@ -0,0 +1,553 @@
+/**
+ * 54-statusview.ts — WINKIT canonical status vocabulary, TypeScript port
+ * (STATUSVIEW PORT BUILDER-54). Faithful port of sprint/18-statusview.mjs:
+ * same input/output shapes, tone vocabulary, precedence ladder and stale
+ * rules. `deriveStatus` returns EXACTLY the .mjs shape — parity is proven
+ * by sprint/54-statusview.parity.mjs (deepStrictEqual over the 16-case
+ * 18-statusview matrix). Merge target: src/lib/statusView.ts
+ * (see sprint/54-statuspatch.md).
+ *
+ * This is the P0-1/P0-2 core from sprint/03-design.md: ONE mapper behind
+ * TopBar, Telemetry, VmScreen and the radar, with stale≠idle, approvals
+ * outranking ok, downstream last-known capping, missing→unknown.
+ *
+ * ── Mapping: real src shapes today → this port ───────────────────────────
+ * Grepped call sites (2026-12, post-41 tree): TopBar local `status()` +
+ * local `Tone = "on"|"warn"|"off"`; Telemetry local `STATUS` record;
+ * VmScreen `live`/`working` derivations; `useDaemon` in src/lib/daemon.ts
+ * (sole consumer: Workspace). Mapping/d divergences:
+ *
+ *   existing name/shape                 → here
+ *   ─────────────────────────────────────────────────────────────────────
+ *   Tone ("on"|"warn"|"off", TopBar)    → StatusTone (ok|warn|danger|idle|
+ *                                        unknown); `Tone` alias exported.
+ *                                        on≈ok, warn≈warn, off≈idle|unknown
+ *                                        (danger has no old equivalent).
+ *   Link ("unpaired"|"offline"|"auth"|  → daemon signal (adapter in
+ *     "online", daemon.ts)               Patch B): online→reachable:true;
+ *                                        offline→reachable:false+age;
+ *                                        auth→reachable:false,auth:true;
+ *                                        unpaired→NO canonical equivalent
+ *                                        (divergence: canonical reads
+ *                                        unknown; Patch B TopBar keeps its
+ *                                        "Connect compute" special case).
+ *   DaemonState.t (epoch ms)            → lastSeenMs is an AGE (ms since
+ *                                        last good poll), not epoch — the
+ *                                        .mjs contract, kept for purity.
+ *                                        Patch B useDaemon supplies the age.
+ *   DaemonState.docker/dockerRuntime    → docker signal; status
+ *                                        "unavailable" (real type) maps to
+ *                                        tone unknown in the port — Patch B
+ *                                        adapter translates it to "down".
+ *   DaemonState.vm / .build             → vm {state, detail}
+ *   DaemonState.context.usedPct         → context.pct (direct)
+ *   DaemonState.diskQuota.usedPct /     → disk.freePct (adapter computes
+ *     vmStats.diskUsed/diskTotal         100−used; port also accepts
+ *                                        usedPct directly, as the .mjs did)
+ *   HitlStatus.approvals (VmScreen)     → approvals.pending (count of
+ *                                        status==="pending"; lifting that
+ *                                        poll out of VmScreen is follow-up)
+ *   PreviewPort[] (/api/preview/ports)  → preview {port, ports}
+ *   MachineStatus + fleet profile       → machines[] {id,name,link,vm}
+ *     (machines.ts: shapeMachineStatus    (id/name come from the profile,
+ *      has no id/name)                    not from MachineStatus)
+ *   useAgent().running (boolean) +      → agent {running, runState,
+ *     entry tags; RunStatus (daemon run   lastTool}; runState extends the
+ *     lifecycle)                          real RunStatus with thinking /
+ *                                        waiting-approval / human-control
+ *                                        (Patch C derives it from entries)
+ *
+ * Canonical contract: pure, no DOM/clock/I/O, no input mutation.
+ * Tone vocabulary is exactly ok|warn|danger|idle|unknown.
+ * Unknown-input boundary: every signal field is narrowed through
+ * `num`/`str`/`word`/`clampPct` (typed `unknown` in, validated out) —
+ * no `any` anywhere in this file.
+ */
+
+export type StatusTone = "ok" | "warn" | "danger" | "idle" | "unknown";
+
+/** @deprecated alias matching TopBar's pre-existing local `Tone` name. */
+export type Tone = StatusTone;
+
+export type StatusActionId =
+  | "start-vm"
+  | "settings:compute"
+  | "reconnect"
+  | "resume-agent"
+  | "focus:log"
+  | "focus:approvals"
+  | "preview:live"
+  | "inspector:context";
+
+export type StatusNode = {
+  id: string;
+  label: string;
+  tone: StatusTone;
+  detail: string;
+  action: StatusActionId;
+  core?: boolean;
+};
+
+export type StatusPill = {
+  tone: StatusTone;
+  label: string;
+  detail: string;
+  dot: StatusTone;
+};
+
+export type StatusView = {
+  pill: StatusPill;
+  nodes: StatusNode[];
+  headline: string;
+  sweep: boolean;
+  stale: boolean;
+};
+
+export type DaemonSignalInput = {
+  reachable?: boolean | null;
+  /** AGE in ms of the last successful poll (now − lastGoodAt); null = never. */
+  lastSeenMs?: number | null;
+  auth?: boolean;
+};
+
+export type DockerSignalInput =
+  | boolean
+  | string
+  | {
+      status?: string | null;
+      state?: string | null;
+      provider?: string | null;
+      error?: string | null;
+      running?: boolean;
+    }
+  | null
+  | undefined;
+
+export type VmSignalInput =
+  | string
+  | {
+      state?: string | null;
+      status?: string | null;
+      detail?: string | null;
+      /** DaemonState.build — accepted as alias for detail, as in the .mjs. */
+      build?: string | null;
+    }
+  | null
+  | undefined;
+
+export type AgentRunState =
+  | "running"
+  | "thinking"
+  | "waiting-approval"
+  | "human-control"
+  | "paused"
+  | "idle"
+  | "completed"
+  | "error"
+  | "stopped";
+
+export type AgentSignalInput = {
+  running?: boolean | null;
+  runState?: AgentRunState | string | null;
+  state?: string | null;
+  lastTool?: string | null;
+  last_tool?: string | null;
+} | null | undefined;
+
+export type MachineSignalInput = {
+  id?: string | null;
+  name?: string | null;
+  link?: string | null;
+  vm?: string | null;
+  state?: string | null;
+};
+
+export type StatusSignals = {
+  daemon?: DaemonSignalInput | null;
+  docker?: DockerSignalInput;
+  vm?: VmSignalInput;
+  agent?: AgentSignalInput;
+  approvals?: { pending?: number | null } | null;
+  preview?: { port?: number | null; ports?: readonly number[] | null; error?: string | null } | null;
+  context?: { pct?: number | null } | null;
+  disk?: {
+    freePct?: number | null;
+    usedPct?: number | null;
+    exceeded?: boolean;
+    paused?: boolean;
+  } | null;
+  machines?: readonly MachineSignalInput[] | null;
+};
+
+export const OFFLINE_AFTER_MS = 30_000;
+export const CONTEXT_WARN_PCT = 70;
+export const CONTEXT_DANGER_PCT = 90;
+export const DISK_FREE_WARN_PCT = 20;
+export const DISK_FREE_DANGER_PCT = 5;
+export const MAX_MACHINE_NODES = 6;
+
+const TONES: ReadonlySet<string> = new Set(["ok", "warn", "danger", "idle", "unknown"]);
+
+/** 3000 → "3s" · 90000 → "1m 30s" · 3661000 → "1h 1m" · null/NaN → null */
+export function formatAge(ms: unknown): string | null {
+  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
+  const s = Math.round(ms / 1000);
+  if (s < 60) return `${s}s`;
+  const m = Math.floor(s / 60);
+  if (m < 60) return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
+  const h = Math.floor(m / 60);
+  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
+}
+
+/* ── boundary helpers: unknown in, validated primitives out ──────────────── */
+
+const num = (v: unknown): number | null =>
+  typeof v === "number" && Number.isFinite(v) ? v : null;
+const str = (v: unknown): string | null =>
+  typeof v === "string" && v.trim() ? v.trim() : null;
+const word = (v: unknown): string | null => {
+  const s = str(v);
+  return s ? s.toLowerCase() : null;
+};
+const clampPct = (v: unknown): number | null => {
+  const n = num(v);
+  return n === null ? null : Math.max(0, Math.min(100, Math.round(n)));
+};
+const isRecord = (v: unknown): v is Record<string, unknown> =>
+  typeof v === "object" && v !== null;
+
+/* ── signal normalisers (tolerant reads, as in the .mjs) ─────────────────── */
+
+type DaemonKind = "online" | "stale" | "offline" | "auth" | "unknown";
+type DaemonSignal = { kind: DaemonKind; ageMs: number | null; auth: boolean };
+
+function daemonSignal(input: StatusSignals): DaemonSignal {
+  const d: unknown = input.daemon;
+  if (!isRecord(d)) return { kind: "unknown", ageMs: null, auth: false };
+  const ageMs = num(d["lastSeenMs"]);
+  const auth = d["auth"] === true;
+  if (d["reachable"] === true) return { kind: "online", ageMs, auth };
+  if (d["reachable"] === false) {
+    if (auth) return { kind: "auth", ageMs, auth };
+    if (ageMs !== null && ageMs <= OFFLINE_AFTER_MS) return { kind: "stale", ageMs, auth };
+    return { kind: "offline", ageMs, auth };
+  }
+  return { kind: "unknown", ageMs, auth };
+}
+
+type DockerSignal = { status: string | null; provider: string | null; error: string | null };
+
+function dockerSignal(input: StatusSignals): DockerSignal {
+  const d: unknown = input.docker;
+  if (d === true) return { status: "running", provider: null, error: null };
+  if (d === false) return { status: "stopped", provider: null, error: null };
+  if (typeof d === "string") return { status: word(d), provider: null, error: null };
+  if (isRecord(d)) {
+    const statusWord = word(d["status"] ?? d["state"]);
+    return {
+      status: statusWord ?? (d["running"] === true ? "running" : d["running"] === false ? "stopped" : null),
+      provider: str(d["provider"]),
+      error: str(d["error"]),
+    };
+  }
+  return { status: null, provider: null, error: null };
+}
+
+type VmSignal = { state: string | null; detail: string | null };
+
+function vmSignal(input: StatusSignals): VmSignal {
+  const v: unknown = input.vm;
+  if (typeof v === "string") return { state: word(v), detail: null };
+  if (isRecord(v)) return { state: word(v["state"] ?? v["status"]), detail: str(v["detail"] ?? v["build"]) };
+  return { state: null, detail: null };
+}
+
+type AgentSignal = { running: boolean | null; runState: string | null; lastTool: string | null };
+
+function agentSignal(input: StatusSignals): AgentSignal {
+  const a: unknown = input.agent;
+  if (!isRecord(a)) return { running: null, runState: null, lastTool: null };
+  return {
+    running: typeof a["running"] === "boolean" ? a["running"] : null,
+    runState: word(a["runState"] ?? a["state"]),
+    lastTool: str(a["lastTool"] ?? a["last_tool"]),
+  };
+}
+
+type PreviewSignal = { port: number | null; count: number | null; error: string | null; known: boolean };
+
+function previewSignal(input: StatusSignals): PreviewSignal {
+  const p: unknown = input.preview;
+  if (!isRecord(p)) return { port: null, count: null, error: null, known: false };
+  const portsRaw: unknown = p["ports"];
+  const ports: number[] = Array.isArray(portsRaw)
+    ? portsRaw.map((x: unknown) => num(x)).filter((n: number | null): n is number => n !== null)
+    : [];
+  const port = num(p["port"]) ?? ports[0] ?? null;
+  return { port, count: port !== null ? Math.max(1, ports.length) : 0, error: str(p["error"]), known: true };
+}
+
+/* ── the mapper ───────────────────────────────────────────────────────────── */
+
+/**
+ * deriveStatus(signals) → { pill, nodes, headline, sweep, stale }
+ * Pure: same input → same output, no Date/Math.random, no mutation of input.
+ */
+export function deriveStatus(input: StatusSignals | null | undefined): StatusView {
+  const sig: StatusSignals = input && typeof input === "object" ? input : {};
+  const daemon = daemonSignal(sig);
+  const docker = dockerSignal(sig);
+  const vm = vmSignal(sig);
+  const agent = agentSignal(sig);
+  const preview = previewSignal(sig);
+  const approvalsPending = num(sig.approvals?.pending);
+  const diskUsed = num(sig.disk?.usedPct);
+  const diskFree = clampPct(sig.disk?.freePct ?? (diskUsed !== null ? 100 - diskUsed : null));
+  const contextPct = clampPct(sig.context?.pct);
+  const diskBad = sig.disk?.exceeded === true || sig.disk?.paused === true;
+
+  const daemonDown = daemon.kind === "stale" || daemon.kind === "offline" || daemon.kind === "auth";
+  const daemonAge = formatAge(daemon.ageMs);
+
+  /* Downstream nodes report last-known values honestly while daemon is down:
+     a would-be "ok" becomes "unknown" — fresh-looking green is a lie (rule 2). */
+  const cap = (tone: StatusTone, detail: string): { tone: StatusTone; detail: string } => {
+    if (!daemonDown) return { tone, detail };
+    return { tone: tone === "ok" ? "unknown" : tone, detail: detail ? `Last known · ${detail}` : "Last known state" };
+  };
+  const node = (
+    id: string, label: string, tone: StatusTone, detail: string,
+    action: StatusActionId, extra: { core?: boolean } = {},
+  ): StatusNode => ({
+    id, label, tone: TONES.has(tone) ? tone : "unknown", detail, action, ...extra,
+  });
+
+  /* ── nodes, fixed order ─────────────────────────────────────────────── */
+
+  const vmWord: string | null = vm.state === "off" || vm.state === "stopped" ? "off" : vm.state;
+  const vmToneMap: Record<string, StatusTone> = {
+    running: "ok", paused: "warn", building: "warn", starting: "warn", off: "idle", error: "danger",
+  };
+  const vmCapped = cap(vmToneMap[vmWord ?? ""] ?? "unknown",
+    vm.detail ?? (vmWord === "running" ? "Linux VM is up" : vmWord === "paused" ? "VM is paused" :
+      vmWord === "building" || vmWord === "starting" ? "VM is coming up" : vmWord === "error" ? "VM failed to start" :
+      vmWord === "off" ? "Daemon is reachable, VM is stopped" : "No VM signal yet"));
+  const vmNode = node(
+    "vm",
+    vm.state ? `VM · ${vmWord}` : "VM · unknown",
+    vmCapped.tone, vmCapped.detail,
+    vmWord === "off" ? "start-vm" : "settings:compute",
+    { core: true },
+  );
+
+  const daemonNode = node("daemon",
+    daemon.kind === "online" ? "Daemon · online" :
+    daemon.kind === "auth" ? "Daemon · re-pair" :
+    daemon.kind === "stale" ? `Daemon · stale ${daemonAge ? "· " + daemonAge : ""}`.trimEnd() :
+    daemon.kind === "offline" ? `Daemon · offline${daemonAge ? " · " + daemonAge : ""}` :
+    "Daemon · unknown",
+    daemon.kind === "online" ? "ok" : daemon.kind === "stale" || daemon.kind === "auth" ? "warn" :
+    daemon.kind === "offline" ? "danger" : "unknown",
+    daemon.kind === "online" ? "Polling normally" :
+    daemon.kind === "auth" ? "Pairing token was rejected — re-pair to reconnect" :
+    daemon.kind === "stale" ? `No answer for ${daemonAge ?? "a while"} — showing last known state` :
+    daemon.kind === "offline" ? `No answer${daemonAge ? " for " + daemonAge : ""} — last known state may be outdated` :
+    "No poll result yet",
+    daemon.kind === "online" ? "settings:compute" : "reconnect");
+
+  const dockerCapped = cap(
+    docker.status === "running" ? "ok" : docker.status === "starting" ? "warn" :
+    docker.status === "stopped" || docker.status === "down" ? "danger" : "unknown",
+    docker.error ?? (docker.status === "running" ? "Container runtime ready" :
+      docker.status === "starting" ? "Runtime is starting" :
+      docker.status === "stopped" || docker.status === "down" ? "Container runtime is not running" : "No runtime signal yet"));
+  const dockerNode = node("docker",
+    `Docker · ${docker.status ?? "unknown"}${docker.provider ? ` (${docker.provider})` : ""}`,
+    dockerCapped.tone, dockerCapped.detail, "settings:compute");
+
+  const runState: string | null = agent.runState;
+  const agentRunning = agent.running === true || runState === "running" || runState === "thinking";
+  const agentTone: StatusTone = runState === "error" ? "danger" :
+    runState === "human-control" || runState === "waiting-approval" || runState === "paused" ? "warn" :
+    agentRunning ? "ok" :
+    agent.running === false || ["idle", "completed", "stopped"].includes(runState ?? "") ? "idle" : "unknown";
+  const agentCapped = cap(agentTone,
+    runState === "human-control" ? "You have the desktop — resume the agent when ready" :
+    runState === "waiting-approval" ? "The agent is waiting for your approval" :
+    runState === "paused" ? "Run is paused" :
+    runState === "error" ? "The last run ended in an error" :
+    agentRunning ? (agent.lastTool ? `Last step: ${agent.lastTool}` : "Agent is working") :
+    agentTone === "idle" ? "Agent is idle" : "No agent signal yet");
+  const agentNode = node("agent",
+    runState === "human-control" ? "Agent · your control" :
+    runState === "thinking" ? "Agent · thinking" :
+    runState === "waiting-approval" ? "Agent · waiting" :
+    agentRunning ? "Agent · running" :
+    agentTone === "idle" ? "Agent · idle" :
+    agentTone === "danger" ? "Agent · error" :
+    agentTone === "warn" ? "Agent · paused" : "Agent · unknown",
+    agentCapped.tone, agentCapped.detail,
+    runState === "human-control" ? "resume-agent" : "focus:log");
+
+  const approvalsNode = node("approvals",
+    approvalsPending === null ? "Approvals · unknown" :
+    approvalsPending > 0 ? `Approvals · ${approvalsPending} pending` : "Approvals · clear",
+    approvalsPending === null ? "unknown" : approvalsPending > 0 ? "warn" : "ok",
+    approvalsPending === null ? "No HITL signal yet" :
+    approvalsPending > 0 ? (approvalsPending === 1 ? "1 tool call needs your decision" : `${approvalsPending} tool calls need your decision`) :
+    "No pending approvals",
+    "focus:approvals");
+
+  const previewCapped = cap(
+    preview.error ? "warn" : preview.port !== null ? "ok" : preview.known ? "idle" : "unknown",
+    preview.error ?? (preview.port !== null ? `Dev server on :${preview.port} — open Live Preview` :
+      preview.known ? "No dev server detected yet" : "No preview signal yet"));
+  const previewNode = node("preview",
+    preview.port !== null ? `Preview · :${preview.port}` : preview.error ? "Preview · error" :
+    preview.known ? "Preview · none" : "Preview · unknown",
+    previewCapped.tone, previewCapped.detail, "preview:live");
+
+  const contextCapped = cap(
+    contextPct === null ? "unknown" : contextPct > CONTEXT_DANGER_PCT ? "danger" : contextPct >= CONTEXT_WARN_PCT ? "warn" : "ok",
+    contextPct === null ? "No context signal yet" :
+    contextPct > CONTEXT_DANGER_PCT ? `${contextPct}% of turn budget — compaction imminent` :
+    contextPct >= CONTEXT_WARN_PCT ? `${contextPct}% of turn budget — approaching compaction` :
+    `${contextPct}% of turn budget used`);
+  const contextNode = node("context",
+    contextPct === null ? "Context · unknown" : `Context · ${contextPct}%`,
+    contextCapped.tone, contextCapped.detail, "inspector:context");
+
+  const diskTone: StatusTone = diskBad ? "danger" : diskFree === null ? "unknown" : diskFree <= DISK_FREE_DANGER_PCT ? "danger" :
+    diskFree < DISK_FREE_WARN_PCT ? "warn" : "ok";
+  const diskCapped = cap(diskTone,
+    diskBad ? "Disk quota exceeded — VM is paused" :
+    diskFree === null ? "No disk signal yet" :
+    diskFree <= DISK_FREE_DANGER_PCT ? `Only ${diskFree}% disk free` :
+    diskFree < DISK_FREE_WARN_PCT ? `${diskFree}% disk free — running low` :
+    `${diskFree}% disk free`);
+  const diskNode = node("disk",
+    diskBad ? "Disk · quota" : diskFree === null ? "Disk · unknown" : `Disk · ${diskFree}% free`,
+    diskCapped.tone, diskCapped.detail, "settings:compute");
+
+  const nodes: StatusNode[] = [vmNode, daemonNode, dockerNode, agentNode, approvalsNode, previewNode, contextNode, diskNode];
+
+  /* Outer ring: paired machines (fleet). Overflow collapses to one +n node. */
+  const machines: MachineSignalInput[] = Array.isArray(sig.machines)
+    ? sig.machines.filter((m: MachineSignalInput) => !!m && typeof m === "object")
+    : [];
+  machines.slice(0, MAX_MACHINE_NODES).forEach((m, i) => {
+    const link = word(m.link) ?? "unknown";
+    const mvm = word(m.vm ?? m.state);
+    const tone: StatusTone = link === "online" ? (mvm === "running" ? "ok" : mvm === "error" ? "danger" : "warn") :
+      link === "auth" ? "warn" : link === "offline" ? "idle" : "unknown";
+    nodes.push(node(`machine:${str(m.id) ?? i}`,
+      str(m.name) ?? `Machine ${i + 1}`,
+      tone,
+      link === "online" ? (mvm ? `Online · VM ${mvm === "off" || mvm === "stopped" ? "off" : mvm}` : "Online") :
+      link === "auth" ? "Reachable — pairing expired" : link === "offline" ? "Not reachable" : "No signal yet",
+      "settings:compute"));
+  });
+  if (machines.length > MAX_MACHINE_NODES) {
+    nodes.push(node("machine:+n", `+${machines.length - MAX_MACHINE_NODES} more`, "idle",
+      `${machines.length} machines paired — showing the first ${MAX_MACHINE_NODES}`, "settings:compute"));
+  }
+
+  /* ── pill + headline: one precedence ladder, first match wins ────────── */
+  const vmPhrase =
+    vmWord === "running" ? "VM running" : vmWord === "paused" ? "VM paused" :
+    vmWord === "building" || vmWord === "starting" ? `VM ${vmWord}` : vmWord === "off" ? "VM off" :
+    vmWord === "error" ? "VM error" : "VM unknown";
+  const pill = (tone: StatusTone, label: string, detail: string, headline: string) =>
+    ({ tone, label, detail, dot: tone, headline });
+  type PillChoice = ReturnType<typeof pill>;
+
+  let choice: PillChoice;
+  if (daemon.kind === "offline") {
+    choice = pill("danger", `Daemon offline${daemonAge ? " · " + daemonAge : ""}`, "Last known state may be outdated",
+      `Daemon offline${daemonAge ? ` for ${daemonAge}` : ""} — showing last known state (${vmPhrase.toLowerCase()}).`);
+  } else if (daemon.kind === "auth") {
+    choice = pill("warn", "Daemon · re-pair", "Pairing token was rejected",
+      "Daemon reachable, but this browser needs re-pairing.");
+  } else if (daemon.kind === "stale") {
+    choice = pill("warn", `Daemon stale · ${daemonAge ?? "?"}`, "Showing last known state",
+      `Daemon stale (${daemonAge ?? "unknown age"}) — showing last known state (${vmPhrase.toLowerCase()}).`);
+  } else if (approvalsPending !== null && approvalsPending > 0) {
+    /* Rule 3: pending approvals outrank ok/paused/building. */
+    choice = pill("warn",
+      `Approval needed · ${approvalsPending} pending`,
+      approvalsPending === 1 ? "1 tool call needs your decision" : `${approvalsPending} tool calls need your decision`,
+      `${vmPhrase}, but ${approvalsPending === 1 ? "an approval needs" : `${approvalsPending} approvals need`} you.`);
+  } else if (vmWord === "error") {
+    choice = pill("danger", "VM failed to start", vm.detail ?? "The desktop container didn't come up",
+      "VM failed to start — retry, or check disk and Docker in Compute settings.");
+  } else if (diskTone === "danger") {
+    choice = pill("danger", diskBad ? "Disk quota full" : `Disk low · ${diskFree}% free`, diskNode.detail,
+      "Disk is full — free space or raise the quota before the next run.");
+  } else if (contextPct !== null && contextPct > CONTEXT_DANGER_PCT) {
+    choice = pill("danger", `Context nearly full · ${contextPct}%`, contextNode.detail,
+      "Context is nearly full — the next turn will compact older history.");
+  } else if (runState === "human-control") {
+    choice = pill("warn", "You have control", "Resume the agent when ready",
+      "Human control: the agent is paused and waiting for you to resume it.");
+  } else if (runState === "waiting-approval") {
+    choice = pill("warn", "Agent waiting", "Waiting for your approval",
+      "The agent is waiting for your approval before continuing.");
+  } else if (vmWord === "building" || vmWord === "starting") {
+    choice = pill("warn", `VM ${vmWord}`, vm.detail ?? "Coming up…",
+      `VM ${vmWord} — the desktop will appear when it's ready.`);
+  } else if (vmWord === "paused") {
+    choice = pill("warn", "VM paused", "Desktop is paused",
+      "VM paused — resume it from the stage or Compute settings.");
+  } else if (runState === "error") {
+    choice = pill("danger", "Agent error", agentNode.detail,
+      "The last agent run ended in an error — see the log for the cause.");
+  } else if (runState === "paused") {
+    choice = pill("warn", "Agent paused", "Run is paused",
+      "Agent paused — resume from the composer or log.");
+  } else if ((docker.status === "stopped" || docker.status === "down") && vmWord !== "off" && vmWord !== null) {
+    choice = pill("danger", "Docker down", docker.error ?? "Container runtime is not running",
+      "Docker is down, so the VM can't run — start the runtime in Compute settings.");
+  } else if (contextPct !== null && contextPct >= CONTEXT_WARN_PCT) {
+    choice = pill("warn", `Context high · ${contextPct}%`, contextNode.detail,
+      `Context is at ${contextPct}% — approvals aside, compaction is approaching.`);
+  } else if (diskTone === "warn") {
+    choice = pill("warn", `Disk low · ${diskFree}% free`, diskNode.detail,
+      `Disk is running low (${diskFree}% free) — watch quota on long runs.`);
+  } else if (docker.status === "starting") {
+    choice = pill("warn", "Docker starting", "Container runtime is starting",
+      "Docker is starting — the VM can boot once the runtime is ready.");
+  } else if ((docker.status === "stopped" || docker.status === "down") && daemon.kind === "online") {
+    choice = pill("warn", "Docker down", docker.error ?? "Container runtime is not running",
+      "Daemon is up but Docker is down — start the runtime to boot the VM.");
+  } else if (agentRunning) {
+    choice = pill("ok", "Agent running", agent.lastTool ? `Last step: ${agent.lastTool}` : vmPhrase,
+      `${vmPhrase}; the agent is working${agent.lastTool ? ` — ${agent.lastTool}` : ""}.`);
+  } else if (vmWord === "running") {
+    choice = pill("ok", "VM running", docker.provider ? `Docker · ${docker.provider}` : "Desktop is up",
+      "VM running and idle — ready for the next task.");
+  } else if (vmWord === "off") {
+    /* Known-off is idle — but only because the daemon *said so* (rule 1). */
+    choice = pill("idle", "VM off", daemon.kind === "online" ? "Daemon reachable" : "Daemon silent",
+      "VM off — start it from the stage when ready.");
+  } else if (daemon.kind === "online" && docker.status === "running") {
+    choice = pill("unknown", "Status unknown", "No VM signal yet",
+      "Daemon and Docker are up, but the VM hasn't reported yet.");
+  } else {
+    /* Rule 4: no usable signals → unknown, never ok/idle. */
+    choice = pill("unknown", "Status unknown", "Waiting for the first daemon poll",
+      "Status unknown — waiting for the first daemon poll.");
+  }
+
+  const sweep = !daemonDown && (vmWord === "building" || vmWord === "starting" || agentRunning);
+  return {
+    pill: { tone: choice.tone, label: choice.label, detail: choice.detail, dot: choice.dot },
+    nodes,
+    headline: choice.headline,
+    sweep,
+    stale: daemonDown,
+  };
+}
+
+/** Aliases for call-site ergonomics; deriveStatus is the canonical name. */
+export const statusView: typeof deriveStatus = deriveStatus;
+export const buildStatusView: typeof deriveStatus = deriveStatus;


---

## Verification (BUILDER-54, temp copies only — real `src/` untouched)

- **Port typecheck:** `npx tsc --noEmit --strict --target es2022 --module nodenext --moduleResolution nodenext sprint/54-statusview.ts` → exit 0.
- **Parity:** `node --test sprint/54-statusview.parity.mjs` → 16 tests, 16 pass (full `deepStrictEqual` of `deriveStatus` vs `sprint/18-statusview.mjs` over the 18-matrix, plus `formatAge`/constants). Emit uses `--module esnext --moduleResolution bundler --skipLibCheck` (nodenext emits CJS here; see parity header).
- **Staged patch verification:** temp repo-root tree, commits A → B → C; project `tsc --noEmit -p tsconfig.json` exit 0 at **each** stage; final patched tree tests `tests/ux-polish.test.mjs tests/agent-status.test.mjs` → 11/11 pass.
- **Apply verification:** fresh copy + `git apply --check apps/winkit/sprint/54-statuspatch.md` (from repo root) clean; applied files byte-identical to the staged temp versions.
- **Known limitations:** unpaired special-case lives in TopBar (canonical gap, documented in `statusView.ts` header); approvals/preview signals are `null` in TopBar/RunPill until their polls are lifted (follow-ups above); Telemetry may display last-known numbers under an Offline label until migrated.
