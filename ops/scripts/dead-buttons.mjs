#!/usr/bin/env node
// Dead-button sweep: find interactive elements in the static site that have
// no visible handler, so "click does nothing" never ships silently.
//
//   node ops/scripts/dead-buttons.mjs [--file index.html ...] [--strict] [--json]
//
// Classification per element (honest, not a guess dressed as certainty):
//   handled  inline onclick/oninput, real href, form submit, or its id is
//            referenced from the page's inline script
//   disabled explicitly disabled / aria-disabled (honest: says so to the user)
//   review   has a data-* hook, role, or href="#" that delegates to script
//            logic we cannot resolve statically
//   suspect  no handler, no reference, no hook: clicking it likely does nothing
//
// --strict exits 1 when any suspect is found. Never modifies files.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..");

function parseArgs(argv) {
  const opts = { files: [], strict: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--strict") opts.strict = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--file") opts.files.push(argv[++i]);
    else if (a.startsWith("--file=")) opts.files.push(a.slice(7));
    else if (!a.startsWith("--")) opts.files.push(a);
  }
  if (!opts.files.length) opts.files.push("index.html");
  return opts;
}

// Quote-aware attribute scan on one tag string.
function attrsOf(tag) {
  const attrs = {};
  const body = tag.replace(/^<[a-z0-9-]+/i, "").replace(/\/?>$/, "");
  const re = /([a-zA-Z_:][-\w:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>`]+)))?/g;
  let m;
  while ((m = re.exec(body))) attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? "";
  return attrs;
}

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

/** Interactive elements with their position in the document. */
export function collectInteractive(html) {
  const out = [];
  const tagRe = /<(button|a)\b[^>]*>/gi;
  let m;
  while ((m = tagRe.exec(html))) {
    const tag = m[0];
    const attrs = attrsOf(tag);
    if (m[1].toLowerCase() === "a" && !("href" in attrs) && !attrs.role) continue; // anchors need href or a role
    out.push({ tag: m[1].toLowerCase(), attrs, index: m.index, line: lineOf(html, m.index), text: tag });
  }
  return out;
}

/** Inline + local script source text, for id-reference checks. */
export function scriptText(html, fileDir) {
  let src = "";
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = scriptRe.exec(html))) {
    src += "\n" + (m[2] || "");
    const attrs = attrsOf(`<script ${m[1]}>`);
    if (attrs.src && !/^https?:/.test(attrs.src)) {
      const file = path.resolve(fileDir, attrs.src.replace(/^\//, ""));
      try { src += "\n" + fs.readFileSync(file, "utf8"); } catch { /* referenced but missing: handled elsewhere */ }
    }
  }
  return src;
}

const refPatterns = (id) => [
  new RegExp(String.raw`getElementById\(\s*["']${escapeRe(id)}["']`),
  new RegExp(String.raw`\$\(\s*["']#?${escapeRe(id)}["']`),
  new RegExp(String.raw`querySelector(?:All)?\(\s*["'][^"']*#${escapeRe(id)}["']`),
  new RegExp(`["']#${escapeRe(id)}["']`),
  new RegExp(String.raw`\b${escapeRe(id)}\b`),
];
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

const INLINE_HANDLERS = ["onclick", "oninput", "onchange", "onkeydown"];
const hasInlineHandler = (a) => INLINE_HANDLERS.some((k) => a[k]);
const hasRealHref = (a) => a.href && a.href !== "#" && !/^javascript:/i.test(a.href);
const isSubmitLike = (a) => a.type === "submit" || a.type === "reset";
const idReferenced = (a, script) => Boolean(a.id) && refPatterns(a.id).some((re) => re.test(script));
const dataHooksOf = (a) => Object.keys(a).filter((k) => k.startsWith("data-") && k !== "data-testid");
const hookReferenced = (hooks, script) => hooks.some((k) => script.includes(k) || script.includes(`[${k}`));
const hasAriaHook = (a) => a.role || a["aria-controls"] || a["aria-expanded"];

export function classify(element, script) {
  const a = element.attrs;
  if (a.disabled !== undefined || a["aria-disabled"] === "true") return "disabled";
  if (hasInlineHandler(a) || hasRealHref(a) || isSubmitLike(a) || idReferenced(a, script)) return "handled";
  const dataHooks = dataHooksOf(a);
  if (dataHooks.length) {
    // A data hook counts as handled only when the script actually mentions it.
    return hookReferenced(dataHooks, script) ? "handled" : "review";
  }
  if (hasAriaHook(a)) return "review";
  return "suspect";
}

export function sweep(files, { root = REPO_ROOT } = {}) {
  const results = [];
  for (const rel of files) {
    const file = path.resolve(root, rel);
    let html;
    try { html = fs.readFileSync(file, "utf8"); } catch (e) { results.push({ file: rel, error: String(e.message || e), elements: [] }); continue; }
    const script = scriptText(html, path.dirname(file));
    const elements = collectInteractive(html).map((el) => ({
      line: el.line,
      tag: el.tag,
      id: el.attrs.id || null,
      text: (el.attrs["aria-label"] || el.attrs.title || el.attrs.id || el.attrs.class || el.attrs.href || "").slice(0, 60),
      status: classify(el, script),
    }));
    results.push({ file: rel, elements, error: null });
  }
  return results;
}

function main(argv) {
  const opts = parseArgs(argv);
  const results = sweep(opts.files);
  if (opts.json) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    for (const r of results) {
      if (r.error) { console.log(`${r.file}: ERROR ${r.error}`); continue; }
      const counts = { handled: 0, disabled: 0, review: 0, suspect: 0 };
      for (const e of r.elements) counts[e.status]++;
      console.log(`\n${r.file}: ${r.elements.length} interactive elements`);
      console.log(`  handled ${counts.handled} · disabled ${counts.disabled} · review ${counts.review} · suspect ${counts.suspect}`);
      for (const e of r.elements.filter((e) => e.status === "suspect" || e.status === "review")) {
        console.log(`  ${e.status.padEnd(8)} line ${String(e.line).padEnd(5)} <${e.tag}> ${e.id ? "#" + e.id + " " : ""}${e.text}`);
      }
    }
  }
  const suspects = results.flatMap((r) => r.elements.filter((e) => e.status === "suspect"));
  if (opts.strict && suspects.length) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
