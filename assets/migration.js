/* Winkit life-migration importers: bring your current AI life over in
   60 seconds. Pure parsers, no network, nothing leaves the browser.
   Secrets in imported configs are stripped, never stored. */
(function (global) {
  "use strict";
  const MAX_ITEMS = 500, MAX_TEXT = 2_000_000, CAP = 280;
  const clip = (s, n = CAP) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  function redact(s) {
    return String(s ?? "")
      .replace(/\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[A-Z0-9]{12,})\b/g, "[redacted]")
      .replace(/\b(api[_-]?key|token|secret|password|authorization|cookie)\s*[:=]\s*\S+/gi, "$1=[redacted]")
      .replace(/Bearer\s+\S+/gi, "Bearer [redacted]");
  }
  const item = (kind, title, detail, url) => {
    const it = { kind, title: clip(title, 140) || kind, detail: clip(redact(detail)) };
    if (url && /^https:\/\//i.test(url)) it.url = String(url).slice(0, 500);
    return it;
  };
  const done = (source, label, items, warnings = []) =>
    ({ source, label, items: items.slice(0, MAX_ITEMS), warnings });

  function chatgpt(data) {
    const items = [];
    for (const c of data) {
      if (!c || typeof c !== "object" || !c.mapping) continue;
      const msgs = Object.values(c.mapping).map(n => n && n.message).filter(Boolean);
      const firstUser = msgs.find(m => m.author && m.author.role === "user");
      const parts = firstUser && firstUser.content && firstUser.content.parts;
      items.push(item("conversation", c.title || "ChatGPT conversation",
        (Array.isArray(parts) ? parts.filter(p => typeof p === "string").join(" ") : "") +
        ` (${msgs.length} messages)`));
    }
    return items.length ? done("chatgpt", "ChatGPT", items) : null;
  }
  function claude(data) {
    const items = [];
    for (const c of data) {
      if (!c || typeof c !== "object" || !Array.isArray(c.chat_messages)) continue;
      const first = c.chat_messages.find(m => m && (m.sender === "human" || m.role === "user"));
      items.push(item("conversation", c.name || c.title || "Claude conversation",
        ((first && (first.text || first.content)) || "") + ` (${c.chat_messages.length} messages)`));
    }
    return items.length ? done("claude", "Claude", items) : null;
  }
  function mcpServers(obj, source, label) {
    const servers = obj && (obj.mcpServers || obj.mcp);
    if (!servers || typeof servers !== "object") return null;
    const items = Object.entries(servers).map(([name, cfg]) =>
      item("mcp", name, "MCP server" + (cfg && cfg.url ? " · " + cfg.url : cfg && cfg.command ? " · " + cfg.command : "") +
        " — credentials not imported; reconnect in Winkit"));
    return items.length ? done(source, label, items) : null;
  }
  function opencode(obj) {
    if (!obj || typeof obj !== "object" || !(obj.provider || obj.agent || obj.mcp)) return null;
    const items = [];
    for (const [id, p] of Object.entries(obj.provider || {}))
      items.push(item("provider", id, "Provider from OpenCode" +
        (p && p.models ? " · models: " + Object.keys(p.models).slice(0, 6).join(", ") : "") +
        " — key not imported; paste it in the provider picker"));
    const mcp = mcpServers(obj, "opencode", "OpenCode");
    if (mcp) items.push(...mcp.items);
    for (const [name, a] of Object.entries(obj.agent || {}))
      items.push(item("agent", name, "Agent from OpenCode" + (a && a.model ? " · " + a.model : "")));
    return items.length ? done("opencode", "OpenCode", items) : null;
  }
  function githubRepos(text) {
    const seen = new Set(), items = [];
    for (const m of String(text).matchAll(/github\.com\/([\w.-]+)\/([\w.-]+)/g)) {
      const slug = m[1] + "/" + m[2].replace(/\.git$/, "");
      if (seen.has(slug) || /^(features|pricing|login|settings|marketplace)$/.test(m[1])) continue;
      seen.add(slug);
      items.push(item("repo", slug, "GitHub repository — clone, run, explain, change it",
        "https://github.com/" + slug));
    }
    return items.length ? done("github", "GitHub", items) : null;
  }
  function bookmarks(text) {
    const items = [];
    for (const m of String(text).matchAll(/<A\s[^>]*HREF="([^"]+)"[^>]*>([^<]*)<\/A>/gi)) {
      if (!/^https:\/\//i.test(m[1])) continue;
      const title = m[2].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"');
      items.push(item("bookmark", title || m[1], m[1], m[1]));
    }
    return items.length ? done("bookmarks", "Bookmarks", items) : null;
  }

  function parseImport({ name = "", text = "" } = {}) {
    const file = String(name).toLowerCase();
    const body = String(text ?? "");
    if (body.length > MAX_TEXT)
      return done("unknown", name || "file", [], ["File too large to import in-browser (2MB cap). Split the export and retry."]);
    if (!body.trim()) return done("unknown", name || "file", [], ["Nothing to import — file was empty."]);
    const isJson = file.endsWith(".json") || file.endsWith(".jsonc") || /^[\s]*[[{]/.test(body);
    if (isJson) {
      let data;
      try { data = JSON.parse(file.endsWith(".jsonc") ? body.replace(/^\s*\/\/.*$/gm, "") : body); }
      catch { return done("unknown", name || "file", [], ["Could not parse JSON. Export again from the source app, or paste the text instead."]); }
      if (Array.isArray(data)) {
        return chatgpt(data) || claude(data) ||
          githubRepos(JSON.stringify(data)) ||
          done("unknown", name, [], ["JSON recognized, but no conversations or repos found in it."]);
      }
      if (file.includes("opencode")) return opencode(data) || done("opencode", "OpenCode", [], ["No providers, MCP servers, or agents found in that config."]);
      return mcpServers(data, file.includes("cursor") ? "cursor" : "mcp", file.includes("cursor") ? "Cursor" : "MCP config")
        || opencode(data)
        || (data.conversations ? chatgpt(data.conversations) || claude(data.conversations) : null)
        || done("unknown", name, [], ["JSON recognized, but nothing importable found. Supported: ChatGPT/Claude exports, Cursor/OpenCode configs, MCP configs."]);
    }
    if (file.includes("bookmark") || /<!DOCTYPE NETSCAPE-Bookmark/i.test(body)) {
      return bookmarks(body) || done("bookmarks", "Bookmarks", [], ["No https bookmarks found in that export."]);
    }
    if (/cursorrules|cursor\/rules/.test(file))
      return done("cursor", "Cursor", [item("rule", "Cursor rules", body)]);
    if (/(^|\/)(agents|claude|gemini)\.md$/.test(file) || file.endsWith(".mdc"))
      return done(file.includes("claude") ? "claude" : "instructions",
        file.includes("claude") ? "Claude" : "Agent instructions",
        [item("rule", name, body)]);
    const gh = githubRepos(body);
    if (gh && body.trim().length < 4000) return gh;
    if (file.endsWith(".md") || file.endsWith(".txt") || !file)
      return done("notes", name || "Pasted text", [item("note", name || "Imported note", body)],
        gh ? [] : ["Imported as a note/context. For conversations, use the source app's data export."]);
    return done("unknown", name, [], ["Unsupported file. Supported: ChatGPT/Claude export JSON, Cursor rules/MCP, OpenCode config, GitHub links, bookmarks HTML, AGENTS.md, notes."]);
  }

  function mergeImports(existing, incoming) {
    const state = existing && Array.isArray(existing.items)
      ? { items: [...existing.items], sources: [...(existing.sources || [])] }
      : { items: [], sources: [] };
    const seen = new Set(state.items.map(i => i.kind + "|" + i.title + "|" + (i.url || "")));
    for (const batch of incoming || []) {
      if (!batch || !Array.isArray(batch.items)) continue;
      if (batch.source && !state.sources.includes(batch.source)) state.sources.push(batch.source);
      for (const raw of batch.items) {
        const it = item(raw.kind || "note", raw.title, raw.detail, raw.url);
        const key = it.kind + "|" + it.title + "|" + (it.url || "");
        if (seen.has(key)) continue;
        seen.add(key); state.items.push(it);
        if (state.items.length >= MAX_ITEMS) break;
      }
    }
    state.items = state.items.slice(0, MAX_ITEMS);
    state.importedAt = new Date().toISOString();
    return state;
  }
  function summarize(state) {
    const byKind = {};
    for (const i of (state && state.items) || []) byKind[i.kind] = (byKind[i.kind] || 0) + 1;
    return { total: ((state && state.items) || []).length, byKind, sources: (state && state.sources) || [] };
  }
  function suggestions(state) {
    const items = (state && state.items) || [], out = [];
    for (const i of items.filter(x => x.kind === "repo").slice(0, 2))
      out.push(`Clone ${i.title}, get it running, explain it, then suggest one improvement`);
    for (const i of items.filter(x => x.kind === "conversation").slice(0, 2))
      out.push(`Continue where we left off: ${i.title}`);
    if (items.some(x => x.kind === "rule")) out.push("Review my imported rules and apply them to this workspace");
    if (items.some(x => x.kind === "bookmark")) out.push("Research my saved bookmarks and summarize what matters");
    return out.slice(0, 4);
  }
  function firstRunSteps({ imported = 0, modelConnected = false, taskTyped = false } = {}) {
    return [
      { id: "import", label: "Bring your life over", hint: "ChatGPT, Claude, Cursor, OpenCode, GitHub, bookmarks", done: imported > 0 },
      { id: "model", label: "Connect a model", hint: "330+ providers, free tiers, or local Ollama", done: !!modelConnected },
      { id: "task", label: "Start the work, walk away", hint: "Progress is saved as it goes. You get proof — or an honest “could not finish”", done: !!taskTyped },
    ];
  }
  const api = { parseImport, mergeImports, summarize, suggestions, firstRunSteps, redact, MAX_ITEMS };
  global.WinkitMigration = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
