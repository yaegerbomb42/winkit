/* Winkit delivery receipt: the signature end-of-run report (spec #629 §4).
   Built only from recorded run data. Missing data is named, never invented:
   unknown cost is null (not $0), unverified/uncertain never get green. */
(function (root) {
  "use strict";
  var SECRET = /\b(sk-[A-Za-z0-9_-]{12,}|gsk_[A-Za-z0-9]{12,}|gh[pousr]_[A-Za-z0-9]{12,}|AIza[A-Za-z0-9_-]{12,}|xai-[A-Za-z0-9]{12,}|Bearer\s+[A-Za-z0-9._-]{12,})/g;
  function scrub(s) { return String(s == null ? "" : s).replace(SECRET, "[redacted]"); }
  function esc(s) {
    return scrub(s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }
  function num(v) { var n = Number(v); return Number.isFinite(n) && n > 0 ? Math.round(n) : 0; }
  function fmtDuration(ms) {
    ms = num(ms); if (!ms) return "not recorded";
    var s = Math.round(ms / 1000);
    if (s < 60) return s + "s";
    var m = Math.floor(s / 60); s = s % 60;
    if (m < 60) return m + "m" + (s ? " " + s + "s" : "");
    return Math.floor(m / 60) + "h " + (m % 60) + "m";
  }
  function finalState(run) {
    var st = String(run.status || "").toLowerCase();
    if (/uncertain/.test(st)) return "UNCERTAIN";
    if (/fail|error/.test(st)) return "Failed";
    if (/stop|kill|cancel/.test(st)) return "Stopped";
    if (run.verification === "verified") return "Verified";
    return "Unverified";
  }
  var NEXT = {
    Verified: "The requested checks passed. Here is the evidence.",
    Unverified: "The run finished, but verification did not complete. Review before relying on this.",
    UNCERTAIN: "Winkit cannot establish whether the action succeeded. Do not repeat it until you check the destination.",
    Stopped: "The run was stopped. Resume from the last checkpoint or start a new task.",
    Failed: "The run could not finish. Check the failure below, then retry or adjust the task."
  };
  function buildReceipt(run, opts) {
    run = run && typeof run === "object" ? run : {};
    opts = opts || {};
    var journal = Array.isArray(run.journal) ? run.journal : [];
    var output = scrub(run.output || "");
    var state = finalState(run);
    var deliverables = [];
    journal.forEach(function (e) {
      var t = scrub(e && e.text || "");
      var m = t.match(/\b(?:wrote|created|saved|generated)\s+([^\s,;]+\.[A-Za-z0-9]{1,8})\b/i);
      if (m && deliverables.indexOf(m[1]) < 0) deliverables.push(m[1]);
      if (e && /^(file|artifact)$/i.test(e.kind || "") && t && deliverables.indexOf(t.slice(0, 120)) < 0)
        deliverables.push(t.slice(0, 120));
    });
    if (output && !deliverables.length) deliverables.push("Output text (" + output.length + " chars, below)");
    var checks = [];
    var detail = run.verificationDetail && typeof run.verificationDetail === "object" ? run.verificationDetail : {};
    (Array.isArray(detail.checks) ? detail.checks : []).forEach(function (c) {
      checks.push({ name: scrub(c.name || "check").slice(0, 120), ok: !!c.ok, evidence: scrub(c.evidence || "").slice(0, 300) });
    });
    journal.forEach(function (e) {
      if (e && /verif|test|check/i.test(e.kind || ""))
        checks.push({ name: scrub(e.kind).slice(0, 60), ok: !/fail|error/i.test(e.text || ""), evidence: scrub(e.text || "").slice(0, 300) });
    });
    if (run.verification === "verified" && !checks.length)
      checks.push({ name: "verification", ok: true, evidence: scrub(detail.note || "recorded as verified") });
    var sources = [];
    (output + "\n" + journal.map(function (e) { return e && e.text || ""; }).join("\n"))
      .replace(/https?:\/\/[^\s)>\]"']+/g, function (u) {
        u = u.replace(/[.,;]+$/, "");
        if (sources.indexOf(u) < 0 && sources.length < 20) sources.push(u);
        return u;
      });
    var tokens = run.tokens && typeof run.tokens === "object" ? run.tokens : {};
    var tok = { prompt: num(tokens.prompt), completion: num(tokens.completion),
      total: num(tokens.total) || num(tokens.prompt) + num(tokens.completion), calls: num(tokens.calls) };
    var cost = typeof run.costUsd === "number" && Number.isFinite(run.costUsd) ? run.costUsd : null;
    var cp = run.checkpoint && typeof run.checkpoint === "object" && run.checkpoint.v === 1 ? run.checkpoint : null;
    var cpCount = journal.filter(function (e) { return e && /checkpoint/i.test(e.kind || ""); }).length;
    var uncertain = [];
    if (state === "UNCERTAIN") uncertain.push("Final outcome could not be established.");
    if (state === "Unverified") uncertain.push("Output was not verified against checks.");
    if (!checks.length) uncertain.push("No verification checks were recorded.");
    if (!tok.total) uncertain.push("Token usage was not recorded by the provider.");
    if (cost === null) uncertain.push("Cost unknown: provider did not report a price for this run.");
    if (!sources.length) uncertain.push("No sources were recorded.");
    if (run.truncated) uncertain.push("Output or journal was truncated to fit storage/share limits.");
    journal.forEach(function (e) {
      if (e && /error|fail/i.test(e.kind || "") && uncertain.length < 8)
        uncertain.push("Error during run: " + scrub(e.text || "").slice(0, 200));
    });
    return {
      kind: "delivery-receipt", version: 1,
      runId: scrub(run.id || "").slice(0, 80),
      task: scrub(run.task || "").slice(0, 2000),
      finalState: state, status: scrub(run.status || "unknown").slice(0, 40),
      executionMode: scrub(run.engine || "not recorded").slice(0, 120),
      providerId: scrub(run.providerId || "").slice(0, 80),
      model: scrub(run.model || "").slice(0, 120),
      startedAt: num(run.startedAt) || null,
      durationMs: num(run.elapsedMs), duration: fmtDuration(run.elapsedMs),
      tokens: tok, costUsd: cost,
      deliverables: deliverables.slice(0, 20), checks: checks.slice(0, 20),
      sources: sources,
      checkpoints: { count: cpCount, step: cp ? num(cp.step) : null,
        notes: cp && Array.isArray(cp.notes) ? cp.notes.length : 0 },
      uncertainItems: uncertain,
      nextAction: NEXT[state],
      replayUrl: scrub(opts.replayUrl || "").slice(0, 400000),
      outputExcerpt: output.slice(0, 2000)
    };
  }
  function costText(r) {
    return r.costUsd === null ? "unknown (not reported)" :
      "$" + r.costUsd.toFixed(r.costUsd > 0 && r.costUsd < 0.01 ? 4 : 2);
  }
  function renderReceiptHtml(r) {
    var cls = r.finalState === "Verified" ? "receipt receipt-verified" :
      r.finalState === "UNCERTAIN" ? "receipt receipt-uncertain" :
      r.finalState === "Failed" ? "receipt receipt-failed" : "receipt receipt-unverified";
    function list(items, empty) {
      return items.length ? "<ul>" + items.map(function (i) { return "<li>" + i + "</li>"; }).join("") + "</ul>"
        : "<p class=\"receipt-empty\">" + empty + "</p>";
    }
    return "<section class=\"" + cls + "\" aria-label=\"Delivery receipt\">" +
      "<h2>Delivery receipt <span class=\"receipt-state\">" + esc(r.finalState) + "</span></h2>" +
      "<p class=\"receipt-next\">" + esc(r.nextAction) + "</p>" +
      "<dl class=\"receipt-grid\">" +
      "<div><dt>Task</dt><dd>" + esc(r.task || "not recorded") + "</dd></div>" +
      "<div><dt>Execution</dt><dd>" + esc(r.executionMode) + (r.model ? " · " + esc((r.providerId ? r.providerId + "/" : "") + r.model) : " · model not recorded") + "</dd></div>" +
      "<div><dt>Duration</dt><dd>" + esc(r.duration) + "</dd></div>" +
      "<div><dt>Tokens</dt><dd>" + (r.tokens.total ? r.tokens.total + " (in " + r.tokens.prompt + " / out " + r.tokens.completion + ", " + r.tokens.calls + " calls)" : "not recorded") + "</dd></div>" +
      "<div><dt>Cost</dt><dd>" + esc(costText(r)) + "</dd></div>" +
      "<div><dt>Checkpoints</dt><dd>" + (r.checkpoints.step !== null ? "step " + r.checkpoints.step + " · " + r.checkpoints.notes + " notes" : r.checkpoints.count ? r.checkpoints.count + " recorded" : "none recorded") + "</dd></div>" +
      "</dl>" +
      "<h3>Deliverables</h3>" + list(r.deliverables.map(esc), "No deliverables recorded.") +
      "<h3>Verification checks</h3>" + list(r.checks.map(function (c) {
        return (c.ok ? "Passed" : "Failed") + ": " + esc(c.name) + (c.evidence ? " — " + esc(c.evidence) : "");
      }), "No checks recorded — treat the output as unverified.") +
      "<h3>Sources</h3>" + list(r.sources.map(function (s) {
        return "<a href=\"" + esc(s) + "\" target=\"_blank\" rel=\"noopener noreferrer\">" + esc(s) + "</a>";
      }), "No sources recorded.") +
      "<h3>Uncertain / unproven</h3>" + list(r.uncertainItems.map(esc), "Nothing outstanding recorded.") +
      (r.replayUrl ? "<p><a href=\"" + esc(r.replayUrl) + "\">Replay this run</a></p>" : "") +
      "</section>";
  }
  function receiptMarkdown(r) {
    var lines = ["# Winkit delivery receipt", "",
      "- Final state: " + r.finalState,
      "- Task: " + (r.task || "not recorded"),
      "- Execution: " + r.executionMode + (r.model ? " · " + (r.providerId ? r.providerId + "/" : "") + r.model : " · model not recorded"),
      "- Duration: " + r.duration,
      "- Tokens: " + (r.tokens.total ? r.tokens.total + " (in " + r.tokens.prompt + " / out " + r.tokens.completion + ", " + r.tokens.calls + " calls)" : "not recorded"),
      "- Cost: " + costText(r),
      "- Checkpoints: " + (r.checkpoints.step !== null ? "step " + r.checkpoints.step : r.checkpoints.count + " recorded"),
      "", "## Next safe action", "", r.nextAction, "",
      "## Deliverables", ""];
    (r.deliverables.length ? r.deliverables : ["No deliverables recorded."]).forEach(function (d) { lines.push("- " + d); });
    lines.push("", "## Verification checks", "");
    (r.checks.length ? r.checks.map(function (c) { return (c.ok ? "Passed" : "Failed") + ": " + c.name + (c.evidence ? " — " + c.evidence : ""); })
      : ["No checks recorded — treat the output as unverified."]).forEach(function (c) { lines.push("- " + c); });
    lines.push("", "## Sources", "");
    (r.sources.length ? r.sources : ["No sources recorded."]).forEach(function (s) { lines.push("- " + s); });
    lines.push("", "## Uncertain / unproven", "");
    (r.uncertainItems.length ? r.uncertainItems : ["Nothing outstanding recorded."]).forEach(function (u) { lines.push("- " + u); });
    if (r.replayUrl) lines.push("", "Replay: " + r.replayUrl);
    return scrub(lines.join("\n")) + "\n";
  }
  root.WinkitReceipt = { buildReceipt: buildReceipt, renderReceiptHtml: renderReceiptHtml, receiptMarkdown: receiptMarkdown };
})(typeof window !== "undefined" ? window : globalThis);
