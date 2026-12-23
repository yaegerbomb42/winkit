"use strict";

let trajWindowStart = 0;
const TRAJ_WINDOW_SIZE = 80;

function trajKindClass(kind) {
  const k = String(kind || "").toLowerCase();
  if (k.includes("error") || k.includes("uncertain")) return "error";
  if (/^(step|output|verification)/.test(k)) return "step";
  if (/model|fallback|retry|routing|brain|society|daemon|reasoning/.test(k)) return "routing";
  return "";
}
function trajMatches(kind) {
  if (trajFilter === "all") return true;
  return trajKindClass(kind) === trajFilter;
}

function deriveTrajectoryPhases(journal) {
  const list = normalizeJournal(journal);
  const gaps = journalGapCards(list);
  const indexes = (pattern) => list.reduce((out, e, i) => pattern.test(e.kind) ? out.concat(i) : out, []);
  const plans = indexes(/^(plan|planning|start|run:started)$/i);
  const work = indexes(/^(step|worker-task-step|assistant|tool(?:_use|_result)?|command|action|work|run:work)$/i);
  const checkpoints = indexes(/^checkpoint$/i);
  const checkpointFailed = list.some((e) => /^checkpoint-error$/i.test(e.kind));
  const proofs = indexes(/^(verification|proof|result|uncertain|run:finished)$/i);
  const failed = list.some((e) => /^(failure|failed|run:failed)$/i.test(e.kind) ||
    (/^run:finished$/i.test(e.kind) && /^(failed|error|killed|stopped)$/i.test(e.status)) ||
    /^(failed|error|killed|stopped)$/i.test(e.status) ||
    (/^(verification|proof)$/i.test(e.kind) && /\b(?:failed|failure|error)\b/i.test(e.text)));
  const verified = list.some((e) => /^(verification|proof|run:finished)$/i.test(e.kind) &&
    (e.verified || e.status === "verified" ||
      (/\bverified\b/i.test(e.text) && !/\b(?:unverified|not\s+verified|could\s+not\s+be\s+verified|uncertain)\b/i.test(e.text))));
  const gapBetween = (from, to) => gaps.some((g) => g.index > from && g.index <= to);
  const phaseState = (seen, later) => {
    if (!seen.length) return later.length ? "uncertain" : (gaps.length ? "uncertain" : "pending");
    const last = seen[seen.length - 1];
    const following = later.filter((index) => index > last);
    if (!following.length) return "active";
    return gapBetween(last, following[0]) ? "uncertain" : "complete";
  };
  const planState = phaseState(plans, work.concat(checkpoints, proofs).sort((a, b) => a - b));
  let workState = phaseState(work, checkpoints.concat(proofs).sort((a, b) => a - b));
  const lastPlan = plans.length ? plans[plans.length - 1] : -1;
  if (work.length && gaps.some((g) => g.index > lastPlan && g.index <= work[work.length - 1])) workState = "uncertain";
  if (!work.length && checkpoints.length + proofs.length) workState = "uncertain";
  if (work.length && gapBetween(work[work.length - 1], list.length)) workState = "uncertain";
  const checkpointState = checkpointFailed ? "failed" : checkpoints.length ? "complete"
    : (proofs.length && gaps.some((g) => g.index > (work[work.length - 1] ?? -1) && g.index <= proofs[0]) ? "uncertain" : "pending");
  const proofEntry = proofs.length ? list[proofs[proofs.length - 1]] : null;
  const proofText = proofEntry ? proofEntry.text.toLowerCase() : "";
  const proofState = failed ? "failed" : verified ? "complete"
    : (proofEntry || gaps.some((g) => g.index > (work[work.length - 1] ?? -1))) ? "uncertain" : "pending";
  return [
    { id: "plan", label: "Plan", state: planState },
    { id: "work", label: "Work", state: workState },
    { id: "checkpoint", label: "Checkpoint", state: checkpointState },
    { id: "proof", label: "Proof", state: proofState === "active" && /verif|checking/.test(proofText) ? "active" : proofState }
  ];
}
function phaseStripHtml(journal) {
  return deriveTrajectoryPhases(journal).map((p) =>
    '<li class="phase ' + p.state + '"' + (p.state === "active" ? ' aria-current="step"' : "") +
    ' aria-label="' + esc(p.label + ": " + p.state) + '"><b>' + esc(p.label) + '</b><span>' +
    esc(p.state) + '</span></li>').join("");
}
function journalGapCards(journal) {
  const list = normalizeJournal(journal);
  const cards = [];
  const add = (from, to, index, unknown) => {
    const card = unknown ? { unknown: true, index } : { from, to, index };
    if (!cards.some((g) => unknown
      ? g.unknown && g.index === index
      : !g.unknown && g.from === from && g.to === to)) cards.push(card);
  };
  const addUncovered = (from, to, index) => {
    let next = from;
    const covered = cards.filter((g) => !g.unknown && g.from <= to && g.to >= from)
      .sort((a, b) => a.from - b.from);
    for (const gap of covered) {
      if (gap.from > next) add(next, Math.min(to, gap.from - 1), index, false);
      next = Math.max(next, gap.to + 1);
      if (next > to) return;
    }
    if (next <= to) add(next, to, index, false);
  };
  for (const [index, e] of list.entries()) {
    if (e.kind === "journal-gap" || e.recordingDegraded) {
      if (Array.isArray(e.gaps) && e.gaps.length) for (const g of e.gaps) add(g.from, g.to, index, false);
      else add(null, null, index, true);
    }
    if (e.sequenceUnknown && (!Array.isArray(e.gaps) || !e.gaps.length)) add(null, null, index, true);
  }
  let previous = null;
  for (const [index, e] of list.entries()) {
    if (e.seq == null) { previous = null; continue; }
    if (previous && e.seq > previous.seq + 1) addUncovered(previous.seq + 1, e.seq - 1, index);
    else if (previous && e.seq <= previous.seq) add(null, null, index, true);
    previous = { seq: e.seq };
  }
  return cards.sort((a, b) => a.index - b.index ||
    (a.unknown === b.unknown ? (a.unknown ? 0 : a.from - b.from) : (a.unknown ? -1 : 1)));
}
function journalFrameToEntry(frame, startedAt) {
  if (!frame || typeof frame !== "object") return null;
  const kind = String(frame.event || frame.kind || frame.type || "event");
  const messageText = frame.message && typeof frame.message === "object" && Array.isArray(frame.message.content)
    ? frame.message.content.map((part) => part && typeof part.text === "string" ? part.text : "").filter(Boolean).join("\n") : "";
  const text = [frame.text, frame.detail, typeof frame.message === "string" ? frame.message : messageText, frame.title, frame.result]
    .find((value) => typeof value === "string" && value.trim()) ||
    [frame.provider, frame.model, frame.route && frame.route.provider, frame.route && frame.route.model]
      .filter((value) => typeof value === "string" && value.trim()).join(" / ") || kind;
  const t = Number(frame.t), start = Number(startedAt);
  const atMs = frame.elapsedMs != null ? frame.elapsedMs
    : frame.atMs != null ? frame.atMs
      : frame.offsetMs != null ? frame.offsetMs
        : (Number.isFinite(t) && Number.isFinite(start) ? Math.max(0, t - start) : 0);
  return normalizeJournalEntry({ ...frame, seq: frame.seq, kind, text, atMs }, 0);
}
function registryStepsToJournal(steps) {
  return normalizeJournal((Array.isArray(steps) ? steps : []).map((s) => ({
    atMs: s && (s.offsetMs != null ? s.offsetMs : s.atMs),
    kind: s && s.kind,
    text: s ? [s.title, s.detail].filter(Boolean).join("\n") : "",
    seq: s && s.seq
  })));
}
function boundedJournalWindow(journal, cursor, limit, windowStart) {
  const list = normalizeJournal(journal);
  const cap = Math.max(1, Math.min(120, Math.trunc(Number(limit) || 80)));
  if (list.length <= cap) return list;
  const start = windowStart == null
    ? Math.max(0, Math.min(list.length - cap, (cursor == null ? list.length - 1 : Math.trunc(Number(cursor))) - Math.floor(cap / 2)))
    : Math.max(0, Math.min(list.length - cap, Math.trunc(Number(windowStart)) || 0));
  return list.slice(start, start + cap);
}
function reconstructReplay(run, cursor) {
  const journal = runJournal(run);
  const n = journal.length;
  if (!n) return { cursor: -1, length: 0, journal: [], fullJournal: [], elapsedMs: 0, current: null, tokens: runTokens(run) };
  const i = Math.max(0, Math.min(n - 1, Math.trunc(Number(cursor) || 0)));
  const slice = journal.slice(0, i + 1);
  return {
    cursor: i, length: n, journal: slice, fullJournal: journal,
    elapsedMs: slice[slice.length - 1].atMs || 0,
    current: slice[slice.length - 1],
    tokens: runTokens(run)
  };
}
function journalHtml(journal, cursor, windowStart) {
  const list = normalizeJournal(journal);
  if (!list.length) return '<p class="quiet">No trajectory entries yet — the first step lands here live.</p>';
  const cap = TRAJ_WINDOW_SIZE;
  const start = list.length <= cap ? 0 : (windowStart == null
    ? Math.max(0, Math.min(list.length - cap, (cursor == null ? list.length - 1 : Math.trunc(Number(cursor))) - Math.floor(cap / 2)))
    : Math.max(0, Math.min(list.length - cap, Math.trunc(Number(windowStart)) || 0)));
  const windowed = boundedJournalWindow(list, cursor, cap, start);
  const end = start + windowed.length;
  const rows = windowed.map((entry, offset) => ({ entry, index: start + offset, order: start + offset, type: "entry" }))
    .filter((row) => trajMatches(row.entry.kind));
  if (trajFilter === "all" || trajFilter === "error") {
    rows.push(...journalGapCards(list).filter((gap) => gap.index >= start && gap.index < end)
      .map((gap) => ({ gap, index: gap.index, order: gap.index, type: "gap" })));
  }
  rows.sort((a, b) => a.order - b.order || (a.type === b.type ? 0 : (a.type === "gap" ? -1 : 1)));
  if (!rows.length) return '<p class="quiet">Nothing in this filter yet.</p>';
  const cur = cursor == null ? null : Math.trunc(Number(cursor));
  return rows.map((row) => {
    if (row.type === "gap") {
      const gap = row.gap;
      const missing = gap.unknown ? "Sequence unknown; journal position cannot be verified."
        : "Missing sequence " + esc(gap.from === gap.to ? "#" + gap.from : "#" + gap.from + "–#" + gap.to) + ".";
      const mark = cur == null ? "" : (row.index === cur ? " current" : (row.index > cur ? " ahead" : ""));
      return '<div class="tnode gap' + mark + '" role="listitem"><div class="meta"><span class="kind">UNCERTAIN</span></div>' +
        '<div class="body">' + missing + ' No recorded success.</div></div>';
    }
    const e = row.entry;
    const text = String(e.text || "");
    const head = text.split("\n")[0].slice(0, 240);
    const rest = text.slice(head.length).trim();
    const fullIdx = row.index;
    const mark = cur == null ? "" : (fullIdx === cur ? " current" : (fullIdx > cur ? " ahead" : ""));
    return '<div class="tnode ' + trajKindClass(e.kind) + mark + '" role="listitem" data-replay-idx="' + fullIdx + '">' +
      '<div class="meta"><span class="kind">' + esc(e.kind) + "</span><span>+" +
      esc(fmtDuration(e.atMs)) + "</span>" + (e.seq ? "<span>#" + esc(String(e.seq)) + "</span>" : "") + "</div>" +
      '<div class="body">' + esc(head) + "</div>" +
      (rest ? "<details><summary>Full step detail</summary><div class=\"body\">" + esc(rest.slice(0, 6000)) + "</div></details>" : "") +
      "</div>";
  }).join("");
}

