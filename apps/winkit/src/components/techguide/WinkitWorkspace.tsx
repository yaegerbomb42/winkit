"use client";
import { apiPath } from "@/lib/apiBase";
import { useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowDownToLine,
  Box,
  ChevronDown,
  ChevronUp,
  Clock3,
  Compass,
  Database,
  FileText,
  FolderOpen,
  Gauge,
  KeyRound,
  Layers,
  LockKeyhole,
  Maximize2,
  Minimize2,
  Monitor,
  Moon,
  Pause,
  Play,
  Plug,
  Radio,
  RotateCcw,
  Rocket,
  Search,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Terminal,
  Timer,
  Unplug,
  X,
  Zap,
  Coins,
} from "lucide-react";
import { Mark, Display } from "./Display";
import {
  Config,
  Keys,
  Limits,
  defaults,
  dimensions,
  providers,
  resolveModelRoute,
  infer,
  dayKey,
  selectOllamaTierModel,
  localOrigin,
} from "@/techguide/router/modelRouter";
import { githubSlug, type Recipe } from "@/techguide/recipes/repoRecipe";
import type { Frame } from "@/techguide/persistence/journal";
const base: Config = {
  power: "Local Ollama",
  localVm: "Local VM",
  context: "Single context",
  oversight: "1 hour",
  permissions: "Within policy",
  effort: "Balanced",
};
const presets = [
  ["Ship App", Rocket, "#b396ff", { power: "Paid BYOK" }],
  [
    "Deep Research",
    Search,
    "#65c4ff",
    { power: "Free remote", effort: "Maximum", context: "Multiple contexts" },
  ],
  ["Overnight Builder", Moon, "#969dff", { oversight: "Overnight" }],
  [
    "Safe Assistant",
    ShieldCheck,
    "#55d6ab",
    { permissions: "Approve each action", effort: "Fast" },
  ],
  [
    "Wild Explorer",
    Compass,
    "#ffae69",
    {
      context: "Multiple contexts",
      effort: "Maximum",
      oversight: "Until done",
    },
  ],
  ["Agent Decides", Sparkles, "#bc9cff", {}],
] as const;
const fields = [
  ["power", "Power source", Zap],
  ["localVm", "Execution environment", Monitor],
  ["context", "Context", Layers],
  ["oversight", "Oversight", Clock3],
  ["permissions", "Tool permissions", ShieldCheck],
  ["effort", "Effort", Gauge],
] as const;
const initLimits: Limits = { ram: 16, task: 0, daily: 0, provider: "OpenAI" };
const path = apiPath("/api/missions/start");
async function api(body: object) {
  const r = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const d = await r.json();
  if (!r.ok) throw Error(d.error || "Journal unavailable");
  return d;
}
async function guest(
  code: string,
  action: string,
  body = {},
  signal = AbortSignal.timeout(4000),
) {
  const r = await fetch("http://127.0.0.1:47832/" + action, {
    method: "POST",
    credentials: "omit",
    redirect: "error",
    headers: {
      Authorization: "Bearer " + code,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal,
  });
  if (!r.ok) throw Error();
  return r.json();
}
function download(name: string, text: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function clock(n: number) {
  return [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60]
    .map((v) => String(v).padStart(2, "0"))
    .join(":");
}
export function WinkitWorkspace() {
  const [config, setConfig] = useState(base),
    [preset, setPreset] = useState("Agent Decides"),
    [objective, setObjective] = useState(""),
    [repo, setRepo] = useState("");
  const [keys, setKeys] = useState(defaults),
    [limits, setLimits] = useState(initLimits),
    [modal, setModal] = useState(""),
    [warning, setWarning] = useState(""),
    [code, setCode] = useState(""),
    [pair, setPair] = useState(""),
    [identity, setIdentity] = useState("");
  const [outcome, setOutcome] = useState("Idle"),
    [running, setRunning] = useState(false),
    [paused, setPaused] = useState(false),
    [seconds, setSeconds] = useState(0),
    [tokens, setTokens] = useState<number>(),
    [events, setEvents] = useState<Frame[]>([]),
    [files, setFiles] = useState<Record<string, string>>({}),
    [view, setView] = useState(""),
    [note, setNote] = useState(""),
    [expanded, setExpanded] = useState(false),
    [open, setOpen] = useState(true),
    [reserved, setReserved] = useState(0),
    [container, setContainer] = useState("");
  const control = useRef<AbortController | null>(null),
    hold = useRef(false),
    last = useRef(""),
    journal = useRef<HTMLDivElement>(null);
  const tier = selectOllamaTierModel(limits.ram),
    route = resolveModelRoute(config, keys, limits, reserved);
  function show(name: string) {
    setWarning("");
    setModal(name);
  }
  function apply(name = "Agent Decides") {
    setConfig({ ...base, ...presets.find((p) => p[0] === name)?.[3] });
    setPreset(name);
  }
  function receive(data: { events: Frame[] }) {
    setEvents((old) =>
      data.events.length >=
      (old.at(-1)?.runId === data.events[0]?.runId ? old.length : 0)
        ? data.events
        : old,
    );
  }
  useEffect(() => {
    const restore = window.setTimeout(() => {
      try {
        setKeys({
          ...defaults,
          ...JSON.parse(localStorage.getItem("winkit:keys") || "{}"),
        });
        setLimits({
          ...initLimits,
          ...JSON.parse(localStorage.getItem("winkit:limits") || "{}"),
        });
        setReserved(Number(localStorage.getItem(dayKey()) || 0));
        const runId = sessionStorage.getItem("winkit:run");
        if (runId) {
          last.current = runId;
          api({ action: "replay", runId })
            .then((d) => {
              if (last.current !== runId) return;
              receive(d);
              if (d.events.length) {
                const terminal = [...d.events]
                  .reverse()
                  .find(
                    (e) =>
                      e.payload.outcome ||
                      e.payload.state?.outcome ||
                      e.type === "Tool.Denied",
                  );
                setOutcome(
                  terminal?.payload.outcome ||
                    terminal?.payload.state?.outcome ||
                    (terminal?.type === "Tool.Denied" ? "FAILED" : "UNCERTAIN"),
                );
              }
            })
            .catch(() => setNote("Unable to replay the last journal."));
        }
      } catch {
        setNote("Local storage unavailable. Check browser privacy settings.");
      }
    }, 0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setModal("");
        setExpanded(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(restore);
      window.removeEventListener("keydown", onKey);
    };
  }, []);
  useEffect(() => {
    if (journal.current)
      journal.current.scrollTop = journal.current.scrollHeight;
  }, [events, open]);
  useEffect(() => {
    if (!pair) return;
    const t = setInterval(
      () =>
        guest(pair, "health").catch(() => {
          setPair("");
          setContainer("");
        }),
      12000,
    );
    return () => clearInterval(t);
  }, [pair]);
  async function log(
    type: string,
    receipt?: { status: number; signature: string },
  ) {
    const d = await api({
      runId: last.current,
      action: "update",
      type,
      status: receipt?.status,
      signature: receipt?.signature,
    });
    receive(d);
    return d.outcome;
  }
  async function start() {
    if (running) return;
    if (!objective.trim() && !repo.trim())
      return setNote("Describe a mission or enter a public GitHub URL.");
    let slug = "";
    if (repo.trim()) {
      try {
        slug = githubSlug(repo.trim());
      } catch {
        return setNote("Use https://github.com/owner/repo.");
      }
    }
    if (
      slug &&
      config.permissions === "Approve each action" &&
      !confirm(`Inspect the public tree and manifests of ${slug}?`)
    )
      return;
    const runId = crypto.randomUUID();
    last.current = runId;
    const ctrl = new AbortController();
    control.current = ctrl;
    hold.current = false;
    setOpen(true);
    setPaused(false);
    setTokens(undefined);
    setEvents([]);
    setFiles({});
    setView("");
    setNote("");
    setRunning(true);
    setOutcome("Running");
    setSeconds(0);
    const started = Date.now(),
      timer = setInterval(
        () => setSeconds(Math.floor((Date.now() - started) / 1000)),
        500,
      );
    const timeout =
      config.oversight === "Until done"
        ? undefined
        : setTimeout(
            () => ctrl.abort(),
            config.oversight === "Overnight"
              ? 28800000
              : config.oversight === "1 hour"
                ? 3600000
                : 600000,
          );
    async function boundary() {
      while (hold.current && !ctrl.signal.aborted)
        await new Promise((r) => setTimeout(r, 150));
      ctrl.signal.throwIfAborted();
    }
    let status = "UNCERTAIN";
    try {
      sessionStorage.setItem("winkit:run", runId);
      const d = await api({
        runId,
        repoUrl: repo.trim(),
        hasObjective: !!objective.trim(),
        identity: pair ? identity : undefined,
        config,
        approved: config.permissions === "Approve each action",
      });
      receive(d);
      await boundary();
      status = d.outcome;
      if (status === "FAILED") {
        setNote(d.summary);
        return;
      }
      const recipe: Recipe = d.recipe;
      if (recipe) {
        const text = JSON.stringify(recipe, null, 2);
        setFiles({ "recipe.json": text });
        if (config.localVm === "Local VM") {
          if (!pair) {
            await log("Device.Disconnected");
            setNote(`${d.summary} Pair a companion to run it.`);
          } else if (
            confirm(`Launch ${slug} in the paired guest?\n${recipe.devCmd}`)
          ) {
            await log("Device.Requested");
            await boundary();
            const result = await guest(
              pair,
              "run",
              { runId, slug, recipe },
              ctrl.signal,
            );
            await boundary();
            if (
              result.status >= 200 &&
              result.status < 300 &&
              result.port === recipe.defaultPort
            ) {
              status = await log("Device.Verified", result);
              setContainer(result.container);
              setNote(
                `HTTP ${result.status} · port ${result.port} · ${result.container}`,
              );
            } else {
              status = await log("Device.Failed");
              setNote(result.error || "Guest failed");
              return;
            }
          }
        } else setNote(d.summary);
      }
      if (objective.trim()) {
        status = "UNCERTAIN";
        if (!route) {
          await log("Model.Blocked");
          setNote(
            config.power === "Claude subscription"
              ? "A verified local Claude CLI adapter is required. No API fallback."
              : "No eligible model. Check API Keys and budget settings.",
          );
          return;
        }
        if (
          (route.isPaid || config.permissions === "Approve each action") &&
          !confirm(
            `Send this objective to ${route.provider} (${route.model})?${route.isPaid ? " Reserve $0.25 of this browser’s budget. Provider charges may apply." : ""}`,
          )
        ) {
          await log("Control.Stopped");
          return;
        }
        await log("Model.Requested");
        await boundary();
        const prompt =
          objective.trim() +
          (recipe
            ? "\nRepository: " + slug + "\nRecipe: " + JSON.stringify(recipe)
            : "") +
          (config.context === "Multiple contexts"
            ? "\nConsider several independent perspectives and synthesize a response."
            : "");
        try {
          const result = await infer(
            prompt,
            config,
            keys,
            limits,
            route,
            ctrl.signal,
          );
          await boundary();
          await log("Model.Received");
          setFiles((f) => ({ ...f, "response.md": result.text }));
          setView("response.md");
          if (Number.isFinite(result.tokens)) setTokens(result.tokens);
          setNote("");
        } catch {
          ctrl.signal.throwIfAborted();
          await log("Model.Unavailable");
          setNote(
            route.provider === "Ollama"
              ? `Ollama unavailable. Check ${tier.model}, the local URL and allowed origins in API Keys.`
              : "No response. Check provider access, limits and browser permissions before retrying.",
          );
        }
      }
    } catch {
      status = "UNCERTAIN";
      try {
        await log(
          ctrl.signal.aborted ? "Control.Stopped" : "Control.Interrupted",
        );
      } catch (e) { console.warn("mission journal log failed", e); }
      setNote(
        ctrl.signal.aborted
          ? "Stopped. Check any in-flight operations before retrying."
          : "Connection interrupted. Reconcile external work before retrying.",
      );
    } finally {
      clearInterval(timer);
      clearTimeout(timeout);
      setRunning(false);
      setPaused(false);
      setOutcome(status);
      setReserved(Number(localStorage.getItem(dayKey()) || 0));
    }
  }
  const visible = events.filter((e) => !e.type.startsWith("Checkpoint."));
  return (
    <>
      <header>
        <div className="brand">
          <Mark />
          Winkit
        </div>
        <span className="subtitle">Local-first AI computer</span>
        <div className="spacer" />
        <div className={"status " + outcome}>
          <i />
          {paused ? "Paused" : outcome}
        </div>
        <button className="key" onClick={() => show("API Keys")}>
          <KeyRound />
          API Keys
        </button>
        <button
          className="icon settings"
          title="Workspace settings"
          onClick={() => show("Workspace settings")}
        >
          <Settings />
        </button>
      </header>
      <main>
        <aside className="setup">
          <h2>
            <SlidersHorizontal />
            Mission setup
            <button
              className="icon end"
              title="Reset mission setup"
              disabled={running}
              onClick={() => apply()}
            >
              <RotateCcw />
            </button>
          </h2>
          <fieldset disabled={running}>
            <h3>Presets</h3>
            <div className="presets">
              {presets.map(([name, Icon, c]) => (
                <button
                  key={name}
                  aria-pressed={preset === name}
                  onClick={() => apply(name)}
                >
                  <Icon style={{ color: c }} />
                  {name}
                </button>
              ))}
            </div>
            <hr />
            <h3>Configuration</h3>
            <div className="fields">
              {fields.map(([id, name, Icon]) => (
                <label key={id}>
                  {name}
                  <div className="select">
                    <Icon />
                    <select
                      value={config[id]}
                      onChange={(e) => {
                        setPreset("");
                        setConfig({ ...config, [id]: e.target.value });
                      }}
                    >
                      {dimensions[id].map((v) => (
                        <option key={v}>{v}</option>
                      ))}
                    </select>
                    <ChevronDown />
                  </div>
                </label>
              ))}
            </div>
          </fieldset>
        </aside>
        <section className="workspace">
          <div>
            <h1>What would you like to accomplish?</h1>
            <div className="composer">
              <textarea
                disabled={running}
                maxLength={2800}
                placeholder="Describe your objective, tasks, or verification criteria..."
                value={objective}
                onChange={(e) => setObjective(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") start();
                }}
              />
              <div className="repo">
                <svg viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12 .6a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2.2c-3.4.7-4.1-1.4-4.1-1.4-.6-1.4-1.4-1.8-1.4-1.8-1.1-.8.1-.8.1-.8 1.2.1 1.9 1.3 1.9 1.3 1.1 1.8 2.8 1.3 3.5 1 .1-.8.5-1.4.8-1.7-2.7-.3-5.5-1.4-5.5-6a4.7 4.7 0 0 1 1.3-3.2c-.1-.3-.6-1.5.2-3.2 0 0 1-.4 3.3 1.2a11.4 11.4 0 0 1 6 0c2.3-1.6 3.3-1.2 3.3-1.2.8 1.7.3 2.9.2 3.2a4.7 4.7 0 0 1 1.3 3.2c0 4.6-2.8 5.7-5.5 6 .5.4.8 1.2.8 2.4v3.2c0 .3.2.7.8.6A12 12 0 0 0 12 .6" />
                </svg>
                <input
                  disabled={running}
                  placeholder="GitHub repository URL (optional)"
                  value={repo}
                  onChange={(e) => setRepo(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") start();
                  }}
                />
              </div>
            </div>
            <div className="actions">
              <button disabled={running} className="primary" onClick={start}>
                <Play fill="currentColor" />
                Start Mission
              </button>
              <button
                disabled={!running}
                title="Pause at next step"
                onClick={() => {
                  hold.current = !paused;
                  setPaused(!paused);
                  log(paused ? "Control.Resumed" : "Control.Paused").catch(() =>
                    setNote("Journal unavailable"),
                  );
                }}
              >
                {paused ? <Play /> : <Pause />}
                {paused ? "Resume" : "Pause"}
              </button>
              <button
                disabled={!running}
                onClick={() => control.current?.abort()}
              >
                <Square />
                Stop
              </button>
            </div>
            {note && (
              <p className="notice" role="status">
                {note}
              </p>
            )}
          </div>
          <div className={"panel guest " + (expanded ? "expanded" : "")}>
            <div className="bar">
              <Monitor />
              Guest display
              <span className={"connection end " + (pair ? "connected" : "")}>
                <i />
                {pair ? "Paired" : "Disconnected"}
              </span>
              <button
                className="icon"
                title="Expand or restore display"
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? <Minimize2 /> : <Maximize2 />}
              </button>
            </div>
            <div className="screen">
              {view ? (
                <div className="viewer">
                  <button
                    className="icon"
                    title="Close artifact"
                    onClick={() => setView("")}
                  >
                    <X />
                  </button>
                  <strong>{view}</strong>
                  <pre>{files[view]}</pre>
                </div>
              ) : (
                <>
                  <Display />
                  <h2>
                    {pair
                      ? container
                        ? "Guest running"
                        : "Companion paired"
                      : "No guest connected"}
                  </h2>
                  <p>
                    {pair
                      ? container
                        ? "Health check passed inside the network-isolated guest."
                        : "Enter a GitHub URL to launch a supported recipe."
                      : "Pair a local companion to run apps in an isolated guest."}
                  </p>
                  <button onClick={() => show("Local companion")}>
                    {pair ? <Unplug /> : <Plug />}
                    {pair ? "Manage companion" : "Pair companion"}
                  </button>
                </>
              )}
            </div>
          </div>
          <div className="panel journal">
            <div className="bar">
              <Terminal />
              Event journal <span className="count">{visible.length}</span>
              <button
                className="icon end"
                title="Download journal"
                disabled={!events.length}
                onClick={() =>
                  download("journal.json", JSON.stringify(events, null, 2))
                }
              >
                <ArrowDownToLine />
              </button>
              <button
                className="icon"
                title="Toggle journal"
                onClick={() => setOpen(!open)}
              >
                {open ? <ChevronDown /> : <ChevronUp />}
              </button>
            </div>
            {open && (
              <div className="logs" ref={journal}>
                {!visible.length ? (
                  <span>
                    <b>›</b> Waiting for mission start...
                    <em />
                  </span>
                ) : (
                  visible.map((e) => (
                    <div key={e.seq}>
                      <time>{new Date(e.timestamp).toLocaleTimeString()}</time>{" "}
                      <b>{e.type}</b> {String(e.payload.summary ?? "")}
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </section>
        <aside className="metrics">
          <h2>
            <Activity />
            Telemetry
          </h2>
          <dl>
            <div>
              <dt>
                <Timer />
                Elapsed time
              </dt>
              <dd>{clock(seconds)}</dd>
            </div>
            <div>
              <dt>
                <Database />
                Tokens used
              </dt>
              <dd>{tokens ?? (events.length ? "—" : "0")}</dd>
            </div>
            <div>
              <dt>
                <Coins />
                Est. cost
              </dt>
              <dd>{reserved ? "—" : "$0.00"}</dd>
            </div>
          </dl>
          <hr />
          <h3>Model routing</h3>
          <dl>
            <div>
              <dt>Provider</dt>
              <dd>
                {config.power === "Local Ollama"
                  ? "Local Ollama"
                  : route?.provider || "Not set"}
              </dd>
            </div>
            <div>
              <dt>Model</dt>
              <dd title={route?.model}>{route?.model || "—"}</dd>
            </div>
            <div>
              <dt>Fallback</dt>
              <dd>Off</dd>
            </div>
          </dl>
          <hr />
          <h3>Guardrails</h3>
          <dl>
            <div>
              <dt>Budget gate</dt>
              <dd className="strict">
                <ShieldCheck />
                Strict
              </dd>
            </div>
            <div>
              <dt>Daily budget</dt>
              <dd>${limits.daily.toFixed(2)}</dd>
            </div>
            <div>
              <dt>Task budget</dt>
              <dd>${limits.task.toFixed(2)}</dd>
            </div>
          </dl>
          <hr />
          <h2>
            <Box />
            Artifacts <span className="count">{Object.keys(files).length}</span>
          </h2>
          {!Object.keys(files).length ? (
            <div className="empty">
              <FolderOpen />
              <strong>No artifacts yet</strong>
              <p>Mission outputs will appear here.</p>
            </div>
          ) : (
            Object.entries(files).map(([name, text]) => (
              <div className="file" key={name}>
                <button onClick={() => setView(name)}>
                  <FileText />
                  {name}
                </button>
                <button
                  className="icon"
                  title="Download artifact"
                  onClick={() => download(name, text)}
                >
                  <ArrowDownToLine />
                </button>
              </div>
            ))
          )}
          <div className="private">
            <LockKeyhole />
            Keys stay on this device
          </div>
        </aside>
      </main>
      {modal && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) show("");
          }}
        >
          <section
            className="dialog"
            role="dialog"
            aria-modal="true"
            aria-label={modal}
          >
            <h2>
              {modal === "API Keys" ? (
                <KeyRound />
              ) : modal === "Local companion" ? (
                <Radio />
              ) : (
                <Settings />
              )}
              {modal}
              <button
                className="icon end"
                title="Close"
                onClick={() => show("")}
              >
                <X />
              </button>
            </h2>
            {modal === "API Keys" ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const next = Object.fromEntries(
                    new FormData(e.currentTarget),
                  ) as Keys;
                  try {
                    if (next.Ollama) localOrigin(next.Ollama);
                    localStorage.setItem("winkit:keys", JSON.stringify(next));
                    setKeys(next);
                    show("");
                  } catch {
                    setWarning("Use a loopback URL and enable local storage.");
                  }
                }}
              >
                <p>
                  Stored in this browser’s local storage, unencrypted. Keys go
                  directly to the selected provider, never to Winkit’s server.
                  Only use a trusted device.
                </p>
                {Object.keys(keys).map((k) => (
                  <label key={k}>
                    {k === "Ollama" ? "Ollama URL" : k}
                    <input
                      name={k}
                      defaultValue={keys[k as keyof Keys]}
                      autoComplete="off"
                      type={k === "Ollama" ? "url" : "password"}
                      placeholder={
                        k === "Ollama" ? defaults.Ollama : "Enter API key"
                      }
                    />
                  </label>
                ))}
                <p>
                  Free remote uses OpenRouter Free. For Ollama, allow this
                  site’s origin and pull {tier.model}.
                </p>
                <button className="primary">Save locally</button>
              </form>
            ) : modal === "Workspace settings" ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const data = new FormData(e.currentTarget);
                  const l = {
                    provider: data.get("provider") as Limits["provider"],
                    ram: Number(data.get("ram")),
                    task: Number(data.get("task")),
                    daily: Number(data.get("daily")),
                  };
                  localStorage.setItem("winkit:limits", JSON.stringify(l));
                  setLimits(l);
                  show("");
                }}
              >
                <label>
                  Local RAM (GB)
                  <input
                    required
                    type="number"
                    min="1"
                    max="4096"
                    name="ram"
                    defaultValue={limits.ram}
                  />
                </label>
                <p>
                  {tier.model} · {tier.contextWindow} context. {tier.note}
                </p>
                <label>
                  Paid BYOK provider
                  <select name="provider" defaultValue={limits.provider}>
                    {providers.map((p) => (
                      <option key={p}>{p}</option>
                    ))}
                  </select>
                </label>
                {(["daily", "task"] as const).map((k) => (
                  <label key={k}>
                    {k === "task" ? "Task" : "Daily"} budget (USD)
                    <input
                      required
                      type="number"
                      min="0"
                      max="1000"
                      step="0.01"
                      name={k}
                      defaultValue={limits[k]}
                    />
                  </label>
                ))}
                <p>
                  Paid inference requires approval. Each request reserves $0.25
                  in this browser, even on interruption. Reserved today: $
                  {reserved.toFixed(2)}. Set hard billing limits at the
                  provider.
                </p>
                <button className="primary">Save settings</button>
              </form>
            ) : pair ? (
              <>
                <p>
                  Paired to the local server at 127.0.0.1:47832. Stop the guest
                  before disconnecting.
                </p>
                <button
                  onClick={async () => {
                    try {
                      if (!(await guest(pair, "stop")).stopped) throw Error();
                      setContainer("");
                      setPair("");
                      show("");
                    } catch {
                      setWarning("Stop the companion in your local terminal.");
                    }
                  }}
                >
                  Stop guest and disconnect
                </button>
              </>
            ) : (
              <>
                <p>
                  Download the{" "}
                  <a href="/winkit-companion.mjs" download>
                    Winkit companion
                  </a>{" "}
                  on a machine with Node 22+, Git and Docker. Review it, then
                  run:
                </p>
                <pre>node winkit-companion.mjs {location.origin}</pre>
                <p>
                  For static apps, pull python:3.12-alpine first. Other stacks
                  require a local image tagged winkit-deps:&lt;tree hash&gt;
                  with dependencies installed in /tmp/app and writable by UID
                  1000. The guest runs offline. Confirm launches in your
                  terminal.
                </p>
                <label>
                  Pairing code
                  <input
                    type="password"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                  />
                </label>
                <button
                  className="primary"
                  disabled={!code}
                  onClick={async () => {
                    try {
                      const hello = await guest(code, "health");
                      if (!hello.paired || !hello.identity) throw Error();
                      setIdentity(hello.identity);
                      setPair(code);
                      setCode("");
                      show("");
                    } catch {
                      setWarning(
                        "Unable to pair. Check the code and local network permissions.",
                      );
                    }
                  }}
                >
                  Connect companion
                </button>
              </>
            )}
            {warning && <p role="alert">{warning}</p>}
          </section>
        </div>
      )}
    </>
  );
}
