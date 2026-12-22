/* Winkit portable memory vault: your memory, portable.
   Pure parsers, browser-local, provenance on every entry.
   Stated = you said it. Observed = in your exports. Inferred = labeled guess.
   Secrets/cards/IDs redacted; health entries excluded unless opted in. */
(function (global) {
  "use strict";
  const MAX_ENTRIES = 500, MAX_TEXT = 2_000_000;
  const HEALTH = /\b(asthma|inhaler|diagnos\w*|medication|prescription|therapy|depression|anxiety|diabetes|cancer|blood pressure|allergic|allergy)\b/i;
  const clip = (s, n = 280) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  function redact(s) {
    return String(s ?? "")
      .replace(/\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[A-Z0-9]{12,})\b/g, "[redacted]")
      .replace(/\b(?:\d[ -]?){13,19}\b/g, "[redacted-card]")
      .replace(/\b\d{3}-\d{2}-\d{4}\b/g, "[redacted-id]")
      .replace(/\b(api[_-]?key|token|secret|password|authorization|cookie)\s*[:=]\s*\S+/gi, "$1=[redacted]")
      .replace(/Bearer\s+\S+/gi, "Bearer [redacted]");
  }
  const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(36); };
  function category(text) {
    const t = text.toLowerCase();
    if (/\b(prefer|like|love|hate|always|never|style|short answers|register)\b/.test(t)) return "preferences";
    if (/\b(my (wife|husband|partner|friend|mom|dad|mother|father|sister|brother|son|daughter|boss|team))\b/.test(t)) return "people";
    if (/\b(building|working on|project|repo|app|startup|company|job|work)\b/.test(t)) return "areas";
    if (/\b(i am|i'm|my name|live in|based in|from)\b/.test(t)) return "profile";
    return "topics";
  }
  function entry(text, { provenance = "observed", source = "import", date = null, cat = null } = {}) {
    const clean = clip(redact(text));
    if (clean.length < 8) return null;
    return { id: "m" + hash(source + "|" + clean.toLowerCase()), text: clean,
      category: cat || category(clean), provenance, source, date: date || null };
  }
  function sentences(text) {
    return String(text ?? "").split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(s => s.length >= 8);
  }
  function collect(list, warnings, opts) {
    const out = [], seen = new Set();
    for (const raw of list) {
      if (HEALTH.test(raw) && !opts.includeHealth) {
        if (!warnings.some(w => /health/i.test(w))) warnings.push("Health-related entries excluded (opt-in only).");
        continue;
      }
      const e = entry(raw, opts);
      if (!e || seen.has(e.id)) continue;
      seen.add(e.id); out.push(e);
      if (out.length >= MAX_ENTRIES) break;
    }
    return out;
  }
  const PREF = /\b(i prefer|i like|i love|i hate|i always|i never|my name|i live|i am|i'm|i work|i build|i use|remember that|note that)\b/i;

  function chatgpt(data, opts, warnings) {
    const entries = []; let messages = 0, conversations = 0;
    for (const c of data) {
      if (!c || !c.mapping) continue;
      conversations++;
      // Walk current_node parent chain: the viewed branch only, not abandoned forks.
      let node = c.current_node && c.mapping[c.current_node];
      const chain = [], guard = new Set();
      while (node && !guard.has(node)) { guard.add(node); chain.unshift(node); node = node.parent && c.mapping[node.parent]; }
      const msgs = (chain.length ? chain : Object.values(c.mapping)).map(n => n && n.message).filter(Boolean);
      messages += msgs.length;
      for (const m of msgs) {
        const parts = m.content && Array.isArray(m.content.parts) ? m.content.parts.filter(p => typeof p === "string").join(" ") : "";
        if (!parts) continue;
        const date = m.create_time ? new Date(m.create_time * 1000).toISOString().slice(0, 10) : null;
        if (m.recipient === "bio" || (m.author && m.author.role === "tool"))
          entries.push(...collect(sentences(parts), warnings, { ...opts, provenance: "observed", source: "chatgpt-memory", date }));
        else if (m.author && m.author.role === "user")
          entries.push(...collect(sentences(parts).filter(s => PREF.test(s)), warnings,
            { ...opts, provenance: "stated", source: "chatgpt", date }));
      }
      if (c.title) entries.push(...collect([`Worked on: ${c.title}`], warnings,
        { ...opts, provenance: "observed", source: "chatgpt", cat: "topics" }));
    }
    return { entries: dedupe(entries), stats: { conversations, messages } };
  }
  function claudeMemories(data, opts, warnings) {
    const texts = [];
    const walk = (v) => {
      if (typeof v === "string") texts.push(v);
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object")
        for (const k of ["content", "text", "summary", "memory", "value"]) if (typeof v[k] === "string") texts.push(v[k]);
    };
    walk(data);
    return { entries: collect(texts.flatMap(sentences), warnings, { ...opts, provenance: "observed", source: "claude-memory" }),
      stats: { conversations: 0, messages: texts.length } };
  }
  function claudeConversations(data, opts, warnings) {
    const entries = []; let messages = 0;
    for (const c of data) {
      if (!c || !Array.isArray(c.chat_messages)) continue;
      messages += c.chat_messages.length;
      for (const m of c.chat_messages)
        if (m && (m.sender === "human" || m.role === "user"))
          entries.push(...collect(sentences(m.text || m.content || "").filter(s => PREF.test(s)), warnings,
            { ...opts, provenance: "stated", source: "claude" }));
      if (c.name || c.title) entries.push(...collect([`Worked on: ${c.name || c.title}`], warnings,
        { ...opts, provenance: "observed", source: "claude", cat: "topics" }));
    }
    return { entries: dedupe(entries), stats: { conversations: data.length, messages } };
  }
  const dedupe = (list) => { const seen = new Set(); return list.filter(e => e && !seen.has(e.id) && seen.add(e.id)).slice(0, MAX_ENTRIES); };

  function extract({ name = "", text = "", includeHealth = false } = {}) {
    const file = String(name).toLowerCase(), body = String(text ?? ""), warnings = [], opts = { includeHealth };
    if (body.length > MAX_TEXT) return { source: "unknown", entries: [], stats: {}, warnings: ["File too large (2MB cap). Split the export and retry."] };
    if (/cursorrules|cursor\/rules/.test(file) || file.endsWith(".mdc"))
      return { source: "cursor", entries: collect(sentences(body.replace(/^---[\s\S]*?---/, "")), warnings,
        { ...opts, provenance: "stated", source: "cursor-rules", cat: "areas" }), stats: {}, warnings };
    if (/memories\.json$/.test(file) || /claude.*memor/.test(file)) {
      try { const r = claudeMemories(JSON.parse(body), opts, warnings); return { source: "claude", ...r, warnings }; }
      catch { return { source: "claude", entries: [], stats: {}, warnings: ["Could not parse memories.json."] }; }
    }
    if (file.endsWith(".json") || /^[\s]*[[{]/.test(body)) {
      let data; try { data = JSON.parse(body); } catch { return { source: "unknown", entries: [], stats: {}, warnings: ["Could not parse JSON."] }; }
      const arr = Array.isArray(data) ? data : (data.conversations || []);
      if (arr.some(c => c && c.mapping)) { const r = chatgpt(arr, opts, warnings); return { source: "chatgpt", ...r, warnings }; }
      if (arr.some(c => c && Array.isArray(c.chat_messages))) { const r = claudeConversations(arr, opts, warnings); return { source: "claude", ...r, warnings }; }
      const r = claudeMemories(data, opts, warnings);
      if (r.entries.length) return { source: "claude", ...r, warnings };
      return { source: "unknown", entries: [], stats: {}, warnings: ["No memory found. Supported: ChatGPT/Claude exports, memories.json, Cursor rules."] };
    }
    // Pasted memory text (Claude import fallback)
    return { source: "paste", entries: collect(sentences(body), warnings, { ...opts, provenance: "stated", source: "paste" }), stats: {}, warnings };
  }

  function mergeVault(existing, incoming) {
    const entries = dedupe([...((existing && existing.entries) || []),
      ...(incoming || []).map(e => entry(e.text, e)).filter(Boolean)]);
    return { version: 1, entries, updatedAt: new Date().toISOString() };
  }
  const updateEntry = (vault, id, text) => ({ ...vault, entries: (vault.entries || []).map(e =>
    e.id === id ? { ...e, text: clip(redact(text)), provenance: "stated", source: "edited" } : e) });
  const deleteEntry = (vault, id) => ({ ...vault, entries: (vault.entries || []).filter(e => e.id !== id) });
  function previewSummary(r) {
    const byCategory = {}, byProvenance = {};
    for (const e of r.entries || []) { byCategory[e.category] = (byCategory[e.category] || 0) + 1; byProvenance[e.provenance] = (byProvenance[e.provenance] || 0) + 1; }
    return { total: (r.entries || []).length, byCategory, byProvenance, stats: r.stats || {}, warnings: r.warnings || [] };
  }
  const line = (e) => `- ${e.text} <!-- ${e.provenance} · ${e.source}${e.date ? " · " + e.date : ""} -->`;
  function vaultFiles(vault) {
    const by = (cat) => (vault.entries || []).filter(e => e.category === cat);
    const doc = (title, list) => `# ${title}\n\n${list.length ? list.map(line).join("\n") : "_Nothing yet._"}\n`;
    return {
      "profile.md": doc("Profile", by("profile")),
      "preferences.md": doc("Preferences", by("preferences")),
      "people/README.md": doc("People", by("people")),
      "topics/README.md": doc("Topics", by("topics")),
      "areas/README.md": doc("Areas", by("areas")),
    };
  }
  const vaultBundle = (vault) => Object.entries(vaultFiles(vault))
    .map(([p, c]) => `<!-- winkit-vault-file: ${p} -->\n${c}`).join("\n");
  const pasteExport = (vault) => (vault.entries || []).map(e => e.text).join("\n");
  const knowsMePrompt = (vault) =>
    `I just imported my portable memory (${(vault.entries || []).length} entries). What do you know about me, and what was I working on recently? Answer only from my imported memory, and say what you don't know.`;
  function secondTaskHook(vault) {
    const areas = (vault.entries || []).filter(e => e.category === "areas" || /^Worked on:/.test(e.text));
    return areas.length ? `Continue your last project: ${areas[0].text.replace(/^Worked on:\s*/, "")}`
      : "Ask it to do something for you in your usual style";
  }
  const api = { extract, mergeVault, updateEntry, deleteEntry, previewSummary, vaultFiles, vaultBundle, pasteExport, knowsMePrompt, secondTaskHook, redact, MAX_ENTRIES };
  global.WinkitMemoryVault = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
