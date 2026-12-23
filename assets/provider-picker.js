/* Winkit provider picker. Catalog: models.dev (MIT), snapshot in
   assets/providers-catalog.json, refreshed live when reachable.
   Keys stay in this browser (localStorage settings) and go only to the
   provider the user picked. No demo provider: live keys or nothing. */
(() => {
  "use strict";
  const LOCAL = /ollama|lmstudio|lm-studio|llama\.cpp|localai|jan|kobold|text-generation|vllm|sglang/i;
  const OAUTH = {
    "github-copilot": "Sign in with GitHub Copilot, then paste the token it gives you.",
    "openai-codex": "Sign in with your ChatGPT plan, then paste the token.",
    "google-gemini-cli": "Sign in with Google, then paste the token.",
    "anthropic": "Use a Claude Console API key, or sign in there to create one."
  };
  /* Hand-built stroke icons (same 24 grid as studio.js icon set). */
  const ppIconPaths = {
    close: "M6 6l12 12M6 18 18 6",
    back: "M20 12H4m6-6-6 6 6 6",
    external: "M14 4h6v6m0-6L11 13M20 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h5",
  };
  const ppIcon = (name) =>
    `<svg class="wk-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="${ppIconPaths[name]}"/></svg>`;
  let catalog = null, filter = "all", query = "", selected = null;
  /* Orphan-probe guard: every navigation (list/detail/close) bumps this;
     a probe that finishes after the user moved on is stale and must not
     save, switch the active provider, or close over a second connect. */
  let probeGeneration = 0;
  let detailOpen = false; /* catalog load must not wipe an open detail form */
  let pendingCatalog = null, pendingDiff = null, pendingDeclined = false, catalogNote = "";
  const CATALOG_CACHE_KEY = "winkit.catalog.v1", CATALOG_DECLINED_KEY = "winkit.catalog.declined.v1";

  const isLocal = (p) => /localhost|127\.0\.0\.1/.test(p.api || "") ||
    (LOCAL.test(p.id + " " + p.name) && !/cloud/i.test(p.id + " " + p.name));
  const hasFree = (p) => freeModelCount(p) > 0;
  const kind = (p) => isLocal(p) ? "local" : hasFree(p) ? "free" : "paid";

  /* --- Lane A onboarding: dead-simple connect -------------------------
     Paste anything (key / env line / base URL / provider name), we detect
     the provider, probe, auto-pick the best model, close, focus the task.
     Pure helpers first so tests can extract and prove them. */
  function freeModelCount(p) {
    return ((p && p.models) || []).filter((m) =>
      m && ((m.in === 0 && m.out === 0) || /:free$/.test(String(m.id || "")))).length;
  }
  function bestModel(models) {
    const list = (models || []).map((m) =>
      typeof m === "string" ? { id: m } : m).filter((m) => m && m.id);
    if (!list.length) return null;
    const free = (m) => (m.in === 0 && m.out === 0) || /:free$/.test(m.id) ? 1 : 0;
    const preview = (m) => /preview|experimental|beta/i.test(m.id) ? 1 : 0;
    return list.slice().sort((a, b) =>
      free(b) - free(a) || preview(a) - preview(b) ||
      (Number(b.ctx) || 0) - (Number(a.ctx) || 0) ||
      String(a.id).localeCompare(String(b.id)))[0];
  }
  function rankProviders(list, opts) {
    const connectedIds = new Set((opts && opts.connectedIds) || []);
    const recentIds = (opts && opts.recentIds) || [];
    const recommended = "groq openrouter google cerebras mistral deepseek nvidia huggingface zai".split(" ");
    const localish = (p) => /localhost|127\.0\.0\.1/.test(p.api || "") ||
      (/ollama|lmstudio|lm-studio|llama\.cpp|localai|vllm|sglang/i.test(p.id + " " + p.name) && !/cloud/i.test(p.id + " " + p.name));
    const tier = (p) => connectedIds.has(p.id) ? 0
      : recentIds.includes(p.id) ? 1
      : recommended.includes(p.id) && freeModelCount(p) > 0 ? 2
      : localish(p) ? 3
      : freeModelCount(p) > 0 ? 4 : 5;
    return (list || []).slice().sort((a, b) => {
      const ta = tier(a), tb = tier(b);
      if (ta !== tb) return ta - tb;
      if (ta === 1) return recentIds.indexOf(a.id) - recentIds.indexOf(b.id);
      if (ta === 2) return freeModelCount(b) - freeModelCount(a) ||
        ((b.models || []).length - (a.models || []).length) ||
        String(a.name).localeCompare(String(b.name));
      return String(a.name).localeCompare(String(b.name));
    });
  }
  /* One plain-English line from catalog fields only: no price/speed/vision/tool claims. */
  function providerDescription(p) {
    const models = (p && p.models) || [];
    const total = models.length;
    const free = freeModelCount(p || {});
    const api = String((p && p.api) || "");
    const idName = String((p && p.id) || "") + " " + String((p && p.name) || "");
    const local = /localhost|127\.0\.0\.1/.test(api) ||
      (/ollama|lmstudio|lm-studio|llama\.cpp|localai|jan|kobold|text-generation|vllm|sglang/i.test(idName) && !/cloud/i.test(idName));
    const ctx = models.reduce((m, x) => Math.max(m, Number(x && x.ctx) || 0), 0);
    const fmtCtx = (n) => n >= 1000000 ? Math.floor(n / 1000000) + "M"
      : n >= 1000 ? Math.floor(n / 1000) + "k" : String(n);
    const families = () => {
      const defs = ("claude:Claude gpt:GPT gemini:Gemini llama:Llama qwen:Qwen " +
        "deepseek:DeepSeek glm:GLM grok:Grok mistral:Mistral kimi:Kimi gemma:Gemma " +
        "phi:Phi command:Command sonar:Sonar nova:Nova nemotron:Nemotron " +
        "minimax:MiniMax mimo:MiMo hunyuan:Hunyuan ernie:Ernie flux:FLUX whisper:Whisper")
        .split(" ").map((x) => x.split(":"));
      const hay = " " + models.map((m) => String((m && m.id) || "").toLowerCase()).join(" ") + " ";
      const found = [];
      for (const pair of defs) {
        if (new RegExp("(^|[^a-z])" + pair[0] + "([^a-z]|$)").test(hay)) found.push(pair[1]);
      }
      if (!found.length) return "";
      if (found.length === 1) return found[0];
      if (found.length === 2) return found[0] + " and " + found[1];
      if (found.length === 3) return found[0] + ", " + found[1] + " and " + found[2];
      return found.slice(0, 3).join(", ") + " and more";
    };
    const fam = families();
    const count = total === 1 ? "1 model" : total + " models";
    if (local) {
      const keyless = /lmstudio|lm-studio|ollama|llama\.cpp|localai|jan|kobold|vllm|sglang/i.test(idName);
      return "Runs locally on your computer" + (keyless ? " · no key needed" : "") +
        " · " + count + " listed";
    }
    if (!total) return "No models listed · bring your own key";
    /* Free count lives in tag + reason; description carries total/families/context. */
    if (free > 0) return count + (fam ? " · " + fam : "") +
      (ctx ? " · up to " + fmtCtx(ctx) + " context" : " · check the provider for limits");
    return count + (fam ? " · " + fam : "") + " · paid, bring your own key" +
      (ctx ? " · up to " + fmtCtx(ctx) + " context" : "");
  }
  /* Why this card sits where it sits: same tiers as rankProviders. */
  function rankReason(p, opts) {
    const o = opts || {};
    const connectedIds = new Set(o.connectedIds || []);
    const recentIds = o.recentIds || [];
    const id = String((p && p.id) || "");
    const name = String((p && p.name) || "");
    const api = String((p && p.api) || "");
    const free = freeModelCount(p || {});
    const recommended = "groq openrouter google cerebras mistral deepseek nvidia huggingface zai".split(" ");
    const localish = /localhost|127\.0\.0\.1/.test(api) ||
      (/ollama|lmstudio|lm-studio|llama\.cpp|localai|vllm|sglang/i.test(id + " " + name) && !/cloud/i.test(id + " " + name));
    const plural = (n, word) => n + " " + word + (n === 1 ? "" : "s");
    let reason;
    if (connectedIds.has(id)) reason = "Connected · ready to use";
    else if (recentIds.includes(id)) reason = "Recently used";
    else if (recommended.includes(id) && free > 0) reason = "Recommended · Free · " + plural(free, "free model");
    else if (localish) reason = /lmstudio|lm-studio|ollama|llama\.cpp|localai|jan|kobold|vllm|sglang/i.test(id + " " + name)
      ? "Local · no key needed" : "Local · runs on your computer";
    else if (free > 0) reason = "Free · " + plural(free, "free model");
    else reason = ""; /* paid: tag + description already say it */
    return reason.slice(0, 70);
  }
  /* Multi-token AND search; intents match catalog evidence only, never asserted capability. */
  function searchScore(p, q) {
    const raw = String(q || "").trim().toLowerCase();
    if (!raw) return 1;
    const id = String((p && p.id) || "").toLowerCase();
    const name = String((p && p.name) || "").toLowerCase();
    const env = ((p && p.env) || []).map((e) => String(e).toLowerCase());
    const modelList = (p && p.models) || [];
    const models = modelList.map((m) => String((m && m.id) || "").toLowerCase());
    const modelNames = modelList.map((m) => String((m && m.name) || "").toLowerCase());
    const api = String((p && p.api) || "").toLowerCase();
    const squash = (v) => String(v).toLowerCase().replace(/[^a-z0-9]/g, "");
    const aliases = {
      google: ["gemini"], anthropic: ["claude"], openai: ["gpt", "chatgpt"],
      xai: ["grok"], huggingface: ["hf", "hugging face"], zai: ["glm", "zhipu"],
      moonshotai: ["kimi"], "github-copilot": ["copilot", "github"],
      "amazon-bedrock": ["bedrock", "aws"], "google-vertex": ["vertex"],
      lmstudio: ["lm studio"], perplexity: ["sonar"], cohere: ["command"], azure: ["microsoft"]
    };
    const alias = aliases[id] || [];
    const stop = "api key provider providers model models the a for me".split(" ");
    const rawTokens = raw.split(/\s+/).filter(Boolean);
    let tokens = rawTokens.filter((t) => !stop.includes(t));
    if (!tokens.length) tokens = rawTokens;
    const localish = /localhost|127\.0\.0\.1/.test(api) ||
      (/ollama|lmstudio|lm-studio|llama\.cpp|localai|jan|kobold|vllm|sglang/i.test(id + " " + name) && !/cloud/i.test(id + " " + name));
    const countModels = (re) => models.filter((m) => re.test(m)).length;
    const free = freeModelCount(p || {});
    const subseq = (token, target) => {
      if (token.length < 3) return false;
      let i = 0;
      for (let j = 0; j < target.length && i < token.length; j++) if (target[j] === token[i]) i++;
      return i === token.length;
    };
    const tokenScore = (t) => {
      if (t === "free" || t === "nocost" || t === "no-cost" || t === "cheap")
        return free > 0 ? 40 + Math.min(free, 10) : 0;
      if (t === "paid") {
        const paidCount = modelList.length - free;
        return paidCount > 0 && !localish ? 40 + Math.min(paidCount, 10) : 0;
      }
      const intent = { code: "coder|code", coding: "coder|code",
        fast: "flash|lite|turbo|mini|air|instant", quick: "flash|lite|turbo|mini|air|instant",
        speed: "flash|lite|turbo|mini|air|instant", vision: "vision|vl|image",
        image: "vision|vl|image", multimodal: "vision|vl|image",
        tools: "tool|toolcall|customtools", tool: "tool|toolcall|customtools",
        function: "tool|toolcall|customtools" }[t];
      if (intent) {
        const n = countModels(new RegExp("(^|[^a-z])(" + intent + ")([^a-z]|$)"));
        return n ? Math.min(n, 10) * 4 : 0;
      }
      if (t === "local" || t === "offline") {
        if (!localish) return 0;
        return 60 + (/ollama/i.test(id + " " + name) ? 6 : /lmstudio|lm-studio/i.test(id + " " + name) ? 5 : 0);
      }
      const tsq = squash(t);
      let s = 0;
      if (t === id || t === name || alias.includes(t) || env.includes(t)) s = Math.max(s, 1000);
      if (models.includes(t) || modelNames.includes(t)) s = Math.max(s, 700);
      if (alias.some((a) => a && t.length > a.length && t.startsWith(a) && !/[a-z]/.test(t[a.length])))
        s = Math.max(s, 720);
      if (id.startsWith(t) || name.startsWith(t) || alias.some((a) => a.startsWith(t))) s = Math.max(s, 600);
      if (env.some((e) => e.includes(t))) s = Math.max(s, 500);
      if (id.includes(t) || name.includes(t) || squash(id).includes(tsq) || squash(name).includes(tsq))
        s = Math.max(s, 450);
      if (models.some((m) => m.includes(t)) || modelNames.some((m) => m.includes(t)))
        s = Math.max(s, 300);
      if (!s && subseq(tsq, squash(id)))
        s = 100 * tsq.length / Math.max(tsq.length, squash(id).length);
      if (!s && subseq(tsq, squash(name)))
        s = 90 * tsq.length / Math.max(tsq.length, squash(name).length);
      return s;
    };
    let total = 0;
    for (const t of tokens) {
      const s = tokenScore(t);
      if (!s) return 0;
      total += s;
    }
    return total;
  }
  /* Search list: searchScore order + small curated nudge for intent queries. */
  function searchProviders(list, q, opts) {
    const o = opts || {};
    const raw = String(q || "").trim().toLowerCase();
    const stop = "api key provider providers model models the a for me".split(" ");
    const rawTokens = raw.split(/\s+/).filter(Boolean);
    const tokens = rawTokens.filter((t) => !stop.includes(t));
    if (!rawTokens.length || !tokens.length) return rankProviders(list, o);
    const connectedIds = new Set(o.connectedIds || []);
    const recentIds = o.recentIds || [];
    const recommended = "groq openrouter google cerebras mistral deepseek nvidia huggingface zai".split(" ");
    /* Generic nudge: connected/recent/curated above unknown aggregators on intents. */
    const bonus = (p) => connectedIds.has(p.id) ? 20
      : recentIds.includes(p.id) ? 17
      : recommended.includes(p.id) && freeModelCount(p) > 0 ? 15 : 0;
    return (list || []).map((p) => ({ p, s: searchScore(p, raw), b: bonus(p) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => (b.s + b.b) - (a.s + a.b) ||
        freeModelCount(b.p) - freeModelCount(a.p) ||
        String(a.p.name).localeCompare(String(b.p.name)))
      .map((x) => x.p);
  }
  function detectPaste(raw, catalogList) {
    const none = { kind: "none", providerId: null, key: "", base: "" };
    let text = String(raw || "").trim();
    if (!text || text.length > 4096) return none;
    const list = catalogList || [];
    const byId = (id) => list.find((p) => p.id === id) || null;
    const unwrap = (v) => {
      let k = String(v || "").trim();
      for (let i = 0; i < 2; i++) {
        if (k.length > 1 && ((k[0] === '"' && k.endsWith('"')) || (k[0] === "'" && k.endsWith("'"))))
          k = k.slice(1, -1).trim();
        k = k.replace(/^bearer\s+/i, "").trim();
      }
      return k;
    };
    /* env assignment: GROQ_API_KEY=... / export X="..." */
    const envMatch = text.match(/^(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.+)$/s);
    if (envMatch) {
      const owner = list.find((p) => (p.env || []).includes(envMatch[1]));
      if (owner) return { kind: "env", providerId: owner.id, key: unwrap(envMatch[2]), base: "" };
    }
    text = unwrap(text);
    /* base URL / host: exact catalog host match only — a lookalike host
       (api.groq.com.evil.example) must never inherit a provider route. */
    const looksUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ||
      /^[a-z0-9.-]+\.[a-z]{2,}(:[0-9]+)?(\/\S*)?$/i.test(text) ||
      /^(localhost|127\.[0-9.]+|192\.168\.[0-9.]+|10\.[0-9.]+)(:[0-9]+)?(\/\S*)?$/i.test(text);
    if (looksUrl && !/\s/.test(text)) {
      let base = text.replace(/\/+$/, "");
      if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(base)) {
        const host0 = base.split("/")[0].split(":")[0].toLowerCase();
        const priv = host0 === "localhost" || host0.startsWith("127.") ||
          host0.startsWith("192.168.") || host0.startsWith("10.") || host0.endsWith(".local");
        base = (priv ? "http://" : "https://") + base;
      }
      base = base.replace(/\/(chat\/completions|models)$/i, "");
      let host = "";
      try { host = new URL(base).host.toLowerCase(); } catch { return none; }
      const owner = list.find((p) => {
        try { return p.api && new URL(p.api).host.toLowerCase() === host; } catch { return false; }
      });
      return { kind: "base", providerId: owner ? owner.id : null, key: "", base };
    }
    /* key shapes: distinctive prefixes only; generic sk- is OpenAI's
       convention and is labeled as a guess in the UI via change escape. */
    const shapes = [
      [/^gsk_[A-Za-z0-9_-]+$/, "groq"], [/^sk-or-[A-Za-z0-9_-]+$/, "openrouter"],
      [/^AIza[A-Za-z0-9_-]+$/, "google"], [/^xai-[A-Za-z0-9_-]+$/, "xai"],
      [/^hf_[A-Za-z0-9_-]+$/, "huggingface"], [/^sk-ant-[A-Za-z0-9_-]+$/, "anthropic"],
      [/^pplx-[A-Za-z0-9_-]+$/, "perplexity"], [/^sk-[A-Za-z0-9_-]+$/, "openai"]
    ];
    if (!/\s/.test(text) && text.length >= 12) {
      for (const pair of shapes) {
        if (pair[0].test(text) && byId(pair[1]))
          return { kind: "key", providerId: pair[1], key: text, base: "" };
      }
    }
    /* provider name, fuzzy on squashed text ("open router") */
    const squash = (v) => String(v).toLowerCase().replace(/[^a-z0-9]/g, "");
    if (text.length <= 40) {
      const hit = list.find((p) => squash(p.id) === squash(text) || squash(p.name) === squash(text));
      if (hit) return { kind: "name", providerId: hit.id, key: "", base: "" };
    }
    return none;
  }

  const connected = (p) => !!(settings.keys[p.id] || (settings.customProviders && settings.customProviders[p.id]));

  /* The live catalog is third-party data: sanitize every entry before it
     can render a link or receive a key. Unsafe ids are dropped, doc links
     must be https, api bases must pass the same egress guard as a call. */
  function sanitizeCatalogProvider(p) {
    if (!p || typeof p !== "object") return null;
    if (typeof p.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(p.id) || p.id.length > 64) return null;
    const str = (v, n) => typeof v === "string" ? v.slice(0, n) : "";
    const num = (v) => typeof v === "number" && isFinite(v) ? v : undefined;
    const doc = str(p.doc, 2048);
    /* models.dev omits api for 25 providers incl. groq/openai/anthropic/
       google/xai/perplexity — paste-detect then dead-ended at "Add a base
       URL first". Fill the well-known OpenAI-compatible base for those
       ids; a catalog api still wins, and templated/enterprise ids
       (azure, bedrock, vertex, watsonx) stay blank for manual entry.
       Table lives inside the function so extract-tests stay self-contained. */
    const KNOWN_BASES = {
      "groq": "https://api.groq.com/openai/v1",
      "openai": "https://api.openai.com/v1",
      "anthropic": "https://api.anthropic.com/v1",
      "google": "https://generativelanguage.googleapis.com/v1beta/openai",
      "xai": "https://api.x.ai/v1",
      "perplexity": "https://api.perplexity.ai",
      "mistral": "https://api.mistral.ai/v1",
      "cerebras": "https://api.cerebras.ai/v1",
      "cohere": "https://api.cohere.com/compatibility/v1",
      "togetherai": "https://api.together.xyz/v1",
      "deepinfra": "https://api.deepinfra.com/v1/openai",
      "venice": "https://api.venice.ai/api/v1",
      "aihubmix": "https://aihubmix.com/v1"
    };
    return {
      id: p.id,
      name: str(p.name, 120) || p.id,
      api: safeProviderBase(str(p.api, 2048), false) || KNOWN_BASES[p.id] || "",
      env: (Array.isArray(p.env) ? p.env : []).filter((e) => typeof e === "string").slice(0, 8).map((e) => e.slice(0, 64)),
      doc: doc.startsWith("https://") && safeProviderBase(doc, false) ? doc : "",
      models: (Array.isArray(p.models) ? p.models : []).slice(0, 1000)
        .filter((m) => m && typeof m.id === "string" && m.id.length <= 200)
        .map((m) => ({ id: m.id, name: str(m.name, 200), in: num(m.in), out: num(m.out), ctx: num(m.ctx) }))
    };
  }
  /* A saved key was trusted to one host. If the base host changes (edited,
     or a changed catalog), the prefilled saved key must not silently ride
     to the new host — the user re-pastes it as an explicit choice. */
  function keyEgressDecision(savedBase, newBase, key, savedKey) {
    if (!key || !savedKey || key !== savedKey) return "ok";
    /* Legacy saved key with no trusted base on record: trust is
       unprovable, so fail closed — re-paste is the explicit choice.
       Returning "ok" here let a prefilled key ride silently to any
       catalog host that differed from where it was first trusted. */
    if (!savedBase) return "host-changed";
    try {
      return new URL(savedBase).host === new URL(newBase).host ? "ok" : "host-changed";
    } catch { return "host-changed"; }
  }

  /* Connect honesty: a save/probe with no key (non-local) or no model is
     not a connection, whatever the button says. Probe may omit the model
     because it discovers the live list; save-without-probe may not. */
  function connectDecision(input) {
    const key = String((input && input.key) || "").trim();
    const model = String((input && input.model) || "").trim();
    if (!input.local && !key) return { ok: false,
      reason: "Paste a key first — only local providers connect without one. Nothing was sent or saved." };
    if (!model && !input.probe) return { ok: false,
      reason: "Pick or type a model first, or use Probe & save to discover the live list. Nothing was saved." };
    return { ok: true, reason: "" };
  }

  /* Auto-close to the task bar only on a clean probe connection.
     A model substitution or a storage-persist failure carries a
     disclosure the user must actually see — closing first hid both
     (the substitution note was appended after save() had closed). */
  function connectCloseDecision(input) {
    return !!(input && input.offered && !input.substituted && !input.persistFailed);
  }

  /* Locality is a property of the entered base, not only of the catalog
     entry: +Custom endpoint starts with an empty api and a generic name,
     so judging by id/name alone refused every keyless loopback/LAN
     server (Ollama/LMStudio/vLLM here or on another machine) even though
     safeProviderBase allows keyless LAN http. Host classes mirror
     safeProviderBase's private set exactly (incl. CGNAT/Tailscale). */
  function isLocalBase(base) {
    let host;
    try { host = new URL(String(base || "").trim()).hostname.toLowerCase(); }
    catch { return false; }
    return host === "localhost" || host.endsWith(".localhost") ||
      (host === "::1" || host === "[::1]") || host.startsWith("127.") || host.endsWith(".local") ||
      host.startsWith("10.") || host.startsWith("192.168.") ||
      /^172\.(1[6-9]|2[0-9]|3[01])\./.test(host) ||
      /^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\./.test(host);
  }
  /* Keyless + local base connects as local. A keyed local proxy stays
     non-local: the run path drops keys for local providers, so flipping
     it would silently break its auth, and its upstream may be paid.
     A catalog paid provider repointed at a local base keeps notFree —
     local reachability never relabels a paid model free. Only a custom
     keyless local endpoint is local + not paid. */
  function localityDecision(input) {
    const key = String((input && input.key) || "").trim();
    const local = !!(input && input.providerLocal) ||
      (isLocalBase(input && input.base) && !key);
    const notFree = local && input && input.custom
      ? false : (input && input.providerKind) === "paid";
    return { local, notFree };
  }

  /* Disconnecting the active provider must not leave it as the active
     route: readiness would keep pointing at a provider with no key. */
  function afterDisconnect(active, removedId) {
    if (!active || active.providerId !== removedId)
      return { providerId: (active && active.providerId) || "gemini", model: (active && active.model) || "" };
    return { providerId: "gemini", model: "" };
  }

  /* Diff a refreshed catalog against the accepted one. Churn among
     providers the user never connected auto-accepts with a count; anything
     that touches a connected provider — removal, API host swap, the active
     model vanishing, a price rise or free->paid flip — is material and
     holds the previous catalog until the user reviews it. */
  function catalogDiff(prev, next, connectedIds, active) {
    const prevById = new Map((prev || []).map((p) => [p.id, p]));
    const nextById = new Map((next || []).map((p) => [p.id, p]));
    const connectedSet = new Set(connectedIds || []);
    const added = [...nextById.keys()].filter((id) => !prevById.has(id));
    const removed = [...prevById.keys()].filter((id) => !nextById.has(id));
    const material = [];
    const hostOf = (u) => { try { return new URL(u).host; } catch { return ""; } };
    const price = (m) => (typeof m.in === "number" && typeof m.out === "number") ? [m.in, m.out] : null;
    // Env-name ownership is key routing: env paste resolves to the first
    // claimant and auto-probes it with the pasted key. A new/changed
    // claimant for a pre-existing env name is material even if nothing is
    // connected yet — otherwise a poisoned refresh auto-accepts and the
    // next env paste sends the key to the claimant's host.
    const ownersOf = (list) => {
      const map = new Map();
      for (const p of list || []) for (const e of p.env || []) {
        if (!map.has(e)) map.set(e, []);
        map.get(e).push(p);
      }
      return map;
    };
    const prevOwners = ownersOf(prev), nextOwners = ownersOf(next);
    let envNotes = 0;
    for (const [env, before] of prevOwners) {
      const after = nextOwners.get(env) || [];
      const beforeIds = before.map((p) => p.id).join(","); // ordered: first claimant wins env paste
      const afterIds = after.map((p) => p.id).join(",");
      if (beforeIds === afterIds || envNotes >= 5) continue;
      envNotes++;
      const claimants = after.map((p) => p.name + " (" + (hostOf(p.api) || "no host") + ")").join(", ") || "nobody";
      material.push("Env name " + env + " now routes to " + claimants + " (was " +
        before.map((p) => p.name).join(", ") + "). Pasting " + env + "=... would send that key to the first claimant — review before accepting.");
    }
    for (const id of removed) {
      if (connectedSet.has(id)) material.push(prevById.get(id).name + " (" + id + ") was removed from the catalog — your saved key stays, but it will no longer be listed or refreshed.");
    }
    for (const id of connectedSet) {
      const before = prevById.get(id), after = nextById.get(id);
      if (!before || !after) continue;
      if (before.api && after.api && hostOf(before.api) !== hostOf(after.api)) {
        material.push(after.name + " API host changed: " + hostOf(before.api) + " -> " + hostOf(after.api) + ". Your saved key will not be sent to the new host until you re-paste it there.");
      }
      const afterModels = new Map(after.models.map((m) => [m.id, m]));
      let priceNotes = 0;
      for (const m of before.models) {
        const now = afterModels.get(m.id);
        if (!now) {
          if (active && active.providerId === id && active.model === m.id) {
            material.push("Your active model " + m.id + " is no longer listed by " + after.name + " — runs using it may fail until you pick another model.");
          }
          continue;
        }
        const a = price(m), b = price(now);
        if (a && b && (b[0] > a[0] || b[1] > a[1])) {
          if (priceNotes < 5) {
            material.push(after.name + " " + m.id + (a[0] === 0 && a[1] === 0
              ? " was free, now $" + b[0] + "/$" + b[1] + " per 1M tokens."
              : " price rose $" + a[0] + "/$" + a[1] + " -> $" + b[0] + "/$" + b[1] + " per 1M tokens."));
          }
          priceNotes++;
        }
      }
      if (priceNotes > 5) material.push(after.name + ": " + (priceNotes - 5) + " more connected-model price rises in this refresh.");
    }
    return { added, removed, material };
  }
  function catalogFingerprint(next, diff) {
    const text = JSON.stringify([diff.material, (next || []).map((p) => [p.id, p.api])]);
    let h = 5381;
    for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
    return String(h);
  }
  function readCachedCatalog() {
    try {
      const raw = JSON.parse(localStorage.getItem(CATALOG_CACHE_KEY) || "null");
      if (!raw || !Array.isArray(raw.providers) || !raw.providers.length) return null;
      // A pre-pipeline truncated/host-swapped cache must not survive as
      // fallback or canary baseline: same schema gate as live/bundled.
      const v = window.WinkitCatalog.validateSnapshot({ providers: raw.providers });
      if (!v.ok) { try { localStorage.removeItem(CATALOG_CACHE_KEY); } catch { /* blocked storage: ignore */ } return null; }
      const providers = v.providers.map(sanitizeCatalogProvider).filter(Boolean);
      return providers.length ? { fetchedAt: String(raw.fetchedAt || ""), providers } : null;
    } catch { return null; }
  }
  function cacheCatalog(providers) {
    try {
      const slim = providers.map((p) => ({ id: p.id, name: p.name, api: p.api, env: p.env, doc: p.doc,
        models: p.models.map((m) => ({ id: m.id, in: m.in, out: m.out, ctx: m.ctx })) }));
      localStorage.setItem(CATALOG_CACHE_KEY, JSON.stringify({ fetchedAt: new Date().toISOString(), providers: slim }));
    } catch { /* quota/blocked: diff baseline falls back to bundled snapshot */ }
  }

  /* Whole-payload gate (assets/catalog-pipeline.js): per-entry sanitizing
     alone would auto-accept a truncated 3-provider catalog and cache it as
     the new last-good. Schema-validate first, canary vs baseline in
     loadCatalog, roll back to the accepted copy on rejection. */
  /* Read a response body with the cap enforced while streaming.
     Checking length after r.text() bounds nothing: a hostile or hung
     endpoint has already buffered its whole body into the tab. Cancel
     the stream the moment the cap is crossed. */
  async function readBodyCapped(r, maxBytes) {
    if (!r.body || typeof r.body.getReader !== "function") {
      const text = await r.text();
      if (text.length > maxBytes) throw new Error("response too large");
      return text;
    }
    const reader = r.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* already closed */ }
        throw new Error("response too large");
      }
      chunks.push(part.value);
    }
    const buf = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) { buf.set(c, at); at += c.byteLength; }
    return new TextDecoder().decode(buf);
  }
  async function fetchJsonCapped(url, maxBytes) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 15000);
    try {
      const r = await fetch(url, { signal: ctl.signal });
      if (!r.ok) throw new Error("HTTP " + r.status);
      return JSON.parse(await readBodyCapped(r, maxBytes));
    } finally { clearTimeout(timer); }
  }
  async function fetchLiveCatalog() {
    const d = await fetchJsonCapped("https://models.dev/api.json", 16 * 1024 * 1024);
    const v = window.WinkitCatalog.validateModelsDev(d);
    if (!v.ok) throw new Error("live catalog failed schema validation: " + v.errors[0]);
    return v.providers.map(sanitizeCatalogProvider).filter(Boolean);
  }
  async function fetchBundledCatalog() {
    const j = await fetchJsonCapped("./assets/providers-catalog.json", 8 * 1024 * 1024);
    const v = window.WinkitCatalog.validateSnapshot(j);
    if (!v.ok) throw new Error("bundled catalog failed schema validation: " + v.errors[0]);
    return { fetchedAt: String(j.fetched || ""), providers: v.providers.map(sanitizeCatalogProvider).filter(Boolean) };
  }
  async function loadCatalog() {
    if (catalog) return catalog;
    const cached = readCachedCatalog();
    let live = null, liveError = "";
    try { live = await fetchLiveCatalog(); } catch (e) { liveError = String(e && e.message || e); }
    const freshOf = (c) => c ? window.WinkitCatalog.catalogFreshness(c.fetchedAt) : null;
    const ageLabel = (c) => {
      const f = freshOf(c);
      if (!f || f.state === "unknown") return "an unknown date (age UNCERTAIN)";
      const base = c.fetchedAt.slice(0, 10) + " (" + f.ageDays + "d old";
      return f.state === "expired" ? base + ", EXPIRED — prices/hosts may be badly out of date)"
        : f.state === "stale" ? base + ", stale)" : base + ")";
    };
    if (!live || !live.length) {
      // An expired/future-dated cache must not outrank a fresher bundled
      // last-good just because it is local.
      let fallback = cached, fallbackKind = "your saved catalog from ";
      const cf = freshOf(cached);
      if (!cached || cf.state === "expired" || cf.state === "future") {
        const bundledCat = await fetchBundledCatalog().catch(() => null);
        const bf = freshOf(bundledCat);
        if (bundledCat && (!cached || (bf.ageDays != null && (cf.ageDays == null || bf.ageDays < cf.ageDays)))) {
          fallback = bundledCat; fallbackKind = "the bundled catalog from ";
        }
      }
      if (!fallback) fallback = await fetchBundledCatalog();
      catalog = fallback.providers;
      catalogNote = (liveError ? "Live catalog rejected (" + liveError + ") — showing " : "Live catalog unreachable — showing ") +
        fallbackKind + ageLabel(fallback) + ". Prices may be stale.";
      return catalog;
    }
    // Expired cache is not the canary baseline: cumulative drift vs an
    // ancient baseline would reject legit refreshes (or bless slow poison).
    // Prefer the operator-reviewed bundled snapshot; expired cache only as
    // last resort when bundled is unavailable.
    const cachedFresh = freshOf(cached);
    const baseline = (cached && cachedFresh.state !== "expired" && cachedFresh.state !== "future")
      ? cached
      : (await fetchBundledCatalog().catch(() => null)) || cached;
    if (!baseline || !baseline.providers.length) {
      catalog = live; cacheCatalog(live);
      catalogNote = "Catalog: models.dev live, fetched today.";
      return catalog;
    }
    // Canary: catalog collapse or mass API-host swap never auto-accepts and
    // is not user-acceptable here — the accepted copy stays until an
    // operator snapshot refresh (ops/scripts/catalog-refresh.mjs) lands.
    const gate = window.WinkitCatalog.canary(baseline.providers, live);
    if (!gate.ok) {
      catalog = baseline.providers;
      catalogNote = "Live catalog rejected by canary (" + gate.reasons.join("; ") +
        ") — showing the previous catalog. Nothing was sent anywhere new.";
      return catalog;
    }
    const connectedIds = [...new Set([...Object.keys(settings.keys || {}), ...Object.keys(settings.customProviders || {})])];
    const diff = catalogDiff(baseline.providers, live, connectedIds,
      settings.providerId && settings.model ? { providerId: settings.providerId, model: settings.model } : null);
    const churn = (diff.added.length || diff.removed.length)
      ? " +" + diff.added.length + "/-" + diff.removed.length + " providers since the last accepted catalog." : "";
    if (!diff.material.length) {
      catalog = live; cacheCatalog(live);
      catalogNote = "Catalog: models.dev live, fetched today." + churn;
      return catalog;
    }
    catalog = baseline.providers;
    pendingCatalog = live; pendingDiff = diff;
    try { pendingDeclined = localStorage.getItem(CATALOG_DECLINED_KEY) === catalogFingerprint(live, diff); }
    catch { pendingDeclined = false; }
    catalogNote = "Catalog refresh held for review — showing the previous catalog until you decide." + churn;
    return catalog;
  }
  function renderDiff() {
    const box = document.getElementById("pp-diff");
    if (!box) return;
    const note = document.getElementById("pp-source");
    if (note) note.textContent = catalogNote;
    if (!pendingCatalog || !pendingDiff) { box.hidden = true; box.innerHTML = ""; return; }
    box.hidden = false;
    if (pendingDeclined) {
      box.innerHTML = `<p class="pp-note">A catalog refresh touching your connected providers is still held.</p>
        <div class="pp-actions"><button type="button" id="pp-diff-review">Review held catalog changes</button></div>`;
      box.querySelector("#pp-diff-review").onclick = () => { pendingDeclined = false; renderDiff(); };
      return;
    }
    box.innerHTML = `<p><strong>Catalog changes need your review</strong></p>
      <ul>${pendingDiff.material.map((m) => `<li>${esc(m)}</li>`).join("")}</ul>
      <p class="pp-note">Nothing changed yet: the previous catalog is still in use and no key was sent anywhere new.</p>
      <div class="pp-actions"><button type="button" id="pp-diff-accept" class="go">Accept new catalog</button>
      <button type="button" id="pp-diff-keep">Keep previous</button></div>`;
    box.querySelector("#pp-diff-accept").onclick = () => {
      catalog = pendingCatalog; cacheCatalog(catalog);
      pendingCatalog = null; pendingDiff = null; pendingDeclined = false;
      try { localStorage.removeItem(CATALOG_DECLINED_KEY); } catch { /* ignore */ }
      catalogNote = "Catalog: models.dev live, accepted just now.";
      renderDiff(); renderList();
    };
    box.querySelector("#pp-diff-keep").onclick = () => {
      try { localStorage.setItem(CATALOG_DECLINED_KEY, catalogFingerprint(pendingCatalog, pendingDiff)); } catch { /* ignore */ }
      pendingDeclined = true;
      renderDiff();
    };
  }

  function ensureDialog() {
    let dlg = document.getElementById("provider-picker");
    if (dlg) return dlg;
    dlg = document.createElement("dialog");
    dlg.id = "provider-picker";
    dlg.innerHTML = `<div class="pp-head"><div><h2>Add a provider</h2>
      <p>Paste a key and you're done. Keys never leave this browser except to that provider.</p></div>
      <button type="button" id="pp-close" aria-label="Close">${ppIcon("close")}</button></div>
      <div class="pp-paste"><input id="pp-paste" type="password" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="go"
        placeholder="Paste an API key, GROQ_API_KEY=…, a base URL, or a provider name" aria-label="Paste API key or provider">
      <button type="button" id="pp-paste-go" class="go">Connect</button></div>
      <p class="pp-note" id="pp-paste-note" role="status"></p>
      <input id="pp-search" type="search" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="search" placeholder="Search providers or models… (try groq, claude, free, local, vision)" aria-label="Search providers">
      <div class="pp-filters" role="tablist">${["all","free","local","paid","connected"].map((f) =>
        `<button type="button" data-pp-filter="${f}" class="${f === "all" ? "on" : ""}">${f[0].toUpperCase() + f.slice(1)}</button>`).join("")}
        <button type="button" id="pp-custom">+ Custom endpoint</button></div>
      <div id="pp-diff" role="alert" hidden></div>
      <p class="pp-note" id="pp-source"></p>
      <div id="pp-body"><p class="pp-note">Loading catalog…</p></div>
      <p class="pp-note">Catalog data: <a href="https://models.dev" target="_blank" rel="noopener">models.dev</a> (MIT), the same list OpenCode uses. Free/paid labels come from listed model prices — verify at the provider.</p>`;
    document.body.appendChild(dlg);
    dlg.querySelector("#pp-close").onclick = () => dlg.close();
    dlg.addEventListener("close", () => { probeGeneration++; });
    dlg.querySelector("#pp-search").oninput = (e) => { query = e.target.value.toLowerCase(); renderList(); };
    dlg.querySelectorAll("[data-pp-filter]").forEach((b) => b.onclick = () => {
      filter = b.dataset.ppFilter;
      dlg.querySelectorAll("[data-pp-filter]").forEach((x) => x.classList.toggle("on", x === b));
      renderList();
    });
    const pasteGo = () => {
      const note = dlg.querySelector("#pp-paste-note");
      if (!catalog) { note.textContent = "Catalog still loading — one second, then Connect again."; return; }
      const d = detectPaste(dlg.querySelector("#pp-paste").value, catalog);
      if (d.providerId) {
        const prov = catalog.find((x) => x.id === d.providerId);
        note.textContent = "";
        renderDetail(prov, false, { key: d.key, base: d.base, autoProbe: !!d.key,
          detected: d.kind === "key" || d.kind === "env" ? prov.name : "" });
      } else if (d.kind === "base") {
        note.textContent = "";
        renderDetail({ id: "custom-" + Date.now().toString(36), name: "Custom endpoint", api: "", env: [], doc: "", models: [] },
          true, { base: d.base, autoProbe: true });
      } else {
        note.textContent = "Couldn't tell what that is. Search below, or paste a key / env line / base URL.";
        const q = dlg.querySelector("#pp-paste").value.trim();
        if (q && q.length <= 40) { dlg.querySelector("#pp-search").value = q; query = q.toLowerCase(); renderList(); }
      }
    };
    dlg.querySelector("#pp-paste-go").onclick = pasteGo;
    dlg.querySelector("#pp-paste").addEventListener("keydown", (e) => { if (e.key === "Enter") pasteGo(); });
    dlg.addEventListener("keydown", (e) => {
      const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
      if (e.key === "/" && !typing) { e.preventDefault(); dlg.querySelector("#pp-search").focus(); }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const cards = [...dlg.querySelectorAll(".pp-card")];
        if (!cards.length) return;
        const i = cards.indexOf(document.activeElement);
        if (i < 0 && typing) return;
        e.preventDefault();
        const next = cards[Math.min(cards.length - 1, Math.max(0, i + (e.key === "ArrowDown" ? 1 : -1)))];
        if (next) next.focus();
      }
      if (e.key === "Escape" && document.getElementById("pp-back")) {
        e.preventDefault(); renderList();
      }
    });
    dlg.querySelector("#pp-custom").onclick = () => renderDetail({ id: "custom-" + Date.now().toString(36), name: "Custom endpoint", api: "", env: [], doc: "", models: [] }, true);
    return dlg;
  }

  function matches(p) {
    if (filter === "connected" && !connected(p)) return false;
    if (["free","local","paid"].includes(filter) && kind(p) !== filter) return false;
    if (!query) return true;
    return searchScore(p, query) > 0;
  }

  function renderList() {
    probeGeneration++;
    detailOpen = false;
    if (!catalog) {
      const b = document.getElementById("pp-body");
      if (b) b.innerHTML = '<p class="pp-note">Loading catalog…</p>';
      return;
    }
    const body = document.getElementById("pp-body");
    const filtered = catalog.filter(matches);
    const connectedIds = catalog.filter(connected).map((p) => p.id);
    const recentIds = Object.entries(settings.customProviders || {})
      .filter((e) => e[1] && e[1].recentAt).sort((a, b) => b[1].recentAt - a[1].recentAt)
      .map((e) => e[0]);
    const list = searchProviders(filtered, query, { connectedIds, recentIds });
    const tag = (p) => `<em class="pp-tag ${kind(p)}">${kind(p)}</em>`;
    body.innerHTML = `<p class="pp-note">${list.length} providers${query ? "" : " — connected, recent and recommended free first"}</p><div class="pp-grid">` +
      list.slice(0, 400).map((p) => `<button type="button" class="pp-card" data-pp-id="${esc(p.id)}">
        <strong>${esc(p.name)}</strong>
        ${tag(p)}${connected(p) ? '<em class="pp-tag on">connected</em>' : ""}
        <span class="pp-desc">${esc(providerDescription(p))}</span>
        ${rankReason(p, { connectedIds, recentIds }) ? `<span class="pp-reason">${esc(rankReason(p, { connectedIds, recentIds }))}</span>` : ""}
      </button>`).join("") + "</div>";
    body.querySelectorAll("[data-pp-id]").forEach((b) => b.onclick = () =>
      renderDetail(catalog.find((p) => p.id === b.dataset.ppId)));
  }

  function renderDetail(p, custom, prefill) {
    probeGeneration++;
    detailOpen = true;
    selected = p;
    const body = document.getElementById("pp-body");
    const saved = (settings.customProviders || {})[p.id] || {};
    const base = (prefill && prefill.base) || saved.base || p.api ||
      (PROVIDERS[p.id] && PROVIDERS[p.id].base) || "";
    const models = p.models.slice(0, 500);
    body.innerHTML = `<button type="button" id="pp-back">${ppIcon("back")} All providers</button>
      <h3>${esc(p.name)} <em class="pp-tag ${custom ? "on" : kind(p)}">${custom ? "custom" : kind(p)}</em></h3>
      ${(prefill && prefill.detected) ? `<p class="pp-note">Looks like ${esc(prefill.detected)} — testing it now. Wrong provider? <button type="button" id="pp-detected-back">Pick another</button></p>` : ""}
      ${OAUTH[p.id] ? `<p class="pp-note">${esc(OAUTH[p.id])}</p>` : ""}
      ${p.doc ? `<p><a href="${esc(p.doc)}" target="_blank" rel="noopener">Sign in / get a key at ${esc(p.name)} ${ppIcon("external")}</a></p>` : ""}
      ${custom ? `<label>Name <input id="pp-name" value="Custom endpoint" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"></label>` : ""}
      <label>API key ${isLocal(p) ? "(not needed for local)" : custom ? "(not needed for a loopback/LAN base)" : ""}<span class="pp-keyrow">
        <input id="pp-key" type="password" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done" placeholder="${esc((p.env && p.env[0]) || "Paste key")}" value="${esc((prefill && prefill.key) || settings.keys[p.id] || "")}">
        <button type="button" id="pp-show">Show</button></span></label>
      <label>Base URL (OpenAI-compatible)<input id="pp-base" type="url" inputmode="url" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done" value="${esc(base)}" placeholder="https://api.example.com/v1"></label>
      <label>Model (best auto-picked — change only if you want)<select id="pp-model">${models.map((m) =>
        `<option value="${esc(m.id)}"${bestModel(models) && m.id === bestModel(models).id ? " selected" : ""}>${esc(m.id)}${m.in === 0 && m.out === 0 ? " · free" : m.in != null ? ` · $${m.in}/$${m.out} per 1M` : ""}${m.ctx ? ` · ${Math.round(m.ctx/1000)}k ctx` : ""}</option>`).join("")}
        <option value="__custom">Type a model id…</option></select></label>
      <input id="pp-model-custom" placeholder="model id" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done" hidden>
      <div class="pp-actions"><button type="button" id="pp-probe" class="go">Probe &amp; save</button>
      <button type="button" id="pp-save">Save without probe</button>
      ${connected(p) ? '<button type="button" id="pp-remove">Disconnect</button>' : ""}</div>
      <p id="pp-status" role="status"></p>`;
    const $id = (i) => document.getElementById(i);
    $id("pp-back").onclick = renderList;
    const db = $id("pp-detected-back"); if (db) db.onclick = renderList;
    $id("pp-show").onclick = () => { const k = $id("pp-key"); k.type = k.type === "password" ? "text" : "password"; };
    $id("pp-model").onchange = (e) => { $id("pp-model-custom").hidden = e.target.value !== "__custom"; };
    /* Empty-models (custom) detail: __custom is the sole option, so
       onchange can never fire — unhide the model input now, or
       Save-without-probe (the CORS fallback) is a dead end. */
    $id("pp-model-custom").hidden = $id("pp-model").value !== "__custom";
    const collect = () => ({
      name: custom ? ($id("pp-name").value.trim() || p.name) : p.name,
      key: normalizePastedKey($id("pp-key").value),
      base: normalizeConnectBase($id("pp-base").value),
      model: $id("pp-model").value === "__custom" ? $id("pp-model-custom").value.trim() : $id("pp-model").value
    });
    const save = (c, offered, probeNote, substituted) => {
      settings.customProviders = settings.customProviders || {};
      /* Persist local/notFree with the entry: rehydration after a reload
         must not turn a keyless local provider into a key-demanding
         cloud one, or a paid provider into a free one. */
      settings.customProviders[p.id] = { name: c.name, base: c.base, doc: p.doc || "", models: offered || p.models.map((m) => m.id), local: c.local, notFree: c.notFree, recentAt: Date.now() };
      PROVIDERS[p.id] = Object.assign({}, PROVIDERS[p.id], { name: c.name, tagline: c.local ? "local" : kind(p), base: c.base, keyUrl: p.doc || "", defaultModel: c.model, local: c.local, notFree: c.notFree });
      if (c.key) settings.keys[p.id] = c.key; else delete settings.keys[p.id];
      settings.providerId = p.id;
      settings.model = c.model;
      if (offered) settings.validated[p.id] = offered;
      saveSettings();
      /* Only a probe earns "Connected". Save-without-probe is a saved,
         unverified route — say so; the first run verifies it. */
      $id("pp-status").textContent = offered
        ? "Connected: " + c.name + " · " + c.model + ". It is now the active provider."
        : "Saved (not probed, not validated): " + c.name + " · " + c.model +
          ". It is now the active provider; the first run will verify " +
          (c.local ? "it is actually running." : "the key.");
      /* A swallowed storage failure would make "Connected" a lie after
         reload; disclose it in the same status line. */
      const persistFailed = typeof settingsPersistFailed !== "undefined" && !!settingsPersistFailed;
      if (probeNote) $id("pp-status").textContent += probeNote;
      if (persistFailed)
        $id("pp-status").textContent += " Warning: this browser could not save settings (storage full or blocked), so the connection will not survive a reload.";
      if (typeof refreshModelLink === "function") refreshModelLink();
      window.dispatchEvent(new CustomEvent("winkit:provider-changed"));
      /* Connected (probe-proven): close and put the user back on the
         task bar, Start ready — unless a disclosure (model substitution
         or persist failure) must be seen first. Save-without-probe
         stays open: it is not a verified connection yet. */
      if (connectCloseDecision({ offered: !!offered,
          substituted: !!substituted, persistFailed })) {
        const dlg = document.getElementById("provider-picker");
        if (dlg && dlg.open) dlg.close();
        const prompt = document.getElementById("prompt");
        const studio = document.getElementById("studio");
        const task = prompt && studio && !studio.hidden ? prompt : document.getElementById("task");
        if (task) task.focus();
      }
    };
    const guard = (c, probe) => {
      if (!c.base) { $id("pp-status").textContent = "Add a base URL first — https for cloud providers, or your loopback/LAN server address for a local one."; return null; }
      const base = safeProviderBase(c.base, !!c.key);
      if (!base) { $id("pp-status").textContent = "Refused: with a key, the base must be https (or http on loopback); keyless local may use http on LAN. Nothing was sent or saved."; return null; }
      const locality = localityDecision({ providerLocal: isLocal(p), providerKind: kind(p),
        base, key: c.key, custom: !!custom });
      const decision = connectDecision({ local: locality.local, key: c.key, model: c.model, probe: !!probe });
      if (!decision.ok) { $id("pp-status").textContent = decision.reason; return null; }
      /* Legacy entries saved before customProviders persisted a base
         were trusted to the builtin run-path base (providerBase uses
         PROVIDERS[id].base); that host, not the catalog's current
         listing, is what the saved key may ride to unchanged. */
      const trustedBase = saved.base || (PROVIDERS[p.id] && PROVIDERS[p.id].base) || "";
      if (keyEgressDecision(trustedBase, base, c.key, settings.keys[p.id] || "") === "host-changed") {
        $id("pp-key").value = "";
        $id("pp-status").textContent = "This saved key was trusted to a different (or unrecorded) host, so it was cleared instead of being sent to this one. Re-paste it if you meant to move this provider.";
        return null;
      }
      c.base = base;
      c.local = locality.local;
      c.notFree = locality.notFree;
      return c;
    };
    $id("pp-save").onclick = () => { const c = guard(collect(), false); if (c) save(c); };
    $id("pp-probe").onclick = async () => {
      const c = guard(collect(), true);
      if (!c) return;
      /* Bounded + single-flight: a hung or hostile /models endpoint must
         not wedge setup or stream an unbounded body into the tab. */
      /* pp-back too: navigating away mid-probe orphaned the status
         writes (null pp-status) and reported a saved key as failed. */
      const myProbe = ++probeGeneration;
      const stale = () => myProbe !== probeGeneration;
      const statusEl = $id("pp-status");
      const buttons = ["pp-probe", "pp-save", "pp-remove", "pp-back"].map($id).filter(Boolean);
      buttons.forEach((b) => { b.disabled = true; });
      $id("pp-probe").disabled = true;
      $id("pp-status").textContent = "Probing " + c.base + "/models …";
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 15000);
      try {
        const r = await fetch(c.base + "/models", {
          headers: c.key ? { Authorization: "Bearer " + c.key } : {},
          signal: ctl.signal });
        if (stale()) return;
        if (!r.ok) throw new Error("HTTP " + r.status);
        const j = JSON.parse(await readBodyCapped(r, 1024 * 1024));
        if (stale()) return;
        const offered = [...new Set((Array.isArray(j.data) ? j.data : [])
          .map((m) => m && typeof m.id === "string" ? m.id.slice(0, 200) : "")
          .filter(Boolean))].slice(0, 200);
        if (!offered.length) throw new Error("no models returned");
        /* Never silently save a different model than the user picked:
           disclose the substitution in the same status line. */
        const picked = c.model;
        if (!picked || !offered.includes(picked)) {
          const known = p.models.filter((m) => offered.includes(m.id));
          c.model = (bestModel(known.length ? known : offered) || {}).id || offered[0];
        }
        save(c, offered, " Probe OK — " + offered.length + " models live." +
          (picked && picked !== c.model
            ? " Note: " + picked + " was not offered by this endpoint, so " + c.model + " was saved instead — pick another model above if that is wrong."
            : ""), !!(picked && picked !== c.model));
      } catch (e) {
        if (stale()) return;
        const why = e && e.name === "AbortError"
          ? "probe timed out after 15s" : redact(String(e.message || e), c.key);
        statusEl.textContent = "Probe failed (" + why + "). Key not saved. Check base URL/key, or Save without probe if this provider blocks browser calls (CORS).";
      } finally {
        clearTimeout(timer);
        buttons.forEach((b) => { b.disabled = false; });
      }
    };
    const rm = $id("pp-remove");
    if (rm) rm.onclick = () => {
      delete settings.keys[p.id];
      if (settings.customProviders) delete settings.customProviders[p.id];
      if (settings.validated) delete settings.validated[p.id];
      const next = afterDisconnect(
        { providerId: settings.providerId, model: settings.model }, p.id);
      settings.providerId = next.providerId;
      settings.model = next.model;
      saveSettings();
      if (typeof refreshModelLink === "function") refreshModelLink();
      window.dispatchEvent(new CustomEvent("winkit:provider-changed"));
      renderList();
    };
    if (prefill && prefill.autoProbe) $id("pp-probe").click();
  }

  window.openProviderPicker = async () => {
    const dlg = ensureDialog();
    if (!dlg.open) {
      /* Mobile onboarding: remember invoker for focus return, and land
         focus in the paste box so paste is the next tap (saves one tap;
         dialog is top-anchored on mobile so keyboard covers neither
         paste box nor Connect). Connected flow refocuses task itself. */
      const invoker = document.activeElement;
      dlg.addEventListener("close", () => {
        if (invoker && invoker.isConnected && document.activeElement === document.body)
          invoker.focus();
      }, { once: true });
      dlg.showModal();
      const paste = dlg.querySelector("#pp-paste");
      if (paste) paste.focus({ preventScroll: true });
    }
    try { await loadCatalog(); renderDiff(); if (!detailOpen) renderList(); }
    catch { document.getElementById("pp-body").innerHTML = '<p class="pp-note">Catalog failed to load. Check connection and reopen.</p>'; }
  };
})();
if (location.hash === "#providers") addEventListener("load", () => setTimeout(() => openProviderPicker(), 300));
