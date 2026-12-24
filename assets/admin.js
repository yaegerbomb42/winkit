"use strict";
const API = /^(localhost|127\.)/.test(location.hostname) ? "http://127.0.0.1:7777" : "/winkit";
const $ = (id) => document.getElementById(id);
let providers = [];
let setupMode = false;

async function call(path, opts = {}) {
  const r = await fetch(API + path, {
    credentials: "include",
    headers: { "content-type": "application/json" },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || ("HTTP " + r.status));
  return data;
}
// Provider fields (model/baseUrl admin-entered + persisted, label/note
// from catalog data) render into innerHTML text and attributes: escape
// every interpolation or a stored value executes in the admin origin.
function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function msg(id, text, ok) {
  const el = $(id);
  el.textContent = text || "";
  el.className = "msg " + (ok ? "ok" : text ? "err" : "");
}

async function refreshStatus() {
  const s = await call("/admin/status");
  setupMode = !s.configured && s.setupAvailable;
  $("login-title").textContent = setupMode ? "Create your admin account" : "Log in";
  $("login-submit").textContent = setupMode ? "Create admin + log in" : "Log in";
  $("setup-token-wrap").hidden = !setupMode;
  $("login-password").autocomplete = setupMode ? "new-password" : "current-password";
  $("login-note").textContent = s.configured
    ? "Admin account configured. Log in to manage providers and runs."
    : s.setupAvailable
      ? "First run: enter the seeded admin email, choose a password, and paste the setup token."
      : "Admin is not seeded yet. Set WINKIT_ADMIN_EMAIL plus WINKIT_ADMIN_PASSWORD_HASH (or WINKIT_ADMIN_SETUP_TOKEN) on the daemon, then reload.";
  if (s.authenticated) await enterApp();
}

async function enterApp() {
  $("admin-login").hidden = true;
  $("admin-app").hidden = false;
  $("admin-logout").hidden = false;
  await loadProviders();
  await refreshRuns();
  await refreshPersistent();
}

async function loadProviders() {
  const data = await call("/admin/providers");
  providers = data.providers;
  const connectors = data.connectors || [];
  const opts = providers.map((p) => `<option value="${esc(p.id)}"${p.configured ? "" : " disabled"}>${esc(p.label)}${p.configured ? "" : " (no key yet)"}</option>`).join("");
  $("task-provider").innerHTML = opts;
  $("persistent-provider").innerHTML = opts;
  const badgeText = (p) => {
    if (!p.configured) return "no key";
    let t = "key saved · " + (p.fingerprint || "");
    if (p.backupCount) t += " · " + p.backupCount + " inactive backup" + (p.backupCount === 1 ? "" : "s");
    return t;
  };
  $("provider-list").innerHTML = providers.map((p) => `
    <div class="provider" data-provider="${esc(p.id)}">
      <h3>${esc(p.label)}<span class="badge ${p.configured ? "ok" : ""}">${esc(badgeText(p))}</span></h3>
      <p class="note">${esc(p.note || "")}${p.keyUrl ? ' <a href="' + esc(p.keyUrl) + '" target="_blank" rel="noopener noreferrer">Get a key ↗</a>' : ""}</p>
      <div class="row">
        <div><label>API key</label><input type="password" autocomplete="off" data-field="apiKey" placeholder="${p.configured ? "paste to replace" : "paste key once"}"></div>
        <div><label>Model</label><input data-field="model" value="${esc(p.configuredModel || p.defaultModel)}"></div>
      </div>
      <div class="row">
        <div><label>Base URL</label><input data-field="baseUrl" value="${esc(p.configuredBaseUrl || p.baseUrl)}"></div>
        ${p.requiresAccountId ? '<div><label>Account id</label><input data-field="accountId" autocomplete="off"></div>' : "<div></div>"}
      </div>
      <button data-configure="${esc(p.id)}">Save key to vault</button>
    </div>`).join("");
  if (connectors.length) {
    $("provider-list").innerHTML += connectors.map((c) => `
    <div class="provider" data-connector="${esc(c.id)}">
      <h3>${esc(c.label)}<span class="badge ${c.configured ? "ok" : ""}">${c.configured ? "key saved · " + esc(c.fingerprint || "") : "no key"}</span></h3>
      <p class="note">${esc(c.note || "Connector — not a chat model.")} Add it via the one-paste import above.</p>
    </div>`).join("");
  }
  for (const btn of document.querySelectorAll("[data-configure]")) {
    btn.addEventListener("click", async () => {
      const wrap = btn.closest(".provider");
      const get = (f) => wrap.querySelector(`[data-field="${f}"]`)?.value.trim() || "";
      btn.disabled = true;
      try {
        const r = await call("/admin/providers/configure", {
          method: "POST",
          body: { providerId: btn.dataset.configure, apiKey: get("apiKey"), model: get("model"), baseUrl: get("baseUrl"), accountId: get("accountId") },
        });
        msg("provider-msg", r.profile.label + " saved. " + (r.validation?.note || ""), true);
        await loadProviders();
      } catch (e) {
        msg("provider-msg", String(e.message || e));
      } finally { btn.disabled = false; }
    });
  }
}

async function refreshRuns() {
  try {
    const data = await call("/runs");
    $("runs-list").textContent = (data.runs || []).slice(0, 20)
      .map((r) => [r.runId, r.status || r.state || "", r.model || "", r.prompt || r.label || ""].join("  "))
      .join("\n") || "No runs yet.";
  } catch (e) { $("runs-list").textContent = String(e.message || e); }
}

async function refreshPersistent() {
  try {
    const s = await call("/admin/persistent");
    $("persistent-status").textContent = JSON.stringify(s, null, 2);
  } catch (e) { $("persistent-status").textContent = String(e.message || e); }
}


const BULK_NAMES = { LITELLM: "LiteLLM Pool", LITELLM_POOL: "LiteLLM Pool", POOL: "LiteLLM Pool", GROQ: "Groq", MISTRAL: "Mistral", NVIDIA: "NVIDIA NIM", OPENROUTER: "OpenRouter", GEMINI: "Google Gemini", GOOGLE: "Google Gemini", ZAI: "Z.AI", SILICONFLOW: "SiliconFlow", CLOUDFLARE: "Cloudflare Workers AI", BEDROCK: "AWS Bedrock (Mantle)", CRUSOE: "Crusoe", RADIUM: "Radium", NEWSAPI: "NewsAPI (connector, not chat)", NEWS_API: "NewsAPI (connector, not chat)" };
function bulkPreview() {
  const seen = [];
  for (const raw of $("bulk-env").value.split(/\r?\n/)) {
    const m = raw.trim().match(/^(?:export\s+)?([A-Za-z][A-Za-z0-9_.-]*)\s*=\s*\S/);
    if (!m) continue;
    const name = m[1].toUpperCase().replace(/[.-]/g, "_");
    if (name === "CLOUDFLARE_ACCOUNT_ID") { seen.push("Cloudflare account id ••••••••"); continue; }
    const stem = name.replace(/_(API_KEY|API_TOKEN|ACCESS_TOKEN|TOKEN|KEY)$/, "");
    seen.push((BULK_NAMES[stem] || name + " (unrecognized, will be ignored)") + " ••••••••");
  }
  $("bulk-preview").textContent = seen.length ? "Detected: " + seen.join(" · ") : "";
}
$("bulk-env").addEventListener("input", bulkPreview);
function bulkReportLines(r) {
  const lines = (r.groups || []).map((g) =>
    g.label + ": " + g.active + " active, " + g.backup + " backup, " + g.invalid + " invalid"
    + (g.duplicate ? ", " + g.duplicate + " duplicate" : ""));
  for (const x of (r.results || []).filter((y) => !y.ok)) lines.push("✗ " + x.label + " — " + x.error);
  if (r.duplicates) lines.push(r.duplicates + " identical duplicate(s) skipped.");
  if (r.unknown?.length) lines.push("Ignored unrecognized: " + r.unknown.join(", "));
  for (const a of r.ambiguous || []) lines.push("? " + a.question);
  if (r.tempDeleted) lines.push("Temp upload securely deleted.");
  for (const h of r.hints || []) lines.push("Hint: " + h);
  return lines;
}
$("bulk-import").addEventListener("click", async () => {
  const btn = $("bulk-import");
  btn.disabled = true;
  try {
    const file = $("bulk-file").files && $("bulk-file").files[0];
    let r;
    if (file) {
      const content = await file.text();
      const up = await call("/admin/providers/import-upload", { method: "POST", body: { filename: file.name, content } });
      msg("bulk-msg", "Uploaded masked preview: " + up.preview.total + " key(s) detected. Validating…", true);
      r = await call("/admin/providers/import-upload/" + up.uploadId + "/import", { method: "POST", body: {} });
      $("bulk-file").value = "";
    } else {
      r = await call("/admin/providers/import", { method: "POST", body: { envText: $("bulk-env").value } });
      $("bulk-env").value = "";
      bulkPreview();
    }
    msg("bulk-msg", bulkReportLines(r).join("\n"), (r.results || []).every((x) => x.ok));
    await loadProviders();
  } catch (e) {
    msg("bulk-msg", String(e.message || e));
  } finally { btn.disabled = false; }
});

$("server-pool").addEventListener("click", async () => {
  const btn = $("server-pool");
  btn.disabled = true;
  try {
    const r = await call("/admin/providers/server-pool", { method: "POST", body: {} });
    msg("bulk-msg", r.configured ? "LiteLLM Pool configured from server (" + r.source + ").\n" + bulkReportLines(r).join("\n") : r.note, !!r.ok);
    await loadProviders();
  } catch (e) {
    msg("bulk-msg", String(e.message || e));
  } finally { btn.disabled = false; }
});

$("login-submit").addEventListener("click", async () => {
  try {
    await call(setupMode ? "/admin/setup" : "/admin/login", {
      method: "POST",
      body: { email: $("login-email").value, password: $("login-password").value, setupToken: $("setup-token").value },
    });
    msg("login-msg", "", true);
    await enterApp();
  } catch (e) { msg("login-msg", String(e.message || e)); }
});
$("admin-logout").addEventListener("click", async () => {
  await call("/admin/logout", { method: "POST", body: {} }).catch(() => {});
  location.reload();
});
$("task-start").addEventListener("click", async () => {
  try {
    const r = await call("/admin/runs", {
      method: "POST",
      body: { prompt: $("task-prompt").value, providerId: $("task-provider").value, model: $("task-model").value || undefined },
    });
    msg("task-msg", "Run started: " + r.runId + " — trajectory at " + API + r.stream, true);
    await refreshRuns();
  } catch (e) { msg("task-msg", String(e.message || e)); }
});
$("runs-refresh").addEventListener("click", refreshRuns);
$("persistent-start").addEventListener("click", async () => {
  const v = $("persistent-budget").value;
  const budget = v === "until-done" ? { untilDone: true, maxChains: 200 } : { durationMs: Number(v) };
  try {
    const s = await call("/admin/persistent/start", {
      method: "POST",
      body: { objective: $("persistent-objective").value, providerId: $("persistent-provider").value, budget, alwaysOn: $("persistent-always").checked },
    });
    msg("persistent-msg", "Persistent run: " + (s.state || "started"), true);
    await refreshPersistent();
  } catch (e) { msg("persistent-msg", String(e.message || e)); }
});
for (const action of ["pause", "resume", "stop"]) {
  $("persistent-" + action).addEventListener("click", async () => {
    try {
      await call("/admin/persistent/" + action, { method: "POST", body: {} });
      await refreshPersistent();
    } catch (e) { msg("persistent-msg", String(e.message || e)); }
  });
}
refreshStatus().catch((e) => msg("login-msg", "Daemon unreachable: " + String(e.message || e)));
setInterval(() => { if (!$("admin-app").hidden) { refreshRuns(); refreshPersistent(); } }, 15000);
