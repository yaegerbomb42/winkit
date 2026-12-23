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
    maxApiHostChanges: 0,     // ANY existing-provider host change quarantines:
                              // a swapped host receives the user's key on probe,
                              // so even one targeted swap never auto-accepts and
                              // never becomes the baseline (explicit accept only)
    maxApiPathChanges: 5,
    maxDocHostChanges: 5,     // get-key doc links: mass swap = phishing
    maxEnvOwnerChanges: 5,    // env-name owner drift: mass claim = key-routing poison
    // Mass-change canary: legit weekly churn is small; beyond these ratios
    // a refresh needs human diff review (operator PR), never auto-accept.
    maxPriceChangeRatio: 0.1, maxPriceChangesFloor: 50,
    maxProviderGrowthRatio: 0.1, maxProviderGrowthFloor: 20,
    maxModelGrowthRatio: 0.25, maxModelGrowthFloor: 100,
    maxContextCollapseRatio: 0.1, maxContextCollapseFloor: 50,
    // Freshness vs the weekly scheduled refresh: >10d missed a cycle,
    // >30d expired (label loudly; not a canary baseline).
    staleAfterDays: 10, expiredAfterDays: 30, futureSkewDays: 2,
  };
  const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
  const ENV_RE = /^[A-Za-z0-9_]+$/; // catalog lists e.g. 302AI_API_KEY
  const FORBIDDEN_IDS = new Set(["__proto__", "constructor", "prototype"]);

  const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
  const isLocalHost = (h) => h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]" || h.endsWith(".local");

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

  /* Freshness of a catalog date: honest state, never silently "current".
     fresh <=10d (weekly refresh cadence), stale <=30d, expired >30d,
     future = dated ahead beyond clock skew, unknown = missing/garbage. */
  function catalogFreshness(fetched, nowMs) {
    const now = typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : Date.now();
    if (typeof fetched !== "string" || !/^\d{4}-\d{2}-\d{2}([T ].*)?$/.test(fetched)) {
      return { state: "unknown", ageDays: null, fetched: typeof fetched === "string" ? fetched : "" };
    }
    const t = Date.parse(fetched.length === 10 ? fetched + "T00:00:00Z" : fetched);
    if (!Number.isFinite(t)) return { state: "unknown", ageDays: null, fetched };
    const ageDays = Math.floor((now - t) / 86400000);
    if (ageDays < -LIMITS.futureSkewDays) return { state: "future", ageDays, fetched };
    if (ageDays > LIMITS.expiredAfterDays) return { state: "expired", ageDays, fetched };
    if (ageDays > LIMITS.staleAfterDays) return { state: "stale", ageDays, fetched };
    return { state: "fresh", ageDays: Math.max(0, ageDays), fetched };
  }

  /* Bundled snapshot shape: {source, fetched, providers:[...normalized]}.
     A present-but-garbage or future-dated `fetched` is poisoned provenance
     and rejects; an old-but-real date validates (operator rollback) and is
     labeled via catalogFreshness instead of hidden. */
  function validateSnapshot(json) {
    if (!isObj(json) || !Array.isArray(json.providers)) {
      return { ok: false, errors: ["snapshot: missing providers list"], warnings: [], providers: [], stats: { providers: 0, models: 0 } };
    }
    const v = validateEntries(json.providers, "snapshot");
    if (json.fetched != null && json.fetched !== "") {
      const f = catalogFreshness(json.fetched);
      if (f.state === "unknown") v.errors.push("snapshot: fetched date is not a valid ISO date");
      else if (f.state === "future") v.errors.push("snapshot: fetched date " + json.fetched + " is in the future (poisoned provenance)");
      v.ok = v.errors.length === 0;
    }
    return v;
  }

  const hostOf = (api) => { try { return api ? new URL(api).host : ""; } catch { return ""; } };

  function diffCatalogs(prev, next) {
    const prevById = new Map(prev.map((p) => [p.id, p]));
    const nextById = new Map(next.map((p) => [p.id, p]));
    const diff = {
      providersAdded: [], providersRemoved: [], apiHostChanges: [], apiPathChanges: [],
      docHostChanges: [], envOwnerChanges: [], fieldChanges: 0,
      modelsAdded: 0, modelsRemoved: 0, priceChanges: 0,
      paidToFree: 0, freeToPaid: 0, contextCollapses: 0,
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
      const docFrom = hostOf(p.doc), docTo = hostOf(q.doc);
      if (docFrom && docTo && docFrom !== docTo) diff.docHostChanges.push({ id: p.id, from: docFrom, to: docTo });
      if (p.name !== q.name || p.doc !== q.doc || p.npm !== q.npm ||
          JSON.stringify(p.env || []) !== JSON.stringify(q.env || [])) diff.fieldChanges++;
      const nextModels = new Map(q.models.map((m) => [m.id, m]));
      for (const m of p.models) {
        const n = nextModels.get(m.id);
        if (!n) diff.modelsRemoved++;
        else {
          if (n.in !== m.in || n.out !== m.out) {
            diff.priceChanges++;
            const wasFree = m.in === 0 && m.out === 0, nowFree = n.in === 0 && n.out === 0;
            if (!wasFree && nowFree) diff.paidToFree++;
            else if (wasFree && !nowFree) diff.freeToPaid++;
          }
          if (typeof m.ctx === "number" && m.ctx > 0 &&
              (typeof n.ctx !== "number" || n.ctx < m.ctx / 2)) diff.contextCollapses++;
        }
      }
      const prevModels = new Set(p.models.map((m) => m.id));
      for (const m of q.models) if (!prevModels.has(m.id)) diff.modelsAdded++;
    }
    // Env-name ownership is key routing: env paste resolves to the first
    // claimant and auto-probes it, so owner ORDER is routing too — a
    // reorder-only swap of duplicate claimants (or a rename that moves a
    // claimant first in the name-sorted list) redirects the key with an
    // unchanged owner set. Compare ordered claimant lists, never sorted.
    // A new/changed claimant for a
    // pre-existing env name can redirect a user's key to a new host even
    // though no existing provider changed. Name every owner-set drift.
    const ownersOf = (list) => {
      const map = new Map();
      for (const p of list) for (const e of p.env || []) {
        if (!map.has(e)) map.set(e, []);
        map.get(e).push(p.id);
      }
      return map;
    };
    const prevOwners = ownersOf(prev), nextOwners = ownersOf(next);
    for (const [env, from] of prevOwners) {
      const to = nextOwners.get(env) || [];
      if (JSON.stringify(from) !== JSON.stringify(to)) diff.envOwnerChanges.push({ env, from, to });
    }
    diff.envOwnerChanges.sort((a, b) => a.env.localeCompare(b.env));
    diff.providersAdded.sort(); diff.providersRemoved.sort();
    return diff;
  }

  /* Canary: is `next` safe to auto-accept over last-good `prev`?
     Returns {ok, reasons[], diff}. Rejection = keep last-good (rollback). */
  /* opts.acceptApiHostChanges is the explicit-accept escape hatch for an
     operator-reviewed snapshot refresh only; the picker/chooseCatalog path
     never sets it, so a live refresh can never move the host baseline. */
  function canary(prev, next, opts) {
    const diff = diffCatalogs(prev, next);
    const reasons = [];
    if (prev.length && next.length < prev.length * (1 - LIMITS.maxProviderShrinkRatio)) {
      reasons.push("provider count shrinks " + prev.length + " -> " + next.length + " (>20%): truncated or drifted payload");
    }
    if (diff.modelsBefore && diff.modelsAfter < diff.modelsBefore * (1 - LIMITS.maxModelShrinkRatio)) {
      reasons.push("model count shrinks " + diff.modelsBefore + " -> " + diff.modelsAfter + " (>20%)");
    }
    if (diff.apiHostChanges.length > LIMITS.maxApiHostChanges && !(opts && opts.acceptApiHostChanges)) {
      const named = diff.apiHostChanges.slice(0, 5).map((c) => c.id + " " + c.from + " -> " + c.to).join("; ");
      reasons.push(diff.apiHostChanges.length + " API host change(s) (" + named + "): any host change would redirect user keys and poison the baseline; quarantined until explicit operator accept");
    }
    if (diff.apiPathChanges.length > LIMITS.maxApiPathChanges) {
      reasons.push(diff.apiPathChanges.length + " API path changes on same host (cap " + LIMITS.maxApiPathChanges + "): mass endpoint move needs human diff review");
    }
    if (diff.docHostChanges.length > LIMITS.maxDocHostChanges) {
      reasons.push(diff.docHostChanges.length + " doc host changes (cap " + LIMITS.maxDocHostChanges + "): mass get-key link swap is a phishing signal; needs human diff review");
    }
    if (diff.envOwnerChanges.length > LIMITS.maxEnvOwnerChanges) {
      reasons.push(diff.envOwnerChanges.length + " env-name owner changes (cap " + LIMITS.maxEnvOwnerChanges + "): mass env-claim impersonation would redirect pasted keys; needs human diff review");
    }
    const priceCap = Math.max(LIMITS.maxPriceChangesFloor, Math.floor(diff.modelsBefore * LIMITS.maxPriceChangeRatio));
    if (diff.priceChanges > priceCap) {
      reasons.push(diff.priceChanges + " model price changes (cap " + priceCap + ", " + diff.paidToFree + " paid->free, " + diff.freeToPaid + " free->paid): mass price poison or unit drift needs human diff review");
    }
    const provCap = Math.max(LIMITS.maxProviderGrowthFloor, Math.floor(prev.length * LIMITS.maxProviderGrowthRatio));
    if (diff.providersAdded.length > provCap) {
      reasons.push(diff.providersAdded.length + " providers added (cap " + provCap + "): provider flood needs human diff review");
    }
    const modelCap = Math.max(LIMITS.maxModelGrowthFloor, Math.floor(diff.modelsBefore * LIMITS.maxModelGrowthRatio));
    if (diff.modelsAdded > modelCap) {
      reasons.push(diff.modelsAdded + " models added (cap " + modelCap + "): model flood needs human diff review");
    }
    const ctxCap = Math.max(LIMITS.maxContextCollapseFloor, Math.floor(diff.modelsBefore * LIMITS.maxContextCollapseRatio));
    if (diff.contextCollapses > ctxCap) {
      reasons.push(diff.contextCollapses + " model context windows collapsed >50% (cap " + ctxCap + "): mass context drift needs human diff review");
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

  return { LIMITS, validateModelsDev, validateSnapshot, diffCatalogs, canary, chooseCatalog, catalogFreshness };
});
