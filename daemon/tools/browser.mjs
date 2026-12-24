/**
 * Browser agent core: SSRF-gated navigate, forms, structured extraction,
 * jailed download/upload, credential-free login handoff, anti-flake retries
 * with screenshot evidence, and origin-scoped site memory.
 * The live browser is injected as `driver`; this module owns policy.
 * Raw passwords/tokens never enter tool input — login is a host handoff id.
 */
import fs from "node:fs";
import path from "node:path";
import { validateWebUrl, extractHtmlText, WEB_FETCH_LIMITS } from "../../shared/web-tools.mjs";
import { pinnedFetch } from "./pinned-fetch.mjs";
import { jailPath } from "./coding.mjs";
import { writeFileAtomicSync } from "../core/atomic-files.mjs";

const CRED_KEY = /^(password|passwd|pass|pwd|secret|token|api[_-]?key|credential|authorization|cookie|session|set-cookie)$/i;
const CRED_FIELD = /pass(word)?|secret|token|otp|2fa|mfa/i;
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const MAX_DOWNLOAD_BYTES = WEB_FETCH_LIMITS.maxBytes;

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/** Walk input and refuse raw credential material. */
export function assertNoRawCredentials(input, path = "$") {
  if (input == null) return;
  if (Array.isArray(input)) {
    input.forEach((v, i) => assertNoRawCredentials(v, `${path}[${i}]`));
    return;
  }
  if (!isObj(input)) return;
  for (const [k, v] of Object.entries(input)) {
    if (CRED_KEY.test(k)) throw new Error(`raw credentials refused at ${path}.${k}; use login handoff`);
    if (typeof v === "string" && CRED_FIELD.test(k) && v.length > 0)
      throw new Error(`raw credentials refused at ${path}.${k}; use login handoff`);
    assertNoRawCredentials(v, `${path}.${k}`);
  }
}

/**
 * Read a download body with the byte cap enforced while streaming, not
 * after buffering: a hostile/broken public URL must not be able to make
 * the daemon pull an unbounded body into memory before the cap check.
 * Binary-safe (unlike the text-oriented shared readCappedBody).
 */
async function readDownloadCapped(res, cap) {
  const declared = Number(res.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > cap) throw new Error("download exceeds byte cap");
  const body = res.body;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > cap) {
        try { await reader.cancel(); } catch { /* already closed */ }
        throw new Error("download exceeds byte cap");
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total);
  }
  if (body && typeof body[Symbol.asyncIterator] === "function") {
    // Pinned transport (node:http) body: stream with the same cap, and
    // destroy the socket instead of draining an oversized response.
    const chunks = [];
    let total = 0;
    for await (const raw of body) {
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      total += chunk.length;
      if (total > cap) {
        try { body.destroy?.(); } catch { /* already closed */ }
        throw new Error("download exceeds byte cap");
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, total);
  }
  // Non-streaming fakes/legacy fetch: cap still checked on the result.
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > cap) throw new Error("download exceeds byte cap");
  return buf;
}

/** SSRF gate: public http(s) only, no credentials in URL, no private hosts. */
export function assertPublicUrl(raw) {
  const checked = validateWebUrl(raw);
  if (!checked.ok) throw new Error("browser refused " + checked.reason);
  return checked;
}

export function originOf(url) {
  return new URL(assertPublicUrl(url).url).origin;
}

function attr(tag, name) {
  const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return m ? (m[2] ?? m[3] ?? m[4] ?? "") : "";
}

