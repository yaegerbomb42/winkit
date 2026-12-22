/* Winkit catalog pipeline: models.dev (MIT) is untrusted input.
   Schema-validate + normalize every payload, diff it against the bundled
   last-good snapshot, canary-reject drift (catalog collapse, mass API-host
   swaps — a swapped host would receive the user's key on probe), and roll
   back to last-good on any rejection. Pure and dependency-free: runs in the
   browser (window.WinkitCatalog) and in Node (module.exports) for the
   operator refresh script and tests. No network, no storage here. */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.WinkitCatalog = api;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  const LIMITS = {
    minProviders: 100,        // truncated/empty fetch guard (live catalog: 330)
    maxProviders: 2000,
    maxModelsPerProvider: 5000,
    maxModelsTotal: 60000,
    maxId: 128, maxName: 200, maxUrl: 512, maxEnv: 16,
    maxPricePerM: 100000,     // USD per 1M tokens; beyond = corrupt, not premium
    maxContext: 100000000,
    // Canary vs last-good: legitimate churn is a few providers/hosts a week.
    maxProviderShrinkRatio: 0.2,
    maxModelShrinkRatio: 0.2,
    maxApiHostChanges: 5,
  };
  const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
  const ENV_RE = /^[A-Za-z0-9_]+$/; // catalog lists e.g. 302AI_API_KEY
  const FORBIDDEN_IDS = new Set(["__proto__", "constructor", "prototype"]);

  const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
  const isLocalHost = (h) => h === "localhost" || h === "127.0.0.1" || h === "::1" || h.endsWith(".local");

  // Returns normalized URL string, "" for absent/template, or null if hostile.
  function checkUrl(raw, warnings, label) {
    if (raw == null || raw === "") return "";
    if (typeof raw !== "string" || raw.length > LIMITS.maxUrl) return null;
    if (raw.includes("${")) { // e.g. ${NEON_AI_GATEWAY_BASE_URL}/v1 — not fetchable
      warnings.push(label + ": template URL dropped (not fetchable)");
      return "";
    }
    let u;
    try { u = new URL(raw); } catch { return null; }
    if (u.username || u.password) return null; // credential smuggling
    if (u.protocol === "https:") return raw;
    if (u.protocol === "http:" && isLocalHost(u.hostname)) return raw;
    return null;
  }

  function checkNumber(v, max) {
    if (v == null) return null; // unknown price/context is honest, kept null
    return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max ? v : undefined;
  }

  // Shared core: entries = [{id,name,api,env,doc,npm,models:[{id,name,in,out,ctx}]}]
  function validateEntries(entries, sourceLabel) {
    const errors = [], warnings = [], providers = [], seen = new Set();
    let modelTotal = 0;
    if (!Array.isArray(entries)) return { ok: false, errors: [sourceLabel + ": not a list"], warnings, providers, stats: { providers: 0, models: 0 } };
    if (entries.length < LIMITS.minProviders) errors.push(sourceLabel + ": only " + entries.length + " providers (< " + LIMITS.minProviders + "), truncated or drifted payload");
    if (entries.length > LIMITS.maxProviders) errors.push(sourceLabel + ": " + entries.length + " providers exceeds cap " + LIMITS.maxProviders);
    for (const p of entries) {
      if (!isObj(p)) { errors.push(sourceLabel + ": provider entry is not an object"); continue; }
      const id = p.id;
      if (typeof id !== "string" || !id || id.length > LIMITS.maxId || !ID_RE.test(id) || FORBIDDEN_IDS.has(id)) {
        errors.push(sourceLabel + ": bad provider id " + JSON.stringify(String(id).slice(0, 40))); continue;
      }
      if (seen.has(id)) { errors.push(sourceLabel + ": duplicate provider id " + id); continue; }
      seen.add(id);
      if (typeof p.name !== "string" || !p.name.trim() || p.name.length > LIMITS.maxName) {
        errors.push(sourceLabel + ": provider " + id + " missing/oversized name"); continue;
      }
      const api = checkUrl(p.api, warnings, id + ".api");
      const doc = checkUrl(p.doc, warnings, id + ".doc");
      if (api === null) { errors.push(sourceLabel + ": provider " + id + " hostile api URL"); continue; }
      if (doc === null) { errors.push(sourceLabel + ": provider " + id + " hostile doc URL"); continue; }
      const env = p.env == null ? [] : p.env;
      if (!Array.isArray(env) || env.length > LIMITS.maxEnv || env.some((e) => typeof e !== "string" || !ENV_RE.test(e))) {
        errors.push(sourceLabel + ": provider " + id + " bad env list"); continue;
      }
      if (!Array.isArray(p.models) || p.models.length > LIMITS.maxModelsPerProvider) {
        errors.push(sourceLabel + ": provider " + id + " models is not a bounded list"); continue;
      }
      const models = [], seenModels = new Set();
      let bad = false;
      for (const m of p.models) {
        if (!isObj(m) || typeof m.id !== "string" || !m.id || m.id.length > LIMITS.maxId || FORBIDDEN_IDS.has(m.id)) { bad = true; break; }
        if (seenModels.has(m.id)) { bad = true; break; }
        seenModels.add(m.id);
        const priceIn = checkNumber(m.in, LIMITS.maxPricePerM);
        const priceOut = checkNumber(m.out, LIMITS.maxPricePerM);
        const ctx = checkNumber(m.ctx, LIMITS.maxContext);
        if (priceIn === undefined || priceOut === undefined || ctx === undefined) { bad = true; break; }
        models.push({
          id: m.id,
          name: typeof m.name === "string" && m.name.length <= LIMITS.maxName ? m.name : m.id,
          in: priceIn, out: priceOut, ctx,
        });
      }
      if (bad) { errors.push(sourceLabel + ": provider " + id + " has a malformed/duplicate model"); continue; }
      modelTotal += models.length;
      providers.push({ id, name: p.name, api, env: env.slice(), doc, npm: typeof p.npm === "string" ? p.npm.slice(0, LIMITS.maxId) : "", models });
    }
    if (modelTotal > LIMITS.maxModelsTotal) errors.push(sourceLabel + ": " + modelTotal + " models exceeds cap " + LIMITS.maxModelsTotal);
    providers.sort((a, b) => a.name.localeCompare(b.name));
    return { ok: errors.length === 0, errors, warnings, providers, stats: { providers: providers.length, models: modelTotal } };
  }

  /* models.dev api.json shape: { providerId: {id,name,api,env,doc,npm,
     models: { modelId: {id,name,cost:{input,output},limit:{context}} } } } */
  function validateModelsDev(payload) {
    if (!isObj(payload)) return { ok: false, errors: ["models.dev: top level is not an object"], warnings: [], providers: [], stats: { providers: 0, models: 0 } };
    const entries = Object.values(payload).map((p) => {
      if (!isObj(p)) return p;
      const models = isObj(p.models) ? Object.values(p.models).map((m) => isObj(m) ? {
        id: m.id, name: m.name,
        in: isObj(m.cost) ? m.cost.input : null,
        out: isObj(m.cost) ? m.cost.output : null,
        ctx: isObj(m.limit) ? m.limit.context : null,
      } : m) : p.models;
      return { id: p.id, name: p.name, api: p.api, env: p.env, doc: p.doc, npm: p.npm, models };
    });
    return validateEntries(entries, "models.dev");
  }

  /* Bundled snapshot shape: {source, fetched, providers:[...normalized]} */
  function validateSnapshot(json) {
    if (!isObj(json) || !Array.isArray(json.providers)) {
      return { ok: false, errors: ["snapshot: missing providers list"], warnings: [], providers: [], stats: { providers: 0, models: 0 } };
    }
    return validateEntries(json.providers, "snapshot");
  }

  const hostOf = (api) => { try { return api ? new URL(api).host : ""; } catch { return ""; } };

  function diffCatalogs(prev, next) {
    const prevById = new Map(prev.map((p) => [p.id, p]));
    const nextById = new Map(next.map((p) => [p.id, p]));
    const diff = {
      providersAdded: [], providersRemoved: [], apiHostChanges: [], apiPathChanges: [], fieldChanges: 0,
      modelsAdded: 0, modelsRemoved: 0, priceChanges: 0,
      providersBefore: prev.length, providersAfter: next.length,
      modelsBefore: prev.reduce((n, p) => n + p.models.length, 0),
      modelsAfter: next.reduce((n, p) => n + p.models.length, 0),
    };
    for (const p of next) if (!prevById.has(p.id)) diff.providersAdded.push(p.id);
    for (const p of prev) {
      const q = nextById.get(p.id);
      if (!q) { diff.providersRemoved.push(p.id); continue; }
      const from = hostOf(p.api), to = hostOf(q.api);
      // Blank->host counts: bundled blank/template-api providers gaining an
      // arbitrary https host would redirect user keys just like a swap.
      if (from !== to) diff.apiHostChanges.push({ id: p.id, from: from || "(none)", to: to || "(none)" });
      else if (from && p.api !== q.api) diff.apiPathChanges.push({ id: p.id, from: p.api, to: q.api });
      if (p.name !== q.name || p.doc !== q.doc || p.npm !== q.npm ||
          JSON.stringify(p.env || []) !== JSON.stringify(q.env || [])) diff.fieldChanges++;
      const nextModels = new Map(q.models.map((m) => [m.id, m]));
      for (const m of p.models) {
        const n = nextModels.get(m.id);
        if (!n) diff.modelsRemoved++;
        else if (n.in !== m.in || n.out !== m.out) diff.priceChanges++;
      }
      const prevModels = new Set(p.models.map((m) => m.id));
      for (const m of q.models) if (!prevModels.has(m.id)) diff.modelsAdded++;
    }
    diff.providersAdded.sort(); diff.providersRemoved.sort();
    return diff;
  }

  /* Canary: is `next` safe to auto-accept over last-good `prev`?
     Returns {ok, reasons[], diff}. Rejection = keep last-good (rollback). */
  function canary(prev, next) {
    const diff = diffCatalogs(prev, next);
    const reasons = [];
    if (prev.length && next.length < prev.length * (1 - LIMITS.maxProviderShrinkRatio)) {
      reasons.push("provider count shrinks " + prev.length + " -> " + next.length + " (>20%): truncated or drifted payload");
    }
    if (diff.modelsBefore && diff.modelsAfter < diff.modelsBefore * (1 - LIMITS.maxModelShrinkRatio)) {
      reasons.push("model count shrinks " + diff.modelsBefore + " -> " + diff.modelsAfter + " (>20%)");
    }
    if (diff.apiHostChanges.length > LIMITS.maxApiHostChanges) {
      reasons.push(diff.apiHostChanges.length + " API host changes (cap " + LIMITS.maxApiHostChanges + "): mass host swap would redirect user keys; needs human diff review");
    }
    if (diff.apiPathChanges.length > LIMITS.maxApiHostChanges) {
      reasons.push(diff.apiPathChanges.length + " API path changes on same host (cap " + LIMITS.maxApiHostChanges + "): mass endpoint move needs human diff review");
    }
    return { ok: reasons.length === 0, reasons, diff };
  }

  /* Pick what the picker serves. live/bundled are validate*() results
     (or null when the fetch failed). Never serves an invalid catalog. */
  function chooseCatalog({ live, bundled }) {
    const bundledOk = !!(bundled && bundled.ok);
    if (live && live.ok) {
      if (!bundledOk) return { source: "live", providers: live.providers, reason: "bundled snapshot unavailable; live catalog validated" };
      const gate = canary(bundled.providers, live.providers);
      if (gate.ok) return { source: "live", providers: live.providers, reason: "live catalog validated, canary passed", diff: gate.diff };
      return { source: "bundled", providers: bundled.providers, reason: "live catalog rejected by canary (" + gate.reasons.join("; ") + "); serving bundled last-good", diff: gate.diff };
    }
    if (bundledOk) {
      const why = live ? "live catalog invalid (" + (live.errors[0] || "unknown") + ")" : "live catalog unreachable";
      return { source: "bundled", providers: bundled.providers, reason: why + "; serving bundled last-good" };
    }
    return { source: "none", providers: [], reason: "no valid catalog: live and bundled both unavailable/invalid" };
  }

  return { LIMITS, validateModelsDev, validateSnapshot, diffCatalogs, canary, chooseCatalog };
});