function renderRunJournal() {
  if (!active) return;
  const el = $("run-journal");
  const journal = runJournal(active.run);
  const maxStart = Math.max(0, journal.length - TRAJ_WINDOW_SIZE);
  trajWindowStart = trajFollow ? maxStart : Math.min(trajWindowStart, maxStart);
  el.innerHTML = journalHtml(journal, null, trajWindowStart);
  $("run-phases").innerHTML = phaseStripHtml(journal);
  const windowEl = $("traj-window");
  windowEl.hidden = journal.length <= TRAJ_WINDOW_SIZE;
  $("traj-window-prev").disabled = trajWindowStart === 0;
  $("traj-window-next").disabled = trajWindowStart >= maxStart;
  $("traj-window-status").textContent = journal.length
    ? "Entries " + (trajWindowStart + 1) + "–" + Math.min(trajWindowStart + TRAJ_WINDOW_SIZE, journal.length) + " of " + journal.length
    : "No recorded entries";
  el.scrollTop = trajFollow ? Number.MAX_SAFE_INTEGER : 0;
  renderRunPanes();
}

function renderReplay(run, cursor) {
  const snap = reconstructReplay(run, cursor);
  replayCursor = snap.cursor < 0 ? 0 : snap.cursor;
  $("output-hud").innerHTML = trajHudHtml(run, snap.elapsedMs || run.elapsedMs || 0);
  $("output-phases").innerHTML = phaseStripHtml(snap.journal);
  $("output-journal").innerHTML = journalHtml(snap.fullJournal, snap.cursor);
  const scrub = $("replay-scrub");
  scrub.max = String(Math.max(0, snap.length - 1));
  scrub.value = String(replayCursor);
  scrub.disabled = snap.length < 2;
  scrub.style.setProperty("--wk-scrub-pct", (snap.length > 1 ? (replayCursor / (snap.length - 1)) * 100 : 0) + "%");
  scrub.setAttribute("aria-valuetext", snap.length ? "Step " + (replayCursor + 1) + " of " + snap.length : "No trajectory entries to replay");
  const cur = snap.current;
  const cp = run.checkpoint && typeof run.checkpoint === "object" && run.checkpoint.v === 1 ? run.checkpoint : null;
  $("replay-pos").textContent = (snap.length
    ? ("Step " + (snap.cursor + 1) + " of " + snap.length + (cur ? " · " + cur.kind + " · +" + fmtDuration(cur.atMs) : ""))
    : "No trajectory entries to replay.") + (cp ? " · checkpoint at step " + (Math.max(0, Math.trunc(Number(cp.step) || 0))) : "");
}