function innerText(html) {
  return String(html || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

/** Structured extraction: title, headings, links, tables, forms, readable text. */
export function extractStructured(html, { baseUrl = "", maxChars = WEB_FETCH_LIMITS.maxTextChars } = {}) {
  const src = String(html ?? "");
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title\s*>/i.exec(src);
  const title = titleMatch ? innerText(titleMatch[1]).slice(0, 300) : "";
  const headings = [];
  for (const m of src.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi))
    headings.push({ level: Number(m[1]), text: innerText(m[2]).slice(0, 300) });
  const links = [];
  for (const m of src.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const href = attr(m[1], "href");
    if (!href || href.startsWith("javascript:") || href.startsWith("data:")) continue;
    let abs = href;
    if (baseUrl) { try { abs = new URL(href, baseUrl).href; } catch { abs = href; } }
    links.push({ href: abs, text: innerText(m[2]).slice(0, 200) });
    if (links.length >= 200) break;
  }
  const tables = [];
  for (const tm of src.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table\s*>/gi)) {
    const rows = [];
    for (const rm of tm[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)) {
      const cells = [...rm[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]\s*>/gi)].map((c) => innerText(c[1]).slice(0, 200));
      if (cells.length) rows.push(cells);
      if (rows.length >= 50) break;
    }
    if (rows.length) tables.push({ rows });
    if (tables.length >= 20) break;
  }
  const forms = [];
  for (const fm of src.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form\s*>/gi)) {
    const fields = [];
    for (const im of fm[2].matchAll(/<(input|textarea|select)\b([^>]*)\/?>/gi)) {
      const name = attr(im[2], "name") || attr(im[2], "id");
      if (!name) continue;
      fields.push({
        name, tag: im[1].toLowerCase(), type: (attr(im[2], "type") || (im[1].toLowerCase() === "input" ? "text" : im[1].toLowerCase())).toLowerCase(),
        required: /\brequired\b/i.test(im[2]),
      });
    }
    forms.push({ action: attr(fm[1], "action") || "", method: (attr(fm[1], "method") || "get").toLowerCase(), fields });
    if (forms.length >= 20) break;
  }
  return {
    title, headings, links, tables, forms,
    text: extractHtmlText(src, { maxChars }),
    counts: { headings: headings.length, links: links.length, tables: tables.length, forms: forms.length },
  };
}

export function createSiteMemory() {
  const store = new Map();
  const clean = (patch) => {
    assertNoRawCredentials(patch);
    const out = {};
    if (patch.lastUrl) out.lastUrl = String(patch.lastUrl);
    if (patch.title) out.title = String(patch.title).slice(0, 300);
    if (isObj(patch.selectors)) {
      out.selectors = {};
      for (const [k, v] of Object.entries(patch.selectors)) out.selectors[String(k).slice(0, 64)] = String(v).slice(0, 300);
    }
    if (Array.isArray(patch.notes)) out.notes = patch.notes.map((n) => String(n).slice(0, 300)).slice(0, 20);
    return out;
  };
  return {
    remember(origin, patch = {}) {
      const key = String(origin || "");
      if (!key) throw new Error("site memory needs origin");
      const prev = store.get(key) || { origin: key, selectors: {}, notes: [], lastUrl: null, title: null };
      const next = { ...prev, ...clean(patch), origin: key, updatedAt: Date.now() };
      if (patch.selectors) next.selectors = { ...prev.selectors, ...clean({ selectors: patch.selectors }).selectors };
      store.set(key, next);
      return next;
    },
    recall(origin) { return store.get(String(origin || "")) || null; },
    list() { return [...store.values()]; },
  };
}

function screenshotEvidence(result) {
  const s = result?.screenshot;
  if (!s || !s.hash) return { screenshot: null, missing: true };
  return { screenshot: { hash: String(s.hash), width: s.width ?? null, height: s.height ?? null }, missing: false };
}

/** Retry a flaky driver call; succeed only with screenshot evidence when required. */
export async function withRetries(fn, { attempts = 3, delayMs = 0, requireScreenshot = true } = {}) {
  const errors = [];
  const n = Math.max(1, Math.min(5, attempts));
  for (let i = 1; i <= n; i++) {
    try {
      const result = await fn(i);
      const evidence = screenshotEvidence(result);
      if (requireScreenshot && evidence.missing) throw new Error("screenshot evidence missing");
      return { ok: true, attempts: i, result, evidence };
    } catch (e) {
      errors.push(String(e?.message || e));
      if (i < n && delayMs > 0) await new Promise((r) => setTimeout(r, delayMs * i));
    }
  }
  const err = new Error("retries exhausted: " + errors.join(" | "));
  err.attempts = n; err.errors = errors;
  throw err;
}

function needDriver(driver, method) {
  if (!driver || typeof driver[method] !== "function")
    throw new Error(`browser driver.${method} not configured (honest: inject a computer-session driver)`);
  return driver;
}

function refuseFormSecrets(fields) {
  if (!isObj(fields)) throw new Error("fields must be object");
  for (const k of Object.keys(fields)) {
    if (CRED_KEY.test(k) || CRED_FIELD.test(k))
      throw new Error("form field " + k + " looks like a credential; use login handoff");
  }
}

const desc = (id, description, permissions, extra) => ({
  id, category: "browser", status: "implemented", version: "1.0.0",
  description, permissions, costCredits: extra.costCredits ?? 1,
  latencyP50Ms: extra.latencyP50Ms ?? 400, latencyP95Ms: extra.latencyP95Ms ?? 8000,
  reliability: extra.reliability ?? 0.88, verification: extra.verification,
  input: extra.input, output: extra.output, handler: extra.handler,
});

