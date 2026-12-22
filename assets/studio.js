/* Icons: Lucide-style stroke paths, ISC (lucide.dev); layout original, inspired by navbar/scroll galleries — no copied assets. Winkit Studio uses the root client's authenticated transport, VM and provider lifecycle. */
(() => {
  "use strict";
  const root = $("studio");
  const iconPaths = {
    history: "M3 11a9 9 0 1 1 3 8M3 5v6h6m3-4v6l3 2",
    gear: "M10 2h4l.7 2.6 2.1 1.2 2.6-.7 2 3.5-1.9 1.9v3l1.9 1.9-2 3.5-2.6-.7-2.1 1.2L14 22h-4l-.7-2.6-2.1-1.2-2.6.7-2-3.5 1.9-1.9v-3L2.6 8.6l2-3.5 2.6.7 2.1-1.2z M15.4 12a3.4 3.4 0 1 0-6.8 0 3.4 3.4 0 1 0 6.8 0",
    clip: "m21 11-9 9a6 6 0 0 1-8.5-8.5l9-9a4 4 0 0 1 5.7 5.7l-9 9a2 2 0 0 1-2.8-2.8L15 6",
    git: "M9 22v-4c-4 1.4-4-2-6-2.5M15 22v-3.7c0-1-.3-1.7-1-2.2 3.5-.4 7-1.7 7-7a5.4 5.4 0 0 0-1.6-3.8c.2-1 .2-2.3-.3-3.3-1.4 0-2.8.7-4.1 1.5a14 14 0 0 0-6 0C7.7 2.7 6.3 2 4.9 2c-.5 1-.5 2.3-.3 3.3A5.4 5.4 0 0 0 3 9.1c0 5.3 3.5 6.6 7 7-.7.5-1 1.2-1 2.2",
    clock: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2",
    down: "m6 9 6 6 6-6",
    pc: "M4 3h16q2 0 2 2v11q0 2-2 2H4q-2 0-2-2V5q0-2 2-2M12 18v3m-5 0h10",
    arrow: "M4 12h16m-7-7 7 7-7 7",
    code: "m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16",
    chart: "M4 20v-6m6 6V4m6 16V9m5 11H2",
    globe:
      "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2c-6 5-6 15 0 20 6-5 6-15 0-20",
    bug: "M6 12q0-5 6-5t6 5v3a6 6 0 1 1-12 0zM9 7V5a3 3 0 0 1 6 0v2M6 13H2m20 0h-4M7 10 3 7m14 3 4-3m-4 10 4 3m-14-3-4 3m9-8v9",
    file: "M2 7q0-2 2-2h6l2 3h8q2 0 2 2v8q0 2-2 2H4q-2 0-2-2z",
    spark: "M10 4Q11 13 19 13Q11 14 10 22Q9 14 1 13Q9 12 10 4M19 1v7m-3-3h6",
    activity: "M1 12h6l3-9 4 18 3-9h6",
    plug: "M7 9v5a5 5 0 0 0 10 0V9M5 9h14M9 3v6m6-6v6m-3 10v3",
    shield: "m12 2 9 4q0 12-9 16Q3 18 3 6zM8 12l3 3 5-6",
    close: "M6 6l12 12M6 18 18 6",
    box: "m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10",
  };
  const icon = (name) =>
    `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="${iconPaths[name]}"/></svg>`;
  const ideas = [
    ["code", "Build an app", "Build a web app that "],
    [
      "globe",
      "Research a topic",
      "Research the following topic and write a report with sources: ",
    ],
    [
      "chart",
      "Analyze data",
      "Analyze the attached data and visualize the most important trends. ",
    ],
    [
      "bug",
      "Fix a bug",
      "Find and fix the following bug, then run regression tests: ",
    ],
  ];
  const tabs = {
    v: ["VM", "pc"],
    t: ["Telemetry", "activity"],
    h: ["Thinking", "spark"],
    f: ["Files", "file"],
    o: ["Output", "box"],
    b: ["Browser", "globe"],
    c: ["Connectors", "plug"],
    a: ["Approvals", "shield"],
    s: ["Settings", "gear"],
  };
  const keys = Object.keys(tabs);
  const duration = {
    "10m": "10 min",
    "1h": "1 hour",
    overnight: "Overnight",
    "until-done": "Until done",
  };
  const options = Object.entries(duration)
    .map(([id, title]) => `<option value="${id}">${title}</option>`)
    .join("");
  const text = (v) => esc(String(v ?? ""));
  const square = (id, title, img) =>
    `<button class="square" type="button" id="${id}" title="${title}" aria-label="${title}">${icon(img)}</button>`;
  root.innerHTML = `<canvas id="sky" aria-hidden="true"></canvas>
<div class="bar"><button id="brand" aria-label="Winkit home"><svg viewBox="0 0 36 32" fill="none" aria-hidden="true"><path d="M3 7l6 18 8-18 6 18 10-18" stroke="currentColor" stroke-width="6" stroke-linejoin="round" stroke-linecap="round"/></svg>Winkit</button><nav class="topnav" aria-label="Primary"><button data-nav="task">Task</button><button data-nav="v">VM</button><button data-nav="t">Telemetry</button><button data-nav="o">Output</button></nav><span class="spacer"></span><span class="live-dot" title="Local-first"></span><button id="new-task" hidden>+ New mission</button><button id="studio-runs">${icon("history")}<span>History</span></button><span class="sep"></span>${square("preferences", "Settings (S)", "gear")}</div>
<main id="landing"><aside id="home-mission-left" aria-label="Mission objective plan and history"><h3>Objective</h3><p id="home-objective">No mission yet — type one in the bar.</p><h3>Plan</h3><ol id="home-plan"><li>Waiting for your mission</li></ol><h3>History</h3><button id="home-history" type="button">Saved missions</button></aside><section id="mission-center-col"><section id="task-col"><p class="eyebrow">Start it · walk away · no human watching required</p><h1>What would you like to accomplish?</h1><p id="tagline">Set how long it works — 10 minutes, overnight, or until done — the effort, and what you are shipping. Winkit checks in on your schedule, asks only for consequential actions, recovers from stalls, and delivers verified or UNCERTAIN. Control your agent, not be surprised. No setup to start.</p>
<form id="compose" novalidate><textarea id="prompt" rows="3" placeholder="Describe your mission… GitHub link, files, or objective" aria-label="Mission objective" required></textarea><div id="attachments"></div>
<div id="tools">${square("attach", "Attach files", "clip")}<input type="file" id="upload" multiple hidden>${square("repo", "Attach GitHub repository", "git")}<span class="sep"></span>
<label class="chip" title="Run for">${icon("clock")}<span id="length-label"></span>${icon("down")}<select id="length-choice" aria-label="Run for">${options}</select></label>
<button class="chip" id="runtime" type="button" title="Choose runtime">${icon("pc")}<span id="engine-label">Autonomous · Local VM</span>${icon("down")}</button>
<span class="spacer"></span><button id="studio-start" title="Start (⌘ / Ctrl + Enter)">Start mission ${icon("arrow")}</button></div></form>
<div id="note" role="status"></div></section><aside id="vm-card" aria-label="Your VM screen"><div class="vm-head"><span id="vm-dot" aria-hidden="true"></span><strong>Your VM</strong><span id="vm-state">Not paired yet</span><span class="spacer"></span><button id="vm-open" type="button">Open</button></div><div id="landing-vm-host"></div><p id="vm-caption">Your agent's computer, live and never faked — there when you want it, never required. Start now, walk away, pair your machine anytime.</p><div id="replay-strip"><button id="replay-open" type="button">Replay &amp; checkpoints</button><span id="replay-state" role="status">Every run saves a checkpoint journal you can replay step by step.</span></div></aside></section><aside id="home-mission-right" aria-label="Telemetry artifacts and approvals"><h3>Telemetry</h3><div id="home-telemetry">Idle — no run yet, nothing counted.</div><h3>Artifacts</h3><div id="home-artifacts">No artifacts yet.</div><h3>Approvals</h3><div id="home-approvals">None pending.</div></aside><div id="landing-choices" aria-label="Control your agent options"></div><details id="advanced"><summary>Advanced</summary><div class="row" id="ideas">${ideas.map(([img, label], i) => `<button class="pill" data-idea="${i}">${icon(img)}${label}</button>`).join("")}</div><button class="pill" id="choices-summary" type="button"></button><section id="blocks" aria-label="What Winkit can do">${[["pc","Walk away","No human watching required. Check-ins, recovery, verified delivery.","v"],["git","GitHub → running app","Paste a repo, get a working preview.","repo"],["activity","Live telemetry","Tokens, time, tools, files — every step.","t"],["shield","Approvals only when consequential","Destructive, external, send, or spend actions ask you. Everything else runs.","a"]].map(([i,t,d,a])=>`<button class="block reveal" data-block="${a}">${icon(i)}<strong>${t}</strong><span>${d}</span></button>`).join("")}</section></details></main>
<div id="deck" hidden><div class="row" id="statusline"><span class="mission-kicker">MISSION</span><span id="readout" role="status"></span><span id="outcome" class="outcome"></span><button id="toggle-run" hidden>Pause</button><button id="stop-run" hidden>Stop</button></div>
<div id="mission-shell"><aside id="mission-left"><h3>Objective</h3><p id="mission-objective">No mission yet.</p><h3>Plan</h3><ol id="mission-plan"><li>Waiting</li></ol><h3>History</h3><button id="mission-history" type="button">Saved missions</button></aside><section id="mission-center"><form id="direct-form"><input id="direct-input" placeholder="Queue the next instruction…" aria-label="Direct instruction"><button>Queue next</button></form>
<nav id="tabs" aria-label="Workspace panes">${keys.map((k) => `<button data-pane="${k}" title="${tabs[k][0]} (${k.toUpperCase()})">${icon(tabs[k][1])}${tabs[k][0]}${k === "a" ? '<span id="badge"></span>' : ""}</button>`).join("")}</nav>
<div id="grid">${keys.map((k) => `<article hidden class="pane" id="pane-${k}"><h3>${icon(tabs[k][1])}${tabs[k][0]}<span class="spacer"></span><button data-pane="${k}" aria-label="Close ${tabs[k][0]}">${icon("close")}</button></h3><div id="content-${k}"></div></article>`).join("")}</div></section><aside id="mission-right"><h3>Telemetry</h3><div id="mission-telemetry">Idle</div><h3>Artifacts</h3><div id="mission-artifacts">No artifacts yet.</div><h3>Approvals</h3><div id="mission-approvals">None pending</div></aside></div></div>
<dialog id="popup"><div class="row"><h3 id="pop-title"></h3><span class="spacer"></span>${square("dismiss", "Close", "close")}</div><div id="pop-content"></div></dialog>`;
  // A deterministic, static field of stars and two intersecting dotted ribbons.
  function sky() {
    if (root.hidden || root.classList.contains("expanded")) return;
    const canvas = $("sky"),
      w = canvas.clientWidth,
      h = canvas.clientHeight,
      d = Math.min(devicePixelRatio, 2);
    canvas.width = w * d;
    canvas.height = h * d;
    const ctx = canvas.getContext("2d");
    ctx.scale(d, d);
    let seed = 130;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < (w * h) / 4900; i++) {
      const x = rand() * w,
        y = rand() * h,
        r = rand() * 1.35 + 0.4;
      ctx.fillStyle = `rgba(197,176,255,${rand() * 0.55 + 0.1})`;
      ctx.fillRect(x, y, r, r);
    }
    for (let side = 0; side < 2; side++) {
      ctx.save();
      if (side) {
        ctx.translate(w, 0);
        ctx.scale(-1, 1);
      }
      const amp = Math.min(300, h * (w < 650 ? 0.225 : 0.32)),
        glow = ctx.createRadialGradient(w * 0.12, h, 0, w * 0.12, h, w * 0.5);
      glow.addColorStop(0, "#6533ca2e");
      glow.addColorStop(1, "#5624a000");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);
      for (let j = 0; j < 60; j++) {
        const t = j / 59;
        for (let x = (j * 0.37) % 5; x < w * 0.88; x += w < 600 ? 4 : 5) {
          const u = x / w,
            crest = Math.exp(-(((u - 0.04 - t * 0.28) / 0.18) ** 2));
          const y =
            h +
            amp *
              (-0.18 +
                t * 0.32 -
                (0.67 - 0.28 * t) * crest -
                0.25 * Math.cos(u * 9 + t * 4 + side * 1.3) -
                0.1 * Math.sin(5 * u + side));
          const a =
            (1 - u / 0.88) *
            (0.08 + 0.55 * Math.pow(Math.cos(t * 4.5), 6) + 0.15 * crest);
          ctx.fillStyle = `rgba(${145 + 60 * (1 - t)},${101 + 53 * (1 - t)},255,${a})`;
          ctx.beginPath();
          ctx.arc(x, y, 0.46 + 0.5 * (1 - u), 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }
  }
  const storage = {
    get(k, f) {
      try {
        return JSON.parse(localStorage.getItem("studio." + k)) ?? f;
      } catch {
        return f;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem("studio." + k, JSON.stringify(v));
      } catch {
        /* session only */
      }
    },
  };
  const mobile = matchMedia("(max-width:700px)");
  let panes = storage.get("panes", []).filter((k) => keys.includes(k)),
    focus = panes.at(-1),
    expanded = false;
  let mode = storage.get("mode", "auto"),
    attachments = [],
    running = false,
    paused = false,
    busy = false,
    submitting = false;
  let events = [],
    session = {},
    versions = [],
    files = [],
    approvals = [],
    connections = null,
    filter = "",
    state = "Idle",
    started = 0,
    budget = null,
    elapsed = 0,
    localRun = null;
  const paired = () =>
    settings.daemonTokenBase && daemonTokenFor(settings.daemonTokenBase);
  const effectiveMode = () => mode === "auto" ? (paired() ? "claude" : "tab") : mode;
  const note = (s) => {
    $("note").textContent = s;
  };
  const listen = (id, fn) => ($(id).onclick = fn);
  const visible = (k) =>
    expanded &&
    !root.hidden &&
    (k === "v" || (panes.includes(k) && (!mobile.matches || focus === k)));
  window.studioVM = () => visible("v");
  const vmNodes = [
    "computer-screen",
    "computer-controls",
    "computer-status",
    "computer-refresh",
    "computer-setup",
  ];
  function restore() {
    for (const id of vmNodes)
      document.querySelector(".computer-pane").append($(id));
  }
  window.leaveStudio = (view) => {
    if (view === "setup") fromStudio = !root.hidden;
    root.hidden = true;
    restore();
  };
  let fromStudio = false;
  $("setup-back").addEventListener("click", () => {
    if (fromStudio) {
      fromStudio = false;
      home();
    }
  });
  function home() {
    window.markStudioView();
    root.hidden = false;
    replayState();
    layout();
    sky();
    window.scrollTo(0, 0);
  }
  function layout() {
    root.classList.toggle("expanded", expanded);
    $("deck").hidden = $("new-task").hidden = !expanded;
    $("engine-label").textContent =
      effectiveMode() === "claude"
        ? paired()
          ? mobile.matches
            ? "Claude"
            : "Claude Code"
          : "Local VM"
        : (mode === "auto" && !paired() ? "Auto · Free" : PROVIDERS[settings.providerId].name);
    settings.preset = runConfig().oversight;
    $("length-choice").value = settings.preset;
    $("choices-summary").textContent = configSummaryText() + " — settings";
    if (!$("landing-choices").contains($("run-choices"))) $("landing-choices").append($("run-choices"));
    // Header honesty: a saved pairing token is not a live VM. Only
    // refreshComputerPane (real daemon state) may set Live/green dot.
    if (!paired()) { $("vm-state").textContent = "Not paired yet"; $("vm-dot").className = ""; }
    else if ($("vm-state").textContent === "Not paired yet") $("vm-state").textContent = "Paired · checking…";
    $("length-label").textContent = duration[settings.preset] || settings.preset;
    for (const btn of root.querySelectorAll("nav button"))
      btn.setAttribute("aria-pressed", String(visible(btn.dataset.pane)));
    for (const k of keys) $("pane-" + k).hidden = !visible(k);
    const vmHome = visible("v") ? $("vm-host") : (!expanded ? $("landing-vm-host") : null);
    if (vmHome && !vmHome.contains($("computer-screen"))) {
      for (const id of vmNodes) vmHome.append($(id));
      if (paired()) refreshComputerPane();
      else
        computerSetScreenText(
          "Your VM screen will appear here. Pair your machine to power it — or just press Start and work without it.",
        );
    }
    if (!expanded) sky();
    else render();
  }
  function pane(k, force = false) {
    if (!keys.includes(k)) return;
    if (k === "v" && !force && visible(k)) { focus = k; layout(); return; }
    if (!force && visible(k)) {
      panes = panes.filter((v) => v !== k);
      focus = panes.at(-1);
    } else {
      if (!panes.includes(k)) panes.push(k);
      focus = k;
      expanded = true;
    }
    if (!panes.length && !running) expanded = false;
    storage.set("panes", panes);
    layout();
    if (visible(k)) $("pane-" + k).scrollIntoView({ block: "nearest" });
    if (visible(k) && !force) void sync();
  }
  function openDialog(title, body) {
    $("pop-title").textContent = title;
    $("pop-content").innerHTML = body;
    $("popup").showModal();
  }
  const close = () => $("popup").close();
  listen("dismiss", close);
  listen("studio-return", home);
  listen("preferences", () => pane("s"));
  listen("choices-summary", () => pane("s", true));
  listen("vm-open", () => pane("v", true));
  // Replay/checkpoints are a first-paint surface, not buried in History:
  // the strip sits in the VM card and opens the real past-runs view, where
  // each saved run opens its output + trajectory replay scrubber. The
  // state line counts only runs actually saved in this browser.
  function replayState() {
    let n = 0;
    try {
      const runs = JSON.parse(localStorage.getItem("winkit.v2.runs") || "[]");
      n = Array.isArray(runs) ? runs.length : 0;
    } catch { n = 0; }
    $("replay-state").textContent = n
      ? n + " saved run" + (n === 1 ? "" : "s") + " — open one to replay its checkpoint journal step by step."
      : "No runs yet — start a mission and its checkpoint journal lands here for step-by-step replay.";
  }
  replayState();
  listen("replay-open", () => {
    replayState();
    if (typeof renderPast === "function") renderPast();
    else pane("t", true);
  });
  listen("studio-runs", () => {
    pane("t", true);
    void sync(true);
  });
  listen("brand", () => {
    expanded = false;
    layout();
    window.scrollTo(0, 0);
  });
  listen("new-task", () => {
    if (!running) {
      $("prompt").value = "";
      attachments = [];
      chips();
      note("");
    }
    $("brand").click();
    $("prompt").focus();
  });
  root.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.pane) pane(b.dataset.pane);
    if (b.dataset.nav) { if (b.dataset.nav === "task") $("brand").click(); else pane(b.dataset.nav, true); }
    if (b.dataset.block) { if (b.dataset.block === "repo") $("repo").click(); else pane(b.dataset.block, true); }
    if (b.dataset.idea) {
      $("prompt").value = ideas[b.dataset.idea][2];
      $("prompt").focus();
    }
  });
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  if (!calm.matches && matchMedia("(pointer:fine)").matches) {
    const compose = $("compose");
    compose.addEventListener("pointermove", (e) => {
      const r = compose.getBoundingClientRect();
      compose.style.transform = `perspective(900px) rotateX(${((e.clientY-r.top)/r.height-.5)*-2.2}deg) rotateY(${((e.clientX-r.left)/r.width-.5)*2.2}deg)`;
    });
    compose.addEventListener("pointerleave", () => (compose.style.transform = ""));
  }
  const io = "IntersectionObserver" in window && !calm.matches ? new IntersectionObserver((es)=>es.forEach(e=>e.isIntersecting&&e.target.classList.add("in")),{threshold:.2}) : null;
  root.querySelectorAll(".reveal").forEach((el)=> io ? io.observe(el) : el.classList.add("in"));
  window.addEventListener("resize", sky);
  mobile.onchange = layout;
  document.addEventListener("keydown", (e) => {
    if (root.hidden || $("popup").open) return;
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      $("compose").requestSubmit();
      return;
    }
    if (
      e.ctrlKey ||
      e.altKey ||
      e.metaKey ||
      e.repeat ||
      /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)
    )
      return;
    pane(e.key.toLowerCase());
  });
  $("length-choice").onchange = (e) => {
    settings.preset = e.target.value;
    settings.runConfig = normalizeRunConfig(Object.assign({}, runConfig(), { oversight: e.target.value }));
    saveSettings();
    renderPresets();
    layout();
  };
  listen("runtime", () => {
    openDialog(
      "Choose runtime",
      `<p>${paired() ? "Paired with " + text(settings.daemonTokenBase) : "Connect a daemon to use Claude Code."}</p><button id="choose-vm">${icon("pc")}Local VM · Claude Code</button><br>${hasUsableModel() ? '<button id="choose-tab">' + text(effectiveModel(settings.providerId)) + " · In this tab</button><br>" : ""}<button id="setup-studio">Connect daemon, Ollama or provider</button>`,
    );
    listen("choose-vm", () => {
      selectMode("claude");
      if (!paired()) pane("s", true);
    });
    if ($("choose-tab")) listen("choose-tab", () => selectMode("tab"));
    listen("setup-studio", () => {
      close();
      openSetup();
    });
  });
  function selectMode(next) {
    mode = next;
    storage.set("mode", mode);
    close();
    layout();
  }
  listen("repo", () => {
    openDialog(
      "Attach GitHub repository",
      '<form id="repo-form"><input id="repo-link" aria-label="Repository URL" placeholder="https://github.com/owner/repo" required><button class="go">Attach repository</button></form>',
    );
    $("repo-form").onsubmit = (e) => {
      e.preventDefault();
      const field = $("repo-link"),
        path = field.value
          .trim()
          .replace(/^https:\/\/github.com\//i, "")
          .replace(/\/$/, "");
      if (!/^[\w-]+\/[\w.-]+$/.test(path)) {
        field.setCustomValidity("Enter a GitHub owner/repository.");
        field.reportValidity();
        field.oninput = () => field.setCustomValidity("");
        return;
      }
      attachments.push({
        name: path,
        data: "Repository: https://github.com/" + path,
      });
      close();
      chips();
    };
  });
  function chips() {
    $("attachments").innerHTML = attachments
      .map(
        (a, i) =>
          `<button type="button" class="pill" data-remove="${i}" aria-label="Remove ${text(a.name)}">${text(a.name.slice(0, 32))} ×</button>`,
      )
      .join("");
    $("prompt").required = !attachments.length;
  }
  $("attachments").onclick = (e) => {
    const i = e.target.dataset.remove;
    if (i !== undefined) {
      attachments.splice(Number(i), 1);
      chips();
    }
  };
  async function addFiles(input) {
    note("");
    for (const f of Array.from(input)) {
      if (
        f.size > 80000 ||
        attachments.reduce((s, a) => s + a.data.length, 0) + f.size > 80000
      ) {
        note("Attach up to 80 KB of text or code per task.");
        continue;
      }
      try {
        const data = new TextDecoder("utf-8", { fatal: true }).decode(
          await f.arrayBuffer(),
        );
        if (data.includes("\0")) throw Error();
        attachments.push({
          name: f.name,
          data: "File: " + f.name + "\n" + data,
        });
        chips();
      } catch {
        note("This runtime accepts UTF-8 text and code attachments only.");
      }
    }
    $("upload").value = "";
  }
  listen("attach", () => $("upload").click());
  $("upload").onchange = (e) => addFiles(e.target.files);
  root.ondragover = (e) => {
    e.preventDefault();
    $("compose").classList.add("drop");
  };
  root.ondragleave = () => $("compose").classList.remove("drop");
  root.ondrop = (e) => {
    e.preventDefault();
    root.ondragleave();
    void addFiles(e.dataTransfer.files);
  };
  root.onpaste = (e) => {
    if (e.clipboardData.files.length) {
      e.preventDefault();
      void addFiles(e.clipboardData.files);
    }
  };
  const put = (id, html) => {
    const el = $(id);
    if (el._last !== html) {
      el.innerHTML = html;
      el._last = html;
    }
  };
  const button = (id, label) => `<button id="${id}">${label}</button>`;
  const row = (html) => `<div class="row">${html}</div>`;
  const empty = (s) => `<p><small>${text(s)}</small></p>`;
  const offline = "Pair a daemon in Settings to see live workspace data.";
  const saveBlob = (blob, name) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  };
  put(
    "content-v",
    '<div id="vm-host"></div><div id="vm-tools"></div><details><summary>Computer details</summary><div id="vm-info"></div></details>',
  );
  put(
    "content-t",
    `${row(button("replay-session", "Session replay") + button("past-studio", "Saved runs") + button("dashboard-studio", "Dashboard"))}<div id="stats"></div><input type="search" placeholder="Filter events" id="event-filter" aria-label="Filter events"><div id="timeline"></div>`,
  );
  put(
    "content-b",
    `${empty("Browser activity reported by Claude. Use the live VM for sign-in, never the task prompt.")}${row(button("handoff", "Open VM for sign-in"))}<div id="pages"></div>`,
  );
  put("content-f", '<div id="tree"></div><div id="file-preview"></div>');
  put("content-o", '<div id="versions"></div><div id="result-view"></div>');
  put(
    "content-s",
    `<div id="studio-choices"></div><div id="runtime-details"></div>${row(button("pair-studio", "Pair daemon") + button("model-studio", "Set up provider / Ollama") + button("pick-runtime", "Choose runtime"))}<div class="row"><label>Claude model <select id="cc-model"><option value="">Machine default</option><option value="sonnet">Sonnet</option><option value="haiku">Haiku</option><option value="opus">Opus</option></select></label><label>Estimated USD cap <input style="width:100px" type="number" min="0.01" max="10000" step="0.01" id="cc-cap" placeholder="None"></label><label><input type="checkbox" id="cc-plan"> Plan mode</label></div>${empty("Claude Code only. The CLI cap is estimated and can be exceeded. Requires support on the paired machine.")}<label>Next deadline <select id="next-deadline">${options}</select></label>${row(button("notifications", "Enable notifications") + button("density", "Compact density") + button("black", "Black theme"))}${row(button("classic", "Classic workspace") + '<a href="/apps/winkit/">Full settings ↗</a>')}`,
  );
  for (const id of ["cc-model", "cc-cap", "cc-plan"]) {
    const el = $(id),
      attr = el.type === "checkbox" ? "checked" : "value";
    el[attr] = storage.get(id, el[attr]);
    el.onchange = () => storage.set(id, el[attr]);
  }
  listen("pair-studio", () => {
    openSetup();
    $("runner-url").focus();
  });
  listen("model-studio", openSetup);
  listen("pick-runtime", () => $("runtime").click());
  listen("classic", () => renderWorkspace());
  listen("notifications", async () => {
    if ("Notification" in window)
      await Notification.requestPermission().catch(() => {});
    refreshNotifyBtn();
    render();
  });
  $("next-deadline").onchange = (e) => {
    $("length-choice").value = e.target.value;
    $("length-choice").dispatchEvent(new Event("change"));
  };
  for (const [id, cls] of [
    ["density", "dense"],
    ["black", "black"],
  ]) {
    const apply = (v) => {
      root.classList.toggle(cls, v);
      $(id).setAttribute("aria-pressed", String(v));
    };
    apply(storage.get(cls, false));
    listen(id, () => {
      const v = !root.classList.contains(cls);
      apply(v);
      storage.set(cls, v);
    });
  }
  listen("past-studio", renderPast);
  listen("dashboard-studio", renderDashboard);
  listen("replay-session", () => sync(true));
  listen("handoff", async () => {
    if (running && !paused) await control("pause");
    pane("v", true);
  });
  $("event-filter").oninput = (e) => {
    filter = e.target.value.toLowerCase();
    timeline();
  };
  /** @typedef {{id:string,ts:number,type:string,actor:string,title:string,detail:string,tokens:{input:number,output:number},cost:number|null,files:string[],route:string,status:string}} StudioEvent */
  /** @returns {StudioEvent} */
  function normalize(r, i) {
    const ts = r.at || started + (r.atMs || 0),
      type = r.kind || r.type || "event";
    return {
      id: `${ts}:${i}`,
      ts,
      type,
      actor: r.actor || r.engine || "agent",
      title: r.tool || r.action || r.title || type,
      detail:
        r.text || r.command || r.summary || r.file || r.model || r.detail || "",
      tokens: { input: r.inputTokens || 0, output: r.outputTokens || 0 },
      cost: r.costUsd ?? null,
      files: r.file ? [r.file] : [],
      route: r.model || r.engine || "",
      status: r.ok === false ? "failed" : r.status || "",
      raw: r,
    };
  }
  const describe = (e) =>
    `<details><summary><time>${new Date(e.ts).toLocaleTimeString()}</time> · ${text(e.title)} ${text(String(e.detail).slice(0, 65))}</summary><pre>${text(JSON.stringify(e.raw, null, 2))}</pre></details>`;
  function timeline() {
    put(
      "timeline",
      events
        .filter(
          (e) =>
            !filter || JSON.stringify(e.raw).toLowerCase().includes(filter),
        )
        .reverse()
        .map(describe)
        .join("") || empty(filter ? "No matching events." : "No events yet."),
    );
  }
  function clock() {
    const used =
      running && !localRun && started ? Date.now() - started : elapsed;
    const pending = approvals.filter((a) => a.status === "pending").length;
    $("badge").textContent = pending || "";
    $("readout").textContent =
      (pending ? `${pending} awaiting approval · ` : "") +
      state +
      (started
        ? " · " +
          fmtDuration(used) +
          " elapsed" +
          (budget ? " · " + fmtDuration(budget - used) + " remaining" : "")
        : "");
    if ($("time-budget")) $("time-budget").value = used;
    $("toggle-run").hidden = $("stop-run").hidden = !running;
    $("toggle-run").textContent = paused ? "Resume" : "Pause";
    $("studio-start").disabled = running || submitting;
    $("new-task").hidden = !expanded || running;
    const oc=$("outcome"); if(oc){let label=""; if(/verified/i.test(state)&&!/unverified/i.test(state))label="Verified"; else if(/fail|error|unavailable/i.test(state))label="Failed"; else if(running||started)label="Uncertain until verified"; oc.textContent=label;}
    const mp=$("mission-plan"); if(mp){const steps=events.filter(e=>["plan","step","subgoal","message"].includes(e.type)).slice(-6); mp.innerHTML=steps.length?steps.map(e=>`<li>${text(String(e.detail||e.title).slice(0,120))}</li>`).join(""):"<li>"+text(state)+"</li>";}
    const mt=$("mission-telemetry"); if(mt) mt.textContent=state+(started?" · "+fmtDuration(used):"")+" · "+events.length+" events";
    const ma=$("mission-artifacts"); if(ma) ma.innerHTML=versions.length?versions.map((v,i)=>`<button type="button" data-artifact="${i}">Artifact ${i+1}</button>`).join(""):"No artifacts yet.";
    const mv=$("mission-approvals"); if(mv) mv.textContent=pending?pending+" awaiting approval":"None pending";
  }
  function render() {
    clock();
    const sum = session.summary || {};
    if (visible("t")) {
      const cost = sum.costUsd,
        minutes = elapsed / 60000;
      put(
        "stats",
        `<div class="metric">${text(localRun?.model || events.findLast((e) => e.raw.model)?.raw.model || "—")} · ${text(localRun?.engine || "Claude Code")}<br>Tokens in / out: ${sum.inputTokens || 0} / ${sum.outputTokens || 0} · ${cost == null ? "Cost unavailable" : "$" + Number(cost).toFixed(4) + (minutes ? " · $" + (cost / minutes).toFixed(4) + "/min" : "")}<br>${events.length} events · ${sum.toolCalls || 0} tools · ${sum.filesTouched?.length || 0} files</div>${budget ? `<progress id="time-budget" aria-label="Time used" max="${budget}" value="${elapsed}"></progress>` : ""}${empty(localRun ? "This tab" : "Session totals · " + (paired() ? "paired daemon" : "not paired"))}`,
      );
      timeline();
      $("replay-session").disabled = !paired() || !!localRun;
    }
    if (visible("v")) {
      const frame = $("computer-screen").querySelector("iframe");
      put("vm-info", $("computer-rows").innerHTML || empty(offline));
      put(
        "vm-tools",
        row(
          (running && !paused
            ? button("take", "Pause agent for takeover")
            : "") +
            (frame && document.fullscreenEnabled
              ? button("full", "Fullscreen")
              : "") +
            (frame && navigator.mediaDevices?.getDisplayMedia
              ? button("snap", "Capture screen…")
              : ""),
        ),
      );
      if ($("take")) listen("take", () => control("pause"));
      if ($("full"))
        listen("full", () =>
          $("computer-screen")
            .requestFullscreen()
            .catch(() => note("Fullscreen is not available.")),
        );
      if ($("snap")) listen("snap", capture);
    }
    if (visible("h"))
      put(
        "content-h",
        events
          .filter((e) =>
            [
              "message",
              "thinking",
              "plan",
              "step",
              "uncertainty",
              "subgoal",
              "verification",
            ].includes(e.type),
          )
          .map(
            (e) =>
              `<time>${text(e.type)}</time><pre>${text(e.detail)
                .replace(/- \[x\]/gi, "☑")
                .replace(/- \[ \]/g, "☐")}</pre>`,
          )
          .join("") || empty("No agent plan or progress has been reported."),
      );
    if (visible("b"))
      put(
        "pages",
        events
          .filter(
            (e) =>
              /browser|webfetch|websearch/i.test(e.title) ||
              /^https?:/.test(e.detail),
          )
          .reverse()
          .map(describe)
          .join("") || empty("No browser actions reported."),
      );
    if (visible("s")) {
      put(
        "runtime-details",
        `<p>${paired() ? text(settings.daemonTokenBase) : "Local VM · Not paired"}<br>${hasUsableModel() ? text(effectiveModel(settings.providerId)) : "No browser provider configured"}</p>${empty("Choose a local or VPS daemon address during pairing. Claude uses the model installed on that machine.")}`,
      );
      $("notifications").textContent = $("notify-btn").textContent;
      $("notifications").disabled = $("notify-btn").disabled;
      $("next-deadline").value = settings.preset;
    }
    if (visible("o")) output();
    if (visible("a") || visible("c") || visible("f")) workspace();
  }
  async function capture() {
    let stream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false,
      });
      const video = document.createElement("video");
      video.srcObject = stream;
      await video.play();
      const c = document.createElement("canvas");
      c.width = video.videoWidth;
      c.height = video.videoHeight;
      c.getContext("2d").drawImage(video, 0, 0);
      c.toBlob((b) => b && saveBlob(b, "winkit.png"));
    } catch {
      note("Screen capture was cancelled or unavailable.");
    } finally {
      stream?.getTracks().forEach((t) => t.stop());
    }
  }
  let selected = -1;
  function output() {
    if (!versions.length) {
      const file = events.findLast((e) => e.title === "Write")?.files[0];
      put(
        "versions",
        empty(
          file
            ? "Write requested: " + file + " · Check Files for availability."
            : "No artifacts yet. Results and previews appear here.",
        ),
      );
      put("result-view", "");
      return;
    }
    const idx = selected < 0 ? versions.length - 1 : selected,
      value = versions[idx];
    put(
      "versions",
      row(
        `<select aria-label="Output version" id="version">${versions.map((_, i) => `<option value="${i}">Version ${i + 1}</option>`).join("")}</select>` +
          button("share", "Share / copy") +
          button("download-out", "Download") +
          button("output-replay", "Timeline"),
      ),
    );
    $("version").value = idx;
    $("version").onchange = (e) => {
      selected = Number(e.target.value);
      output();
    };
    listen("share", async () => {
      try {
        if (navigator.share) await navigator.share({ text: value });
        else {
          await navigator.clipboard.writeText(value);
          note("Output copied.");
        }
      } catch {
        note("Sharing unavailable. Use Download instead.");
      }
    });
    listen("download-out", () =>
      saveBlob(new Blob([value]), "winkit-output.md"),
    );
    listen("output-replay", () => pane("t", true));
    const html =
      value.match(/```html\s*([\s\S]+?)```/i)?.[1] ||
      (/^\s*<(?:!doctype|html)/i.test(value) ? value : "");
    const safe = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">`;
    put(
      "result-view",
      html
        ? `<iframe title="Sandboxed output" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${text(safe + html)}"></iframe>`
        : `<pre>${text(value)}</pre>`,
    );
  }
  let previous = null,
    changes = {},
    unavailable = new Set();
  function workspace() {
    const missing = (key) =>
      !paired()
        ? offline
        : unavailable.has(key)
          ? "Unavailable on this daemon."
          : "";
    if (visible("a"))
      put(
        "content-a",
        empty("Default workspace · pending actions and audit") +
          (approvals
            .slice()
            .reverse()
            .map(
              (a) =>
                `<details ${a.status === "pending" ? "open" : ""}><summary>${text(a.tool)} · ${text(a.status)}</summary><pre>${text(JSON.stringify(a, null, 2))}</pre>${a.status === "pending" ? empty("Risk: " + (a.risk || "not reported") + " · Cost: " + (a.cost ?? "not reported")) + row(["Approve", "Reject", "Request changes"].map((label) => `<button data-id="${text(a.id)}" data-resolve="${label}">${label}</button>`).join("")) : ""}</details>`,
            )
            .join("") || empty(missing("a") || "No approvals reported.")),
      );
    if (visible("c")) {
      const items = connections?.items || {},
        names = [
          ...new Set([
            "github",
            "gmail",
            "calendar",
            "drive",
            "slack",
            "search",
            "terminal",
            "media",
            ...Object.keys(items),
          ]),
        ];
      put(
        "content-c",
        empty(
          missing("c") ||
            "Default workspace · enabled does not verify credentials.",
        ) +
          names
            .map(
              (n) =>
                `<p class="metric">${text(n)} · ${items[n] ? (items[n].enabled ? "Enabled" : "Disabled") : "Not reported"} ${approvals.some((a) => a.status === "pending" && JSON.stringify(a).toLowerCase().includes(n)) ? " · Requested" : ""}<br>${text(items[n]?.scopes?.join(", "))}</p>`,
            )
            .join("") +
          '<a href="/apps/winkit/">Manage in full UI ↗</a>',
      );
    }
    if (visible("f")) {
      const paths = [...new Set(events.flatMap((e) => e.files))];
      put(
        "tree",
        (paths.length
          ? "<strong>Agent activity</strong><pre>" +
            text(paths.join("\n")) +
            "</pre>"
          : "") +
          empty(missing("f") || "Default workspace files") +
          Object.keys(changes)
            .filter((k) => changes[k] === "Deleted")
            .map((k) => empty("Deleted · " + k))
            .join("") +
          files
            .map((f, i) =>
              row(
                `<button data-file="${i}">Preview</button><button data-download="${i}">↓ Save</button><span>${text(f.path)} · ${text(changes[f.path] || f.size + " B")}</span>`,
              ),
            )
            .join("") +
          (files.length ? button("diff", "Compare checkpoints") : ""),
      );
      if ($("diff"))
        listen("diff", async () => {
          const from = prompt("From checkpoint SHA"),
            to = from && prompt("To checkpoint SHA");
          if (!to) return;
          try {
            const diff = await api(
              "/workspace/diff?" + new URLSearchParams({ from, to }),
            );
            put(
              "file-preview",
              "<pre>" + text(JSON.stringify(diff, null, 2)) + "</pre>",
            );
          } catch (e) {
            note(e.message);
          }
        });
    }
  }
  root.addEventListener("click", async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const { resolve, id, file, download } = b.dataset;
    try {
      if (resolve) {
        const edit = resolve === "Request changes",
          msg = edit
            ? prompt("Reject this action and send a revision note:")
            : "";
        if (edit && !msg) return;
        b.disabled = true;
        await api("/approvals/resolve", {
          id,
          decision: resolve === "Approve" ? "approve" : "deny",
          note: msg,
        });
        await auxiliary();
        render();
      }
      if (file !== undefined || download !== undefined) {
        const f = files[file ?? download];
        if (!paired()) return;
        const res = await fetchWithTimeout(
          settings.daemonTokenBase +
            "/workspace/files/download?path=" +
            encodeURIComponent(f.path),
          { headers: { Authorization: "Bearer " + paired() } },
          15000,
        );
        if (!res.ok) throw Error("File unavailable.");
        const blob = await res.blob();
        if (download !== undefined) saveBlob(blob, f.name);
        else {
          const data = await blob.slice(0, 150000).text();
          put(
            "file-preview",
            empty(f.path + (blob.size > 150000 ? " · truncated" : "")) +
              "<pre>" +
              text(data) +
              "</pre>",
          );
          $("file-preview").scrollIntoView({ block: "nearest" });
          if (/\.html?$/i.test(f.name)) {
            versions.push(data);
            selected = -1;
            pane("o", true);
          }
        }
      }
    } catch (err) {
      note(err.message);
    } finally {
      b.disabled = false;
    }
  });
  async function api(path, body) {
    if (!paired()) throw Error(offline);
    const r = await daemonJson(
      settings.daemonTokenBase,
      path,
      body ? { method: "POST", body: JSON.stringify(body) } : { method: "GET" },
    );
    if (!r.ok || !r.data)
      throw Error(r.data?.error || "Daemon returned HTTP " + r.status);
    return r.data;
  }
  async function auxiliary() {
    const fetchPart = async (key, path, apply) => {
      try {
        apply(await api(path));
        unavailable.delete(key);
      } catch {
        unavailable.add(key);
        if (key === "a") approvals = [];
        if (key === "c") connections = null;
        if (key === "f") files = [];
      }
    };
    await Promise.all([
      fetchPart("a", "/approvals", (d) => {
        approvals = d.approvals || [];
      }),
      visible("c") && fetchPart("c", "/connectors", (d) => (connections = d)),
      visible("f") &&
        fetchPart("f", "/workspace/files", (d) => {
          files = d.files || [];
          const next = new Map(files.map((f) => [f.path, f.modifiedAt]));
          if (previous) {
            for (const [path, t] of next)
              if (previous.get(path) !== t)
                changes[path] = previous.has(path) ? "Modified" : "Created";
            if (!d.truncated)
              for (const path of previous.keys())
                if (!next.has(path)) changes[path] = "Deleted";
          }
          previous = next;
        }),
    ]);
  }
  let cursor = 0,
    epoch = 0,
    observed = false,
    runStart = 0;
  function ingest(records, live) {
    events = records.map(normalize);
    const fresh = events.filter((e) => e.ts > cursor);
    cursor = Math.max(cursor, ...events.map((e) => e.ts));
    const outputs = events
      .filter((e) => ["result", "artifact"].includes(e.type) && e.detail)
      .map((e) => String(e.detail));
    if (outputs.length && versions.at(-1) !== outputs.at(-1)) {
      versions = outputs;
      selected = -1;
    }
    if (!live) return;
    for (const e of fresh) {
      const r = e.raw;
      if (/computer|desktop|screenshot/i.test(e.title)) pane("v", true);
      if (
        e.type === "artifact" ||
        (e.title === "Write" && e.files.length) ||
        (e.type === "result" && e.detail)
      )
        pane("o", true);
      if (e.type === "ui.open" && keys.includes(r.pane)) pane(r.pane, true);
    }
  }
  async function sync(replay = false) {
    if (
      !paired() ||
      busy ||
      submitting ||
      localRun ||
      root.hidden ||
      (!expanded && !running)
    )
      return;
    busy = true;
    const token = epoch;
    try {
      const d = await api(replay ? "/claude/replay" : "/claude/state");
      if (token !== epoch) return;
      session = d.session || {};
      const records = (session.journal || []).filter(
          (r) => replay || !runStart || r.at >= runStart,
        ),
        was = running;
      if (!replay) {
        running = !!d.running;
        const last = records.findLast((r) =>
          ["session", "takeover", "result"].includes(r.kind),
        );
        paused = running && last?.action === "pause";
        state = running
          ? paused
            ? "Paused"
            : "Running"
          : session.lastOutcome === "done"
            ? "Done · " +
              (session.verification === "verified" ? "verified" : "unverified")
            : session.lastOutcome ||
              (!d.claude?.available ? "Claude Code unavailable" : "Ready");
        if (!running && was)
          notifyRunFinished(
            { id: "claude-" + started, task: $("prompt").value },
            session.lastOutcome || "uncertain",
          );
      } else state = running ? state : "Session replay";
      if (replay && !running) runStart = 0;
      if (!runStart) {
        started = records.findLast((e) => e.kind === "session")?.at || 0;
        budget = null;
      }
      elapsed = started
        ? Math.max(
            0,
            (running ? Date.now() : records.at(-1)?.at || started) - started,
          )
        : 0;
      ingest(records, !replay && (observed || was));
      observed = true;
      render();
      await auxiliary();
    } catch (err) {
      if (token === epoch) state = "Connection uncertain · " + err.message;
    } finally {
      busy = false;
      render();
    }
  }
  async function control(action) {
    if (action === "stop" && !confirm("Stop the current agent run?")) return;
    try {
      if (localRun) {
        if (action === "stop") {
          if (!killArmed) $("run-kill").click();
          $("run-kill").click();
        } else $("run-pause").click();
        return;
      }
      await api("/claude/takeover", { action });
      paused = action === "pause";
      state = paused
        ? "Paused · takeover"
        : action === "stop"
          ? "Stop requested"
          : "Running";
      render();
      await sync();
    } catch (e) {
      note("Control not confirmed: " + e.message);
    }
  }
  listen("toggle-run", () => control(paused ? "resume" : "pause"));
  listen("stop-run", () => control("stop"));
  function sampleTab() {
    const r = localRun;
    elapsed = r.elapsedMs;
    running = active?.run === r;
    paused = !!active?.paused;
    state = running
      ? paused
        ? "Paused"
        : "Running"
      : r.status + " · " + runVerification(r);
    session.summary = {
      inputTokens: r.tokens.prompt,
      outputTokens: r.tokens.completion,
    };
    ingest(
      r.journal.map((j) => ({ ...j, at: r.startedAt + j.atMs })),
      true,
    );
    if (!running && r.output) {
      versions = [r.output];
      pane("o", true);
    }
    render();
  }
  $("direct-form").onsubmit=(e)=>{e.preventDefault();const v=$("direct-input").value.trim();if(!v)return;$("prompt").value=v;$("direct-input").value="";$("mission-objective").textContent=v;note(running?"Saved as your next mission — live steering is not available yet; it will not interrupt this run.":"Saved as your next mission. Press Start mission when ready.");$("studio-start").focus();};
  listen("mission-history",()=>$("studio-runs").click());
  listen("home-history",()=>$("studio-runs").click());
  $("prompt").addEventListener("input",()=>{const v=$("prompt").value.trim();$("home-objective").textContent=v||"No mission yet — type one in the bar.";});
  document.addEventListener("click",(e)=>{if(e.target.dataset?.artifact!=null)pane("o",true);});
  $("compose").onsubmit = async (e) => {
    e.preventDefault();
    if (submitting || running || active) return;
    const task = [$("prompt").value.trim(), ...attachments.map((a) => a.data)]
      .filter(Boolean)
      .join("\n\n");
    if (!task) {
      note("Type what you want done first — a GitHub link, files, or the objective. Then press Start mission.");
      $("prompt").focus();
      return;
    }
    if (effectiveMode() === "claude" && !paired()) {
      state = "Offline";
      pane("s", true);
      note("Pair your machine or pick Free keys / Local Ollama above. Your task is still here.");
      return;
    }
    if (effectiveMode() === "tab" && !hasUsableModel()) {
      note("One quick step: connect a free key or local Ollama — then Start works with no other setup. Your task is saved here.");
      openSetup();
      return;
    }
    note("");
    epoch++;
    submitting = true;
    started = runStart = Date.now();
    cursor = started - 1;
    budget = currentPreset().ms;
    elapsed = 0;
    events = [];
    versions = [];
    session = {};
    selected = -1;
    localRun = null;
    state = "Starting…"; $("mission-objective").textContent=$("prompt").value.trim(); pane("v",true);
    pane("t", true);
    if (runConfig().vm === "on") pane("v", true);
    try {
      if (effectiveMode() === "claude") {
        const opts = {};
        if ($("cc-model").value) opts.model = $("cc-model").value;
        if ($("cc-plan").checked) opts.planOnly = true;
        if (!$("cc-cap").validity.valid)
          throw Error("Check estimated USD cap in Settings.");
        if ($("cc-cap").value) opts.maxBudgetUsd = Number($("cc-cap").value);
        if (
          Object.keys(opts).length &&
          !(await api("/claude/state")).studioOptions
        )
          throw Error(
            "This daemon does not support the selected Claude settings.",
          );
        await api("/claude/run", {
          prompt: task,
          timeoutMs: budget || 0,
          ...opts,
        });
        running = true;
        state = "Running";
        observed = true;
      } else {
        const job = runInBrowser(task, currentPreset());
        localRun = active?.run;
        home();
        running = true;
        submitting = false;
        sampleTab();
        await job;
        home();
        sampleTab();
      }
    } catch (err) {
      state = "Start not confirmed";
      note(err.message + " · Check the session before retrying.");
      running = false;
    } finally {
      submitting = false;
      render();
      if (!localRun) void sync();
    }
  };
  setInterval(() => {
    if (root.hidden || (!expanded && !running)) return;
    if (localRun && running) sampleTab();
    else clock();
    if (visible("v")) render();
  }, 1000);
  setInterval(() => {
    if (!document.hidden) void sync();
  }, 3000);
  $("prompt").oninput = () => {
    const el = $("prompt");
    el.style.height = "";
    if (el.scrollHeight > el.clientHeight)
      el.style.height = el.scrollHeight + "px";
  };
  layout();
})();
