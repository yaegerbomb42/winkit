/* Winkit diagnostics export (spec PR #629 §6): one-click redacted
   support report. Pure and dependency-free: browser
   (window.WinkitDiagnostics) + Node (module.exports) for tests.
   Allowlist construction — task/file/output text never enters, secret-
   named keys are dropped at any depth, and every surviving string is
   shape-redacted. Preview before copy/download is the UI's job. */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.WinkitDiagnostics = api;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";
  const LIMITS = { runs: 20, errors: 20, field: 500, message: 1000, list: 50 };
  const str = (v, cap) => String(v == null ? "" : v).slice(0, cap || LIMITS.field);
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const bool = (v) => (typeof v === "boolean" ? v : null);

  function secretPatterns() {
    return [
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
      /\bsk-ant-[A-Za-z0-9_-]{8,}/g, /\bsk-or-v1-[A-Za-z0-9_-]{8,}/g,
      /\bsk-proj-[A-Za-z0-9_-]{8,}/g, /\bsk-[A-Za-z0-9_-]{8,}/g,
      /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}/g, /\bwhsec_[A-Za-z0-9]{16,}/g,
      /\bgsk_[A-Za-z0-9]{20,}/g, /\bAIza[0-9A-Za-z_-]{20,}/g,
      /\bhf_[A-Za-z0-9]{20,}/g, /\bnpm_[A-Za-z0-9]{20,}/g,
      /\bxai-[A-Za-z0-9]{20,}/g, /\bgh[pousr]_[A-Za-z0-9]{8,}/g,
      /\bgithub_pat_[A-Za-z0-9_]{16,}/g, /\bglpat-[A-Za-z0-9_-]{16,}/g,
      /\bAKIA[0-9A-Z]{16}\b/g, /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
      /\bnvapi-[A-Za-z0-9_-]{16,}/g, /\bfw_[A-Za-z0-9]{20,}/g,
      /\bvck_[A-Za-z0-9]{20,}/g, /\bcsk-[A-Za-z0-9_-]{16,}/g,
      /\bpplx-[A-Za-z0-9_-]{16,}/g, /\bya29\.[A-Za-z0-9_-]{10,}/g,
      /\b(?:wks|wkt|wkr)_[A-Za-z0-9_-]{16,}/g, /\bhsurr:[A-Za-z0-9._~+/-]+/g,
      /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
      /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/g,
      /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/]+/g,
      /https:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\/[A-Za-z0-9/_-]+/g,
      /\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/gi,
      /(\bAuthorization\s*:\s*(?:Basic|Bearer|Token)\s+)[A-Za-z0-9._~+/-]+=*/gi,
      /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+(?::[^\s/@]*)?(@)/gi,
      /([?&](?:api[_-]?key|key|token|secret|password|auth)=)[^&\s"']+/gi,
      /((?:^|[\s{,;"'])(?:[A-Za-z0-9_-]*?(?:api[_-]?key|secret|password|passwd|access[_-]?token|auth[_-]?token|refresh[_-]?token|client[_-]?secret|token|auth|cookie|session[_-]?id))["']?\s*[:=]\s*["']?)[^\s"',}]+/gi,
    ];
  }
  function redactText(value) {
    let out = String(value == null ? "" : value);
    for (const re of secretPatterns())
      out = out.replace(re, (m, prefix, at) => (prefix ? prefix + "[redacted]" + (at === "@" ? "@" : "") : "[redacted]"));
    out = out.replace(/\/(?:home|Users)\/[^/\s"']+/g, "~")
             .replace(/\/root(?=\/|$)/g, "~")
             .replace(/[A-Za-z]:\\Users\\[^\\\s"']+/g, "~");
    return out;
  }
  const clean = (v, cap) => redactText(str(v, (cap || LIMITS.field) * 4)).slice(0, cap || LIMITS.field);

  function isSecretKey(key) {
    const words = String(key).replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    if (!words.length) return true;
    if (words.length === 1 && ["token", "auth", "vault", "apikey", "key", "keys", "cookie", "env"].includes(words[0])) return true;
    const nouns = new Set(["secret", "secrets", "password", "passwd", "authorization", "cookie", "credential", "credentials", "bearer", "vault"]);
    if (words.some((w) => nouns.has(w))) return true;
    if (words[words.length - 1] === "token" || words[words.length - 1] === "key") return true;
    return false;
  }
  function redactValue(value, depth) {
    const d = depth || 0;
    if (d > 8) return "[truncated]";
    if (typeof value === "string") return clean(value, LIMITS.message);
    if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
    if (Array.isArray(value)) return value.slice(0, LIMITS.list).map((v) => redactValue(v, d + 1));
    if (typeof value === "object") {
      const out = {};
      for (const [k, v] of Object.entries(value).slice(0, LIMITS.list)) {
        if (isSecretKey(k)) continue;
        out[clean(k, 80)] = redactValue(v, d + 1);
      }
      return out;
    }
    return undefined;
  }

  const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
  function buildReport(input) {
    const i = obj(input), w = obj(i.winkit), rt = obj(i.runtime), p = obj(i.provider);
    const runs = (Array.isArray(i.runs) ? i.runs : []).slice(0, LIMITS.runs).map((raw) => {
      const r = obj(raw), j = obj(r.journal), t = obj(r.tokens);
      return {
        id: clean(r.id, 120), status: clean(r.status, 60),
        outcome: clean(r.outcome, 60) || null,
        startedAt: clean(r.startedAt, 40) || null, endedAt: clean(r.endedAt, 40) || null,
        providerId: clean(r.providerId, 80) || null, model: clean(r.model, 160) || null,
        error: r.error ? clean(r.error, LIMITS.message) : null,
        checkpointId: clean(r.checkpointId, 120) || null,
        journal: { lastSeq: num(j.lastSeq), gaps: Array.isArray(j.gaps) ? j.gaps.slice(0, 20).map(num) : [],
          corrupt: num(j.corrupt), truncatedTail: bool(j.truncatedTail), incomplete: bool(j.incomplete) },
        tokens: { input: num(t.input), output: num(t.output) },
      };
    });
    const errors = (Array.isArray(i.errors) ? i.errors : []).slice(0, LIMITS.errors).map((raw) => {
      const e = obj(raw);
      return { at: clean(e.at, 40) || null, class: clean(e.class, 80) || null,
        message: clean(e.message, LIMITS.message) };
    });
    return {
      kind: "winkit-diagnostics", schema: 1,
      generatedAt: clean(i.generatedAt, 40) || new Date().toISOString(),
      winkit: { version: clean(w.version, 80) || null, commit: clean(w.commit, 64) || null,
        mode: clean(w.mode, 40) || null },
      runtime: { browser: clean(rt.browser, 300) || null, platform: clean(rt.platform, 80) || null,
        language: clean(rt.language, 40) || null, online: bool(rt.online),
        executionMode: clean(rt.executionMode, 40) || null,
        daemonHealth: clean(rt.daemonHealth, 300) || null, daemonMode: clean(rt.daemonMode, 40) || null },
      provider: { id: clean(p.id, 80) || null, model: clean(p.model, 160) || null },
      runs, errors,
      reproduction: clean(i.reproduction, LIMITS.message) || null,
      note: "Secrets, task text, file contents and outputs are excluded by construction; every string is shape-redacted.",
    };
  }
  function formatText(report) {
    const r = obj(report), lines = ["Winkit diagnostic report (redacted)",
      "Generated: " + (r.generatedAt || "?"),
      "Winkit: version " + (obj(r.winkit).version || "?") + " commit " + (obj(r.winkit).commit || "?") +
        " mode " + (obj(r.winkit).mode || "?"),
      "Runtime: " + [obj(r.runtime).executionMode, obj(r.runtime).browser, obj(r.runtime).daemonHealth].filter(Boolean).join(" · "),
      "Provider: " + (obj(r.provider).id || "?") + " model " + (obj(r.provider).model || "?"), ""];
    for (const run of r.runs || [])
      lines.push("Run " + run.id + " status=" + run.status + " outcome=" + (run.outcome || "?") +
        " started=" + (run.startedAt || "?") + " checkpoint=" + (run.checkpointId || "-") +
        " journalSeq=" + (run.journal && run.journal.lastSeq) +
        (run.error ? "\n  error: " + run.error : ""));
    for (const e of r.errors || []) lines.push("Error " + (e.at || "") + " [" + (e.class || "?") + "] " + e.message);
    if (r.reproduction) lines.push("", "Reproduction: " + r.reproduction);
    lines.push("", r.note || "");
    return redactText(lines.join("\n"));
  }

  /* Browser UI, lazy-loaded on first click so landing payload is
     untouched: preview dialog, copy, JSON/text download. */
  function openUI() {
    if (typeof document === "undefined") return;
    var dlg = document.getElementById("diagnostics-dialog");
    if (!dlg) {
      dlg = document.createElement("dialog"); dlg.id = "diagnostics-dialog";
      dlg.setAttribute("aria-labelledby", "diagnostics-title");
      dlg.style.cssText = "max-width:min(720px,92vw);width:720px;border-radius:16px";
      dlg.innerHTML = '<h2 id="diagnostics-title">Diagnostic report</h2>' +
        "<p>Preview exactly what will be shared. Secrets, task text, file contents and outputs are excluded; every string is redacted.</p>" +
        '<textarea id="diagnostics-preview" readonly rows="18" style="width:100%;font-family:monospace;font-size:12px"></textarea>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">' +
        '<button type="button" id="diagnostics-copy">Copy report</button>' +
        '<button type="button" id="diagnostics-download-json">Download JSON</button>' +
        '<button type="button" id="diagnostics-download-text">Download text</button>' +
        '<button type="button" id="diagnostics-close">Close</button>' +
        '<span id="diagnostics-status" role="status"></span></div>';
      document.body.appendChild(dlg);
      var report = null;
      var ls = function (k) { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch (e) { return null; } };
      var download = function (name, text, type) { var a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([text], { type: type })); a.download = name; a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000); };
      dlg._gather = async function () {
        var settings = ls("winkit.v2.settings") || {}, runs = ls("winkit.v2.runs") || [], health = null;
        try { var c = new AbortController(); setTimeout(function () { c.abort(); }, 2500);
          var r = await fetch("https://api.winkit.live/health", { signal: c.signal });
          if (r.ok) health = await r.json(); } catch (e) { /* unreachable is data */ }
        report = buildReport({
          winkit: { version: health && health.version, commit: health && health.commit, mode: health && health.mode },
          runtime: { browser: navigator.userAgent, platform: navigator.platform, language: navigator.language,
            online: navigator.onLine, executionMode: settings.runnerUrl ? "paired-daemon" : "browser",
            daemonHealth: health ? "ok mode " + health.mode + " vmAttach " + !!health.vmAttach : "unreachable",
            daemonMode: health && health.mode },
          provider: { id: settings.providerId, model: settings.model },
          runs: (Array.isArray(runs) ? runs : []).map(function (r) { return { id: r.id, status: r.status,
            outcome: r.outcome, startedAt: r.startedAt, endedAt: r.endedAt,
            error: typeof r.error === "string" ? r.error : null, checkpointId: r.checkpointId,
            model: r.model, providerId: r.providerId }; }),
        });
        document.getElementById("diagnostics-preview").value = formatText(report);
        document.getElementById("diagnostics-status").textContent = "";
      };
      document.getElementById("diagnostics-copy").addEventListener("click", async function () {
        try { await navigator.clipboard.writeText(document.getElementById("diagnostics-preview").value);
          document.getElementById("diagnostics-status").textContent = "Copied."; }
        catch (e) { document.getElementById("diagnostics-preview").select();
          document.getElementById("diagnostics-status").textContent = "Select and copy manually."; }
      });
      document.getElementById("diagnostics-download-json").addEventListener("click", function () {
        if (report) download("winkit-diagnostics.json", JSON.stringify(report, null, 2), "application/json"); });
      document.getElementById("diagnostics-download-text").addEventListener("click", function () {
        if (report) download("winkit-diagnostics.txt", formatText(report), "text/plain"); });
      document.getElementById("diagnostics-close").addEventListener("click", function () { dlg.close(); });
    }
    dlg._gather().then(function () { if (dlg.showModal) dlg.showModal(); else dlg.setAttribute("open", ""); });
  }
  return { LIMITS, redactText, redactValue, isSecretKey, buildReport, formatText, openUI };
});