/**
 * Descriptor export for the browser agent. `driver` is the injected session:
 * navigate, fillForm, extract, download, upload, loginHandoff, screenshot.
 */
export function browserTools({ driver = null, root = process.cwd(), memory = createSiteMemory(), fetchImpl = pinnedFetch } = {}) {
  const run = async (method, args, { urlForMemory } = {}) => {
    const activeDriver = needDriver(driver, method);
    const done = await withRetries(() => activeDriver[method](args), { attempts: 3, requireScreenshot: true });
    const pageUrl = done.result?.url || urlForMemory;
    if (pageUrl) {
      try { memory.remember(originOf(pageUrl), { lastUrl: pageUrl, title: done.result?.title || null }); } catch { /* memory never blocks a verified action */ }
    }
    return { ...done.result, attempts: done.attempts, evidence: done.evidence };
  };

  return [
    desc("browser.agent_navigate", "Navigate the agent browser to a public URL after SSRF checks, with retries and screenshot evidence.", ["net:read", "computer"], {
      verification: "final URL + screenshot hash",
      input: { type: "object", required: ["url"], properties: { url: { type: "string", minLength: 1 } } },
      output: { type: "object", required: ["url", "evidence"] },
      handler: async ({ url }) => {
        assertNoRawCredentials({ url });
        const checked = assertPublicUrl(url);
        return run("navigate", { url: checked.url }, { urlForMemory: checked.url });
      },
    }),
    desc("browser.fill_form", "Fill a non-credential form and optionally submit; retries until screenshot evidence confirms the page.", ["computer"], {
      verification: "screenshot hash after fill/submit",
      input: { type: "object", required: ["fields"], properties: { fields: { type: "object" }, submit: { type: "boolean" }, selector: { type: "string" } } },
      output: { type: "object", required: ["evidence"] },
      handler: async ({ fields, submit, selector }) => {
        assertNoRawCredentials({ fields, selector });
        refuseFormSecrets(fields);
        return run("fillForm", { fields, submit: !!submit, selector: selector || null });
      },
    }),
    desc("browser.extract_structured", "Extract title, headings, links, tables and forms from the current page HTML with counts.", ["computer"], {
      costCredits: 0, latencyP50Ms: 50, latencyP95Ms: 1000, reliability: 0.93,
      verification: "counts match extracted arrays",
      input: { type: "object", properties: { html: { type: "string" }, baseUrl: { type: "string" } } },
      output: { type: "object", required: ["title", "headings", "links", "tables", "forms", "counts"] },
      handler: async ({ html, baseUrl }) => {
        if (baseUrl) assertPublicUrl(baseUrl);
        let pageHtml = html, pageUrl = baseUrl || null, shot = null;
        if (pageHtml == null) {
          const extractDriver = needDriver(driver, "extract");
          const done = await withRetries(() => extractDriver.extract({}), { attempts: 3, requireScreenshot: true });
          pageHtml = done.result?.html || "";
          pageUrl = done.result?.url || pageUrl;
          shot = done.evidence;
        }
        const extracted = extractStructured(pageHtml, { baseUrl: pageUrl || "" });
        if (pageUrl) {
          try { memory.remember(originOf(pageUrl), { lastUrl: pageUrl, title: extracted.title }); } catch { /* ignore bad url in memory */ }
        }
        return { ...extracted, url: pageUrl, evidence: shot };
      },
    }),
    desc("browser.download", "Download a public URL into the jailed workspace after SSRF checks; returns path, bytes and hash.", ["net:read", "fs:write"], {
      verification: "byte count + jail path",
      input: { type: "object", required: ["url", "file"], properties: { url: { type: "string", minLength: 1 }, file: { type: "string", minLength: 1 } } },
      output: { type: "object", required: ["file", "bytes"] },
      handler: async ({ url, file }) => {
        const checked = assertPublicUrl(url);
        const dest = jailPath(root, file);
        let bytes, contentType = "application/octet-stream";
        if (driver && typeof driver.download === "function") {
          const got = await driver.download({ url: checked.url });
          bytes = Buffer.isBuffer(got?.bytes) ? got.bytes : Buffer.from(got?.bytes || []);
          contentType = got?.contentType || contentType;
        } else {
          if (typeof fetchImpl !== "function") throw new Error("browser.download needs fetchImpl or driver.download");
          // Default transport is pinnedFetch: one DNS resolution, every
          // answer validated (any private/metadata answer refuses), socket
          // pinned to a validated address — no check-then-re-resolve
          // rebinding window, TLS still authenticated against the name.
          // Redirects are refused, never followed into a private hop.
          const res = await fetchImpl(checked.url, {
            method: "GET", redirect: "manual",
            signal: AbortSignal.timeout(WEB_FETCH_LIMITS.timeoutMs),
          });
          if (res.status >= 300 && res.status < 400) {
            try { await res.body?.cancel?.(); } catch { /* already closed */ }
            throw new Error("browser.download refused redirect; re-validate hop");
          }
          if (!res.ok) {
            try { await res.body?.cancel?.(); } catch { /* already closed */ }
            throw new Error("browser.download HTTP " + res.status);
          }
          bytes = await readDownloadCapped(res, MAX_DOWNLOAD_BYTES); contentType = res.headers?.get?.("content-type") || contentType;
        }
        if (bytes.length > MAX_DOWNLOAD_BYTES) throw new Error("download exceeds byte cap");
        // Exclusive-create random temp: a planted "<dest>.tmp-winkit"
        // symlink must not redirect this jailed write outside the workspace.
        writeFileAtomicSync(dest, bytes, { mode: 0o644 });
        return { file, bytes: bytes.length, contentType, url: checked.url };
      },
    }),
    desc("browser.upload", "Upload a jailed workspace file through the browser driver; path traversal is refused.", ["fs:read", "computer"], {
      verification: "byte count + screenshot hash",
      input: { type: "object", required: ["file"], properties: { file: { type: "string", minLength: 1 }, selector: { type: "string" } } },
      output: { type: "object", required: ["file", "bytes", "evidence"] },
      handler: async ({ file, selector }) => {
        const src = jailPath(root, file);
        // Stat before reading: a huge workspace file must be refused by
        // size, not buffered whole and only then measured.
        const st = fs.statSync(src);
        if (!st.isFile()) throw new Error("upload source is not a file");
        if (st.size > MAX_UPLOAD_BYTES) throw new Error("upload exceeds byte cap");
        const bytes = fs.readFileSync(src);
        if (bytes.length > MAX_UPLOAD_BYTES) throw new Error("upload exceeds byte cap");
        const uploadDriver = needDriver(driver, "upload");
        const done = await withRetries(() => uploadDriver.upload({ file, selector: selector || "input[type=file]", bytes }), { attempts: 3, requireScreenshot: true });
        return { file, bytes: bytes.length, evidence: done.evidence, attempts: done.attempts };
      },
    }),
    desc("browser.login_handoff", "Complete login via a host handoff id; raw passwords and tokens in tool input are refused.", ["credentials", "computer"], {
      verification: "post-login URL + screenshot hash; no secret echo",
      input: { type: "object", required: ["origin", "handoffId"], properties: { origin: { type: "string", minLength: 1 }, handoffId: { type: "string", minLength: 1 } } },
      output: { type: "object", required: ["ok", "evidence"] },
      handler: async (input) => {
        assertNoRawCredentials(input);
        const origin = originOf(input.origin.includes("://") ? input.origin : "https://" + input.origin);
        const loginDriver = needDriver(driver, "loginHandoff");
        const done = await withRetries(() => loginDriver.loginHandoff({ origin, handoffId: input.handoffId }), { attempts: 2, requireScreenshot: true });
        memory.remember(origin, { lastUrl: done.result?.url || origin, notes: ["login-handoff"] });
        return { ok: !!done.result?.ok, url: done.result?.url || origin, evidence: done.evidence, attempts: done.attempts };
      },
    }),
    desc("browser.site_memory", "Recall or update origin-scoped site memory (selectors, last URL, title); credentials are refused.", ["memory:read", "memory:write"], {
      costCredits: 0, latencyP50Ms: 5, latencyP95Ms: 50, reliability: 0.97,
      verification: "origin key + no credential fields",
      input: { type: "object", required: ["origin"], properties: { origin: { type: "string", minLength: 1 }, patch: { type: "object" } } },
      output: { type: "object", required: ["origin"] },
      handler: ({ origin, patch }) => {
        const key = originOf(origin.includes("://") ? origin : "https://" + origin);
        if (patch) return memory.remember(key, patch);
        return memory.recall(key) || { origin: key, selectors: {}, notes: [], lastUrl: null, title: null };
      },
    }),
  ];
}

/** Frozen descriptor ids this module owns; catalog tests pin this list. */
export const BROWSER_TOOL_IDS = Object.freeze([
  "browser.agent_navigate", "browser.fill_form", "browser.extract_structured",
  "browser.download", "browser.upload", "browser.login_handoff", "browser.site_memory",
]);