async function attachRegistryJournal(base, id) {
  if (!active || !id) return;
  if (active.run.registryJournal && active.run.registryJournal.length) return;
  try {
    const r = await daemonJson(base, "/runs/" + encodeURIComponent(id) + "/replay", { method: "GET" });
    const steps = r && r.data && (r.data.steps || r.data.journal);
    const mapped = registryStepsToJournal(Array.isArray(steps) ? steps : []);
    if (mapped.length) {
      active.run.registryJournal = mapped;
      active.run.journal = mapped;
      renderRunJournal();
    }
  } catch { /* local poll journal remains the fallback timeline */ }
}

async function streamDaemonJournal(base, id, signal) {
  let after = 0, startedAt = null;
  while (!signal.aborted) {
    const headers = { Accept: "text/event-stream" };
    const tok = daemonTokenFor(base);
    if (tok) headers.Authorization = "Bearer " + tok;
    const url = base + "/runs/" + encodeURIComponent(id) + "/stream?after=" + after;
    const response = await fetch(url, { headers, credentials: "include", signal });
    if (!response.ok) throw new Error("journal stream HTTP " + response.status);
    if (!response.body) throw new Error("journal stream has no readable body");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = "", ended = false, reconnect = false;
    const consume = (block) => {
      let event = "message";
      const data = [];
      for (const line of block.replace(/\r/g, "").split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
      }
      if (event === "end") { ended = true; return; }
      if (event === "gap") { reconnect = true; return; }
      if (!data.length) return;
      let frame;
      try { frame = JSON.parse(data.join("\n")); }
      catch { throw new Error("journal stream contained invalid JSON"); }
      if (!frame || typeof frame !== "object" || Array.isArray(frame)) throw new Error("journal stream contained an invalid frame");
      if (startedAt == null && Number.isFinite(Number(frame.t))) startedAt = Number(frame.t);
      const entry = journalFrameToEntry(frame, startedAt == null ? 0 : startedAt);
      if (!entry || !active || active.daemonId !== id) return;
      const existing = active.run.registryJournal || [];
      const duplicate = entry.seq != null && existing.some((item) => item.seq === entry.seq &&
        item.kind === entry.kind && item.text === entry.text && JSON.stringify(item.gaps || []) === JSON.stringify(entry.gaps || []));
      if (duplicate) { after = Math.max(after, entry.seq); return; }
      const journal = existing.concat(entry);
      active.run.registryJournal = journal;
      active.run.journal = journal;
      if (entry.seq != null) after = Math.max(after, entry.seq);
      const route = frame.route && typeof frame.route === "object" ? frame.route
        : (frame.outcome && typeof frame.outcome === "object" ? frame.outcome : {});
      const provider = frame.provider || frame.providerId || route.provider;
      const model = frame.model || route.model;
      if (typeof provider === "string") active.run.engine = provider;
      if (typeof model === "string") active.run.model = model;
      if (frame.tokens && typeof frame.tokens === "object") active.run.tokens = runTokens({ tokens: frame.tokens });
      const usage = frame.usage || frame.usageMetadata || (frame.message && frame.message.usage);
      if (usage && typeof usage === "object") recordUsage(active.run, usage);
      renderRunJournal();
      renderTrajHud();
    };
    try {
      while (!signal.aborted && !ended && !reconnect) {
        const { done, value } = await reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true });
        let boundary;
        while ((boundary = pending.indexOf("\n\n")) >= 0) {
          const block = pending.slice(0, boundary);
          pending = pending.slice(boundary + 2);
          consume(block);
          if (ended || reconnect) break;
        }
      }
    } finally {
      if (ended || reconnect || signal.aborted) await reader.cancel().catch(() => {});
    }
    if (signal.aborted || ended) return;
    if (reconnect) continue;
    throw new Error("journal stream ended before its terminal marker");
  }
}

