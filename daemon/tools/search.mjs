/**
 * Ultimate search agent core: multi-source merge, canonical dedupe,
 * freshness decay, corroboration, citation assignment, query decomposition,
 * contradiction detection, source quality, deadline deep-research, and a
 * citation gate that every claim sentence must pass.
 * Sources are injected (Brave via shared/web-tools, docs, memory, …);
 * this module owns ranking truth so no single source silently dominates.
 * Every result keeps provenance; citations are [n] into the merged list.
 */

export function canonicalUrl(url) {
  try {
    const u = new URL(url);
    u.hash = "";
    for (const k of [...u.searchParams.keys()])
      if (/^(utm_|fbclid|gclid|ref$|source$)/i.test(k)) u.searchParams.delete(k);
    u.hostname = u.hostname.replace(/^www\./, "").toLowerCase();
    if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/$/, "");
    return u.toString();
  } catch { return String(url || "").trim().toLowerCase(); }
}

const DAY = 86400000;
/** Freshness in (0,1]: exponential decay, half-life by query intent. */
export function freshnessScore(publishedAt, now, halfLifeDays = 30) {
  if (!publishedAt) return 0.5; // unknown date: neutral, not fresh
  const ageDays = Math.max(0, (now - publishedAt) / DAY);
  return Math.pow(0.5, ageDays / halfLifeDays);
}

