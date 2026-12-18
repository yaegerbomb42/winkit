/* Pulse (Curaitor) — additive enhancement layer.
 *
 * The shipped app is a Lovable-generated bundle with source not in this repo:
 * its feed is bundled mock data filtered by the domains you pick on the
 * onboarding screen, and it works fully offline. This layer never touches
 * the bundle's internals. It only:
 *   - probes the yaeger-api health endpoint (read-only) and shows a small
 *     honest status pill: "AI live" vs "Offline · bundled picks";
 *   - offers an optional "AI enhance" button that asks /api/llm/chat for a
 *     short briefing on the domains selected on screen (best-effort DOM
 *     read, falls back to a generic prompt), with a hard timeout and a
 *     graceful offline message — the bundled feed below never changes;
 *   - adds accessible names to icon-only buttons, focus-visible styling,
 *     and prefers-reduced-motion support.
 * Exposes window.PulseAPI = { health(), enhance(interests), buildPrompt() }
 * for tests and future bundle rebuilds. Every failure path is silent
 * except the status pill text.
 */
(function () {
  "use strict";
  var API = (window.YAEGER_API || "https://147-224-158-118.sslip.io/api").replace(/\/$/, "");

  function buildPrompt(interests) {
    var list = (interests || []).filter(Boolean);
    var domains = list.length ? list.join(", ") : "the topics this week (film, tech, food, games, finance)";
    return {
      messages: [
        {
          role: "system",
          content:
            "You are Pulse, a personal feed curator. Reply with a short, skimmable briefing: " +
            "3-5 picks the user would love, one line each, no preamble.",
        },
        {
          role: "user",
          content: "Give me today's curated briefing for these interests: " + domains + ".",
        },
      ],
    };
  }

  async function health(timeoutMs) {
    var ctrl = ("AbortController" in window) ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, timeoutMs || 4000) : null;
    try {
      var res = await fetch(API + "/health", { signal: ctrl ? ctrl.signal : undefined });
      if (!res.ok) return { ok: false, status: res.status };
      var data = await res.json().catch(function () { return {}; });
      // The YAEGER_API_BRIDGE offline fallback answers /api/health itself
      // when the network/API is down — that is NOT a live backend. Treat it
      // as offline so the status pill stays honest.
      if (data.service === "offline-fallback") return { ok: false, offlineFallback: true };
      return { ok: true, status: res.status, litellm: !!data.litellm, service: data.service || null };
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function enhance(interests, timeoutMs) {
    var ctrl = ("AbortController" in window) ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, timeoutMs || 20000) : null;
    try {
      var res = await fetch(API + "/llm/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildPrompt(interests)),
        signal: ctrl ? ctrl.signal : undefined,
      });
      if (!res.ok) return { ok: false, status: res.status, text: null };
      var data = await res.json().catch(function () { return {}; });
      var text = data.content || data.text || (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || null;
      // Bridge offline fallback fabricates a chat-shaped reply ("Offline
      // fallback active…") — surface it as unavailable, not as a briefing.
      if (text && text.indexOf("Offline fallback active") === 0) return { ok: false, offlineFallback: true, text: null };
      return { ok: !!text, status: res.status, text: text, model: data.model || null };
    } catch (e) {
      return { ok: false, error: String(e && e.message || e), text: null };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  window.PulseAPI = { health: health, enhance: enhance, buildPrompt: buildPrompt, apiBase: API };

  function selectedDomainsFromDom() {
    // Onboarding buttons carry a selected style (border-primary) when active.
    var picked = [];
    document.querySelectorAll("button").forEach(function (b) {
      var cls = b.className || "";
      if (typeof cls === "string" && cls.indexOf("border-primary") !== -1) {
        var label = (b.textContent || "").trim().split("\n")[0].trim();
        if (label && label.length <= 40) picked.push(label);
      }
    });
    return picked;
  }

  function labelControls(root) {
    (root || document).querySelectorAll("button, a").forEach(function (el) {
      if (el.getAttribute("aria-label") || el.getAttribute("aria-labelledby")) return;
      var name = (el.getAttribute("title") || el.textContent || "").trim().replace(/\s+/g, " ");
      if (name) el.setAttribute("aria-label", name.slice(0, 80));
    });
    document.querySelectorAll("main img, #root img").forEach(function (img) {
      if (!img.getAttribute("alt")) img.setAttribute("alt", "");
    });
  }

  function mount() {
    if (document.getElementById("pulse-enhance")) return;
    var style = document.createElement("style");
    style.textContent =
      ":focus-visible{outline:2px solid #a78bfa!important;outline-offset:2px!important}" +
      "@media (prefers-reduced-motion: reduce){*,*::before,*::after{animation-duration:0.01ms!important;transition-duration:0.01ms!important;scroll-behavior:auto!important}}";
    document.head.appendChild(style);

    var wrap = document.createElement("div");
    wrap.id = "pulse-enhance";
    wrap.style.cssText = "position:fixed;left:12px;bottom:12px;z-index:120;display:flex;flex-direction:column;gap:8px;max-width:min(92vw,420px);font:13px/1.45 system-ui,sans-serif;";
    var pill = document.createElement("div");
    pill.id = "pulse-status";
    pill.setAttribute("role", "status");
    pill.setAttribute("aria-live", "polite");
    pill.style.cssText = "align-self:flex-start;background:rgba(10,10,20,.82);border:1px solid rgba(255,255,255,.18);border-radius:999px;padding:5px 12px;color:#e5e7eb;";
    pill.textContent = "Pulse · checking AI…";
    var btn = document.createElement("button");
    btn.type = "button";
    btn.id = "pulse-ai-btn";
    btn.setAttribute("aria-label", "Ask Pulse AI for a briefing on your selected interests");
    btn.style.cssText = "align-self:flex-start;cursor:pointer;background:#7c3aed;color:#fff;border:0;border-radius:999px;padding:8px 16px;font:inherit;font-weight:600;";
    btn.textContent = "✨ AI briefing";
    var panel = document.createElement("div");
    panel.id = "pulse-ai-panel";
    panel.hidden = true;
    panel.setAttribute("role", "region");
    panel.setAttribute("aria-label", "AI briefing result");
    panel.style.cssText = "background:rgba(10,10,20,.92);border:1px solid rgba(167,139,250,.45);border-radius:16px;padding:14px 16px;color:#f3f4f6;white-space:pre-wrap;max-height:40vh;overflow:auto;";
    btn.addEventListener("click", function () {
      panel.hidden = false;
      panel.textContent = "Asking Pulse AI…";
      btn.disabled = true;
      enhance(selectedDomainsFromDom()).then(function (r) {
        btn.disabled = false;
        if (r.ok && r.text) {
          panel.textContent = r.text;
        } else {
          panel.textContent =
            "AI is unavailable right now (offline or the curator service is down). " +
            "Your bundled picks below still work — try again when you're back online.";
        }
      });
    });
    wrap.appendChild(pill); wrap.appendChild(btn); wrap.appendChild(panel);
    document.body.appendChild(wrap);

    labelControls(document);
    if (window.MutationObserver) {
      var pending = false;
      new MutationObserver(function () {
        if (pending) return; pending = true;
        requestAnimationFrame(function () { pending = false; labelControls(document); });
      }).observe(document.getElementById("root") || document.body, { childList: true, subtree: true });
    }

    // /api/health can be green while the LLM backend itself is down
    // (health reports litellm:false) — never claim "AI live" in that case.
    function statusText(h) {
      if (!h.ok) return "Pulse · offline · bundled picks";
      if (h.litellm) return "Pulse · AI live — bundled picks + on-demand briefing";
      return "Pulse · AI backend unavailable — bundled picks";
    }
    function refreshStatus() {
      health().then(function (h) { pill.textContent = statusText(h); });
    }
    refreshStatus();
    window.addEventListener("offline", function () { pill.textContent = "Pulse · offline · bundled picks"; });
    window.addEventListener("online", refreshStatus);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
  else mount();
})();