function markJournalStreamUncertain(id) {
  if (!active || active.daemonId !== id) return;
  const existing = active.run.registryJournal && active.run.registryJournal.length
    ? active.run.registryJournal : normalizeJournal(active.run.journal);
  const warning = normalizeJournalEntry({
    kind: "journal-gap", seq: null,
    text: "UNCERTAIN: live daemon journal stream was interrupted. Unobserved frames are not inferred."
  }, existing.length);
  active.run.registryJournal = existing.concat(warning);
  active.run.journal = active.run.registryJournal;
  setStep("Live journal interrupted — unobserved trajectory state is UNCERTAIN.");
  renderRunJournal();
  renderTrajHud();
}

(() => {
  const livePhases = document.createElement("ol");
  livePhases.className = "phase-strip";
  livePhases.id = "run-phases";
  livePhases.setAttribute("aria-label", "Four-stage trajectory phase state");
  $("budget-note").insertAdjacentElement("afterend", livePhases);

  const windowControls = document.createElement("div");
  windowControls.className = "traj-window";
  windowControls.id = "traj-window";
  windowControls.hidden = true;
  const previous = document.createElement("button");
  previous.type = "button";
  previous.className = "ghost";
  previous.id = "traj-window-prev";
  previous.setAttribute("aria-label", "Show earlier trajectory entries");
  previous.textContent = "Earlier entries";
  const status = document.createElement("span");
  status.id = "traj-window-status";
  status.setAttribute("aria-live", "polite");
  const next = document.createElement("button");
  next.type = "button";
  next.className = "ghost";
  next.id = "traj-window-next";
  next.setAttribute("aria-label", "Show later trajectory entries");
  next.textContent = "Later entries";
  windowControls.append(previous, status, next);
  $("run-journal").before(windowControls);

  const replayPhases = document.createElement("ol");
  replayPhases.className = "phase-strip";
  replayPhases.id = "output-phases";
  replayPhases.setAttribute("aria-label", "Recorded replay phase state");
  $("replay-bar").insertAdjacentElement("afterend", replayPhases);

  previous.addEventListener("click", () => {
    if (!active) return;
    trajFollow = false;
    trajWindowStart = Math.max(0, trajWindowStart - TRAJ_WINDOW_SIZE);
    $("traj-follow").textContent = "Follow live";
    $("traj-follow").setAttribute("aria-pressed", "false");
    renderRunJournal();
  });
  next.addEventListener("click", () => {
    if (!active) return;
    trajFollow = false;
    trajWindowStart = Math.min(Math.max(0, runJournal(active.run).length - TRAJ_WINDOW_SIZE), trajWindowStart + TRAJ_WINDOW_SIZE);
    $("traj-follow").textContent = "Follow live";
    $("traj-follow").setAttribute("aria-pressed", "false");
    renderRunJournal();
  });
})();