const normTitle = (t) => String(t || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Merge result lists from multiple sources.
 * item: {url,title,snippet,publishedAt?,source,rank?}
 * Dedupe by canonical URL, then near-duplicate title. Corroboration =
 * distinct sources carrying the same canonical item. Score =
 * relevance(rank) * (0.6+0.4*freshness) * (1+0.25*log2(corroboration)).
 */
export function mergeSearchResults(sourceLists, { now = Date.now(), halfLifeDays = 30, limit = 20 } = {}) {
  const byUrl = new Map(), byTitle = new Map();
  for (const list of sourceLists) {
    (list || []).forEach((item, i) => {
      if (!item?.url || !item?.title) return;
      const key = canonicalUrl(item.url), tkey = normTitle(item.title);
      let entry = byUrl.get(key) || (tkey && byTitle.get(tkey));
      if (!entry) {
        entry = { url: item.url, canonical: key, title: item.title, snippet: item.snippet || "",
          publishedAt: item.publishedAt || null, sources: new Set(), bestRank: i };
        byUrl.set(key, entry); if (tkey) byTitle.set(tkey, entry);
      }
      entry.sources.add(item.source || "unknown");
      entry.bestRank = Math.min(entry.bestRank, item.rank ?? i);
      if (!entry.publishedAt && item.publishedAt) entry.publishedAt = item.publishedAt;
      if ((item.snippet || "").length > entry.snippet.length) entry.snippet = item.snippet;
    });
  }
  const results = [...new Set(byUrl.values())].map((e) => {
    const freshness = freshnessScore(e.publishedAt, now, halfLifeDays);
    const corroboration = e.sources.size;
    const relevance = 1 / (1 + e.bestRank);
    const score = relevance * (0.6 + 0.4 * freshness) * (1 + 0.25 * Math.log2(corroboration));
    return { url: e.url, title: e.title, snippet: e.snippet, publishedAt: e.publishedAt,
      sources: [...e.sources], corroboration, freshness: Math.round(freshness * 1000) / 1000,
      score: Math.round(score * 10000) / 10000 };
  }).sort((a, b) => b.score - a.score || a.url.localeCompare(b.url)).slice(0, limit);
  results.forEach((r, i) => { r.citation = i + 1; });
  return { results, citations: results.map((r) => `[${r.citation}] ${r.title} — ${r.url}`) };
}

const CLAIM_SPLIT = /(?<=[.!?])\s+/;
const BIBLIO_LINE = /^\[\d+\]\s+\S/;

/** Split a draft into claim sentences; skip headings and bibliography lines. */
export function claimSentences(draft) {
  const out = [];
  for (const line of String(draft || "").split(/\n+/)) {
    const t = line.trim();
    if (!t || /^#{1,6}\s/.test(t) || /^(sources?|references?|citations?):?$/i.test(t)) continue;
    if (BIBLIO_LINE.test(t) && /https?:\/\//i.test(t)) continue;
    for (const s of t.split(CLAIM_SPLIT)) {
      const c = s.trim();
      if (c && /[A-Za-z]/.test(c)) out.push(c);
    }
  }
  return out;
}

/** Check a draft's [n] citations all resolve and every claim sentence cites. */
export function verifyCitations(draft, results) {
  const cited = [...String(draft).matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
  const valid = new Set((results || []).map((r) => r.citation));
  const dangling = [...new Set(cited.filter((n) => !valid.has(n)))];
  const claims = claimSentences(draft);
  const uncited = claims.filter((s) => !/\[\d+\]/.test(s));
  const coverage = claims.length ? Math.round(((claims.length - uncited.length) / claims.length) * 1000) / 1000 : 0;
  return {
    ok: dangling.length === 0 && cited.length > 0 && uncited.length === 0 && claims.length > 0,
    cited: [...new Set(cited)], dangling, uncited, coverage, claims: claims.length,
  };
}

/** Citation gate: every claim must cite a merged result; dangling [n] fails. */
export function gateCitations(draft, results) {
  return verifyCitations(draft, results);
}

const STOP = new Set(["the", "a", "an", "of", "and", "or", "to", "in", "on", "for", "is", "are", "was", "were", "be", "what", "who", "when", "where", "why", "how", "does", "do", "did"]);

function inferIntent(text) {
  const t = String(text).toLowerCase();
  if (/\b(vs\.?|versus|compare|difference between)\b/.test(t)) return "compare";
  if (/\b(when|year|date|since|before|after|20\d{2})\b/.test(t)) return "temporal";
  if (/\b(why|cause|because|reason)\b/.test(t)) return "causal";
  if (/\b(who|whom)\b/.test(t)) return "entity";
  return "factual";
}

/**
 * Decompose a research question into independently searchable subqueries.
 * Splits questions, contrast pairs (vs/versus), and long conjunctions.
 * Always keeps the original query as the primary subquery.
 */
export function decomposeQuery(query) {
  const raw = String(query || "").trim();
  if (!raw) return { query: "", subqueries: [] };
  const seen = new Set();
  const subqueries = [];
  const push = (text, intent) => {
    const t = String(text || "").replace(/\s+/g, " ").trim().replace(/[?.;]+$/, "");
    if (t.length < 3) return;
    const key = t.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    subqueries.push({ id: subqueries.length + 1, text: t, intent: intent || inferIntent(t) });
  };
  push(raw, inferIntent(raw));
  const parts = raw.split(/(?<=[?.;])\s+/).map((s) => s.trim()).filter(Boolean);
  for (const part of parts.length ? parts : [raw]) {
    const vs = part.split(/\s+(?:vs\.?|versus)\s+/i);
    if (vs.length === 2) {
      push(vs[0], "compare");
      push(vs[1], "compare");
      push(part, "compare");
      continue;
    }
    const ands = part.split(/\s+and\s+/i);
    if (ands.length === 2 && ands.every((a) => a.trim().split(/\s+/).length >= 3)) {
      push(ands[0], inferIntent(ands[0]));
      push(ands[1], inferIntent(ands[1]));
    }
    push(part, inferIntent(part));
  }
  return { query: raw, subqueries };
}

const HIGH_HOST = [/\.gov$/i, /\.gov\./i, /\.edu$/i, /\.edu\./i, /\.int$/i, /who\.int$/i, /nih\.gov$/i, /europa\.eu$/i];
const MED_HOST = [/wikipedia\.org$/i, /github\.com$/i, /arxiv\.org$/i, /nature\.com$/i, /science\.org$/i, /reuters\.com$/i, /apnews\.com$/i, /bbc\.(com|co\.uk)$/i];
const LOW_HOST = [/twitter\.com$/i, /(^|\.)x\.com$/i, /facebook\.com$/i, /tiktok\.com$/i, /reddit\.com$/i, /pastebin\.com$/i, /blogspot\./i, /medium\.com$/i];

/** Score a result's source: authority class, HTTPS, freshness, corroboration. */
export function scoreSourceQuality(item, { now = Date.now(), halfLifeDays = 30 } = {}) {
  let host = "";
  try { host = new URL(item?.url || "").hostname.replace(/^www\./, "").toLowerCase(); } catch { host = ""; }
  let authority = 0.45, klass = "unknown";
  if (HIGH_HOST.some((r) => r.test(host))) { authority = 0.95; klass = "primary"; }
  else if (MED_HOST.some((r) => r.test(host))) { authority = 0.75; klass = "established"; }
  else if (LOW_HOST.some((r) => r.test(host))) { authority = 0.25; klass = "low"; }
  else if (host) { klass = "unrated"; }
  const https = String(item?.url || "").startsWith("https:") ? 1 : 0.55;
  const freshness = freshnessScore(item?.publishedAt, now, halfLifeDays);
  const corroboration = Math.min(1, (item?.corroboration || item?.sources?.length || 1) / 3);
  const score = Math.round((0.4 * authority + 0.15 * https + 0.25 * freshness + 0.2 * corroboration) * 1000) / 1000;
  return { host, class: klass, authority, https, freshness: Math.round(freshness * 1000) / 1000, corroboration, score };
}

const NUM_FACT = /\b([A-Za-z][A-Za-z0-9 .'-]{1,40}?)\s+(?:is|are|was|were|costs?|costing|priced at|equals?|founded in|in)\s+\$?([\d,.]+%?)\b/gi;
const YEAR_FACT = /\b([A-Za-z][A-Za-z0-9 .'-]{1,40}?)\s+(?:was |were )?(?:founded|born|released|launched|published|established)\s+in\s+(\d{4})\b/gi;
const POLAR = /\b([A-Za-z][A-Za-z0-9 .'-]{1,40}?)\s+(is|are|was|were)\s+(not\s+)?([A-Za-z][A-Za-z0-9'-]{1,30})\b/gi;

function normKey(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter((w) => w && !STOP.has(w)).slice(-4).join(" ");
}

/** Extract comparable facts (numeric, year, polarity) from a claim string. */
export function extractFacts(text) {
  const src = String(text || "");
  const facts = [];
  for (const re of [YEAR_FACT, NUM_FACT]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(src))) {
      const key = normKey(m[1]);
      if (key) facts.push({ kind: re === YEAR_FACT ? "year" : "number", key, value: String(m[2]).replace(/,/g, ""), raw: m[0] });
    }
  }
  POLAR.lastIndex = 0;
  let m;
  while ((m = POLAR.exec(src))) {
    const key = normKey(m[1]);
    const pred = String(m[4] || "").toLowerCase();
    if (!key || STOP.has(pred) || /^\d/.test(pred)) continue;
    facts.push({ kind: "polar", key, value: (m[3] ? "not " : "") + pred, raw: m[0] });
  }
  return facts;
}

/**
 * Detect contradictions across sourced claims.
 * item: {text, source?, url?, citation?}
 * Same fact key with a different number/year, or opposite polarity, is a hit.
 */
export function detectContradictions(items, { limit = 50 } = {}) {
  const rows = (items || []).slice(0, limit).map((it, i) => ({
    i, text: String(it?.text || it?.snippet || it?.title || ""),
    source: it?.source || (Array.isArray(it?.sources) ? it.sources.join(",") : "") || "unknown",
    url: it?.url || null, citation: it?.citation ?? null,
    facts: extractFacts(it?.text || `${it?.title || ""}. ${it?.snippet || ""}`),
  }));
  const hits = [];
  for (let a = 0; a < rows.length; a++) {
    for (let b = a + 1; b < rows.length; b++) {
      for (const fa of rows[a].facts) {
        for (const fb of rows[b].facts) {
          if (fa.kind !== fb.kind || fa.key !== fb.key) continue;
          const clash = fa.kind === "polar"
            ? ((fa.value.startsWith("not ") !== fb.value.startsWith("not ")) && fa.value.replace(/^not /, "") === fb.value.replace(/^not /, ""))
            : fa.value !== fb.value;
          if (!clash) continue;
          hits.push({
            key: fa.key, kind: fa.kind,
            left: { value: fa.value, raw: fa.raw, source: rows[a].source, url: rows[a].url, citation: rows[a].citation },
            right: { value: fb.value, raw: fb.raw, source: rows[b].source, url: rows[b].url, citation: rows[b].citation },
          });
        }
      }
    }
  }
  return { contradictions: hits, count: hits.length, ok: hits.length === 0 };
}

async function querySources(sources, query, { deadlineAt, now }) {
  const names = Object.keys(sources);
  const remaining = Math.max(1, deadlineAt - now());
  const settled = await Promise.allSettled(names.map(async (name) => {
    const rows = await Promise.race([
      Promise.resolve().then(() => sources[name](query)),
      new Promise((_, rej) => setTimeout(() => rej(new Error("deadline")), remaining)),
    ]);
    return (rows || []).map((r) => ({ ...r, source: name }));
  }));
  return {
    lists: settled.filter((s) => s.status === "fulfilled").map((s) => s.value),
    failedSources: names.filter((_, i) => settled[i].status === "rejected"),
  };
}

/**
 * Deadline-bounded deep research: decompose, query each subquery until the
 * deadline, merge, rescore by source quality, detect contradictions.
 * Incomplete work is reported honestly (skipped subqueries, never invented hits).
 */
export async function deepResearch({
  query, sources = {}, deadlineMs = 8000, now = () => Date.now(),
  halfLifeDays = 30, limit = 20,
} = {}) {
  const q = String(query || "").trim();
  if (!q) throw new Error("query required");
  const names = Object.keys(sources);
  if (!names.length) throw new Error("no search sources configured (honest: add Brave/docs/memory source)");
  const started = now();
  const budget = Math.max(1, Number(deadlineMs) || 8000);
  const deadlineAt = started + budget;
  const { subqueries } = decomposeQuery(q);
  const lists = [];
  const failedSources = [];
  const skipped = [];
  for (const sq of subqueries) {
    if (now() >= deadlineAt) { skipped.push(sq.text); continue; }
    const got = await querySources(sources, sq.text, { deadlineAt, now });
    lists.push(...got.lists);
    failedSources.push(...got.failedSources);
  }
  const merged = mergeSearchResults(lists, { now: now(), halfLifeDays, limit: Math.max(limit, 20) });
  const ranked = merged.results.map((r) => {
    const quality = scoreSourceQuality(r, { now: now(), halfLifeDays });
    const score = Math.round(r.score * (0.5 + 0.5 * quality.score) * 10000) / 10000;
    return { ...r, quality, score };
  }).sort((a, b) => b.score - a.score || a.url.localeCompare(b.url)).slice(0, limit);
  ranked.forEach((r, i) => { r.citation = i + 1; });
  const contradictions = detectContradictions(ranked.map((r) => ({
    text: `${r.title}. ${r.snippet}`, source: (r.sources || []).join(","), url: r.url, citation: r.citation,
  })));
  const elapsedMs = Math.max(0, now() - started);
  return {
    query: q, subqueries, results: ranked,
    citations: ranked.map((r) => `[${r.citation}] ${r.title} — ${r.url}`),
    contradictions: contradictions.contradictions,
    failedSources: [...new Set(failedSources)], skipped,
    incomplete: skipped.length > 0 || elapsedMs >= budget,
    elapsedMs, deadlineMs: budget,
  };
}

const tool = (id, description, permissions, extra) => ({
  id, category: extra.category || "search", status: "implemented", version: "1.0.0",
  description, permissions, costCredits: extra.costCredits ?? 0,
  latencyP50Ms: extra.latencyP50Ms ?? 10, latencyP95Ms: extra.latencyP95Ms ?? 100,
  reliability: extra.reliability ?? 0.95, verification: extra.verification,
  input: extra.input, output: extra.output, handler: extra.handler,
});

export function searchTools({ sources = {} } = {}) {
  return [
    {
      id: "search.multi", category: "search", status: "implemented", version: "1.0.0",
      description: "Query all configured sources in parallel, merge with canonical dedupe, freshness decay, corroboration and numbered citations.",
      permissions: ["net:read"], costCredits: 1, latencyP50Ms: 800, latencyP95Ms: 4000, reliability: 0.9,
      verification: "citations resolve via verifyCitations; provenance per result",
      input: { type: "object", required: ["query"], properties: { query: { type: "string", minLength: 1 }, halfLifeDays: { type: "number", minimum: 0.1 }, limit: { type: "integer", minimum: 1, maximum: 50 } } },
      output: { type: "object", required: ["results", "citations"] },
      handler: async ({ query, halfLifeDays, limit }) => {
        const names = Object.keys(sources);
        if (!names.length) throw new Error("no search sources configured (honest: add Brave/docs/memory source)");
        const settled = await Promise.allSettled(names.map(async (name) =>
          (await sources[name](query)).map((r) => ({ ...r, source: name }))));
        const lists = settled.filter((s) => s.status === "fulfilled").map((s) => s.value);
        const failedSources = names.filter((_, i) => settled[i].status === "rejected");
        return { ...mergeSearchResults(lists, { halfLifeDays, limit }), failedSources };
      },
    },
    tool("search.decompose", "Decompose a research question into independently searchable subqueries with intent labels.", [], {
      verification: "subqueries cover original query; empty query yields empty list",
      input: { type: "object", required: ["query"], properties: { query: { type: "string" } } },
      output: { type: "object", required: ["query", "subqueries"] },
      handler: ({ query }) => decomposeQuery(query),
    }),
    tool("search.contradict", "Detect numeric, year and polarity contradictions across sourced claims; never silently drop a clash.", [], {
      verification: "each hit names both sources and values",
      input: { type: "object", required: ["items"], properties: { items: { type: "array" } } },
      output: { type: "object", required: ["contradictions", "count", "ok"] },
      handler: ({ items }) => detectContradictions(items),
    }),
    tool("search.quality", "Score source quality from host class, HTTPS, freshness and corroboration.", [], {
      verification: "score in [0,1] with host class",
      input: { type: "object", required: ["item"], properties: { item: { type: "object" }, now: { type: "number" }, halfLifeDays: { type: "number" } } },
      output: { type: "object", required: ["score", "class"] },
      handler: ({ item, now, halfLifeDays }) => scoreSourceQuality(item, { now, halfLifeDays }),
    }),
    tool("search.deep", "Deadline-bounded deep research: decompose, query sources, merge, quality-rank, flag contradictions.", ["net:read"], {
      costCredits: 2, latencyP50Ms: 1500, latencyP95Ms: 8000, reliability: 0.88,
      verification: "deadline honesty + citations + contradiction list",
      input: { type: "object", required: ["query"], properties: { query: { type: "string", minLength: 1 }, deadlineMs: { type: "integer", minimum: 1 }, halfLifeDays: { type: "number", minimum: 0.1 }, limit: { type: "integer", minimum: 1, maximum: 50 } } },
      output: { type: "object", required: ["results", "citations", "incomplete"] },
      handler: ({ query, deadlineMs, halfLifeDays, limit }) => deepResearch({ query, sources, deadlineMs, halfLifeDays, limit }),
    }),
    tool("search.cite_gate", "Fail a draft unless every claim sentence cites a merged result and every [n] resolves.", [], {
      category: "verification", reliability: 0.99, latencyP50Ms: 5, latencyP95Ms: 50,
      verification: "coverage + dangling citations",
      input: { type: "object", required: ["draft", "results"], properties: { draft: { type: "string" }, results: { type: "array" } } },
      output: { type: "object", required: ["ok", "dangling", "uncited"] },
      handler: ({ draft, results }) => gateCitations(draft, results),
    }),
  ];
}

/** Frozen descriptor ids this module owns; catalog tests pin this list. */
export const SEARCH_TOOL_IDS = Object.freeze([
  "search.multi", "search.decompose", "search.contradict", "search.quality",
  "search.deep", "search.cite_gate",
]);
