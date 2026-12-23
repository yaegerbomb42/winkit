/* Multi-key .env import in the provider picker: parse KEY=value lines
   (comments/blank/quotes/escapes/inline comments; bounded size + lines),
   map known env names to catalog providers (exact catalog host only,
   lookalike hosts never inherit a key), masked review rows (last 4 only),
   unknown names listed as unmapped (never silently dropped or saved),
   per-row probe-Connected or explicit save-without-probe, one failure
   never blocks the rest, and keys never reach the DOM or logs.
   Run: node tests/provider-env-import.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const picker = read("assets/provider-picker.js");
const css = read("assets/studio.css");
const sw = read("sw.js");

function extract(src, name) {
  const start = src.indexOf("function " + name + "(");
  assert.ok(start >= 0, name + " exists in provider-picker.js");
  let depth = 0;
  for (let i = src.indexOf("{", start); i < src.length; i++) {
    if (src[i] === "{") depth++;
    if (src[i] === "}" && --depth === 0)
      return (src.slice(Math.max(0, start - 6), start) === "async " ? "async " : "") + src.slice(start, i + 1);
  }
  throw new Error("unbalanced " + name);
}

/* Same guard as index.html: https anywhere, http only loopback. */
const safeProviderBase = (base, hasKey) => {
  try {
    const u = new URL(String(base || ""));
    if (u.username || u.password || u.search || u.hash) return "";
    if (u.protocol === "https:") return (u.origin + u.pathname).replace(/\/+$/, "");
    if (u.protocol === "http:" && /^(localhost|127\.)/.test(u.hostname))
      return (u.origin + u.pathname).replace(/\/+$/, "");
  } catch { /* fall through */ }
  return "";
};
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const names = ["envLim", "envAlias", "maskKey", "scrubKey", "envHost", "envResolve",
  "envBaseHint", "envPlan", "parseEnvText", "bestModel", "envRowHTML", "envRunRows",
  "isEnvFile"];
const body = names.map((n) => extract(picker, n)).join("\n");
const make = new Function("safeProviderBase", "esc",
  body + "\nreturn {" + names.join(",") + "};");
const {
  maskKey, scrubKey, envHost, envResolve, envBaseHint, envPlan, parseEnvText, bestModel,
  envRowHTML, envRunRows, isEnvFile,
} = make(safeProviderBase, esc);
const resolveEnvEntry = envResolve, envProviderBase = envBaseHint, planEnvImport = envPlan;
const envReviewRowHTML = envRowHTML, importEnvRows = envRunRows, looksLikeEnvFile = isEnvFile;

/* ---------- 1. parse edge cases ---------- */
{
  const input = [
    "﻿# leading comment",
    "",
    "GEMINI_API_KEY=plain-value-1111",
    "export GROQ_API_KEY=\"quoted \\\"inner\\\" value\"",
    "OPENROUTER_API_KEY='single $value # not a comment'",
    "   MISTRAL_API_KEY = spaced-value-2222   # inline comment",
    "NVIDIA_API_KEY=nvapi-abc=def-3333",
    "MULTILINE=\"line1\\nline2\"",
    "EMPTY_KEY=",
    "this is not an assignment",
    "UNTERMINATED=\"oops",
  ].join("\r\n");
  const p = parseEnvText(input);
  const byName = Object.fromEntries(p.entries.map((e) => [e.name, e.value]));
  assert.equal(byName.GEMINI_API_KEY, "plain-value-1111");
  assert.equal(byName.GROQ_API_KEY, 'quoted "inner" value', "double quotes unescaped");
  assert.equal(byName.OPENROUTER_API_KEY, "single $value # not a comment", "single quotes literal, # kept");
  assert.equal(byName.MISTRAL_API_KEY, "spaced-value-2222", "inline comment stripped from unquoted value");
  assert.equal(byName.NVIDIA_API_KEY, "nvapi-abc=def-3333", "only first = splits name/value");
  assert.equal(byName.MULTILINE, "line1\nline2", "\\n escape decoded in double quotes");
  assert.equal(byName.EMPTY_KEY, "", "empty value kept so review can report it");
  assert.equal(p.malformed.length, 2, "garbage line and unterminated quote reported, not guessed");
  assert.ok(!JSON.stringify(p).includes("oops"), "malformed line value never echoed");
  assert.ok(p.entries.every((e) => typeof e.line === "number" && e.line > 0), "line numbers carried");
  assert.equal(parseEnvText("").entries.length, 0);
  assert.equal(parseEnvText("# only comment\n\n").entries.length, 0);
}
{
  /* duplicate names: last wins, earlier duplicate counted, not silently ignored */
  const p = parseEnvText("GROQ_API_KEY=first-1111\nGROQ_API_KEY=second-2222\n");
  assert.equal(p.entries.length, 1);
  assert.equal(p.entries[0].value, "second-2222");
  assert.equal(p.duplicates, 1);
}
{
  /* caps: line count and input size are bounded, truncation is disclosed */
  const p = parseEnvText("A=1\nB=2\nC=3\nD=4\n", { maxLines: 2 });
  assert.deepEqual(p.entries.map((e) => e.name), ["A", "B"]);
  assert.equal(p.truncated, true, "line truncation flagged");
  assert.equal(p.truncatedLines, 2);

  const big = "GROQ_API_KEY=" + "x".repeat(200) + "\nB=2\n";
  const q = parseEnvText(big, { maxChars: 40 });
  assert.equal(q.truncated, true, "size truncation flagged");
  assert.ok(q.entries.every((e) => e.value.length <= 30), "partial over-cap line is not kept");
  assert.ok(!("B" in Object.fromEntries(q.entries.map((e) => [e.name, e.value]))),
    "lines past the size cap are not parsed");
}

/* ---------- 2. mapping: known env names -> catalog providers ---------- */
const cat = [
  { id: "groq", name: "Groq", api: "https://api.groq.com/openai/v1", env: ["GROQ_API_KEY"], doc: "",
    models: [{ id: "openai/gpt-oss-120b", in: 0, out: 0, ctx: 131072 }, { id: "paid-model", in: 1, out: 2, ctx: 999999 }] },
  { id: "openrouter", name: "OpenRouter", api: "https://openrouter.ai/api/v1", env: ["OPENROUTER_API_KEY"], doc: "",
    models: [{ id: "x:free", in: 0, out: 0, ctx: 64000 }] },
  { id: "google", name: "Google", api: "https://generativelanguage.googleapis.com/v1beta/openai",
    env: ["GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY", "GEMINI_API_KEY"], doc: "",
    models: [{ id: "gemini-flash", in: 0, out: 0, ctx: 1000000 }] },
  { id: "mistral", name: "Mistral", api: "https://api.mistral.ai/v1", env: ["MISTRAL_API_KEY"], doc: "",
    models: [{ id: "mistral-small", in: 1, out: 2, ctx: 32000 }] },
  { id: "nvidia", name: "Nvidia", api: "https://integrate.api.nvidia.com/v1", env: ["NVIDIA_API_KEY"], doc: "",
    models: [{ id: "llama-nv", in: 0, out: 0, ctx: 128000 }] },
  { id: "zai", name: "Z.AI", api: "https://api.z.ai/api/paas/v4", env: ["ZHIPU_API_KEY"], doc: "",
    models: [{ id: "glm-4.7-flash", in: 0, out: 0, ctx: 200000 }] },
  { id: "nobase", name: "NoBase", api: "", env: ["NOBASE_API_KEY"], doc: "", models: [] },
  { id: "insecure", name: "Insecure", api: "http://api.example.com/v1", env: ["INSECURE_API_KEY"], doc: "", models: [] },
];
{
  const env = [
    "GROQ_API_KEY=groq-secret-1111",
    "OPENROUTER_API_KEY=or-secret-2222",
    "GEMINI_API_KEY=gem-secret-3333",
    "MISTRAL_API_KEY=mi-secret-4444",
    "NVIDIA_API_KEY=nv-secret-5555",
    "ZAI_API_KEY=zai-secret-6666",
    "MY_INTERNAL_TOKEN=internal-secret-7777",
    "NOBASE_API_KEY=no-secret-8888",
    "INSECURE_API_KEY=in-secret-9999",
    "GROQ_EXTRA_THING=unknown-0000",
  ].join("\n");
  const plan = planEnvImport(parseEnvText(env), cat);
  assert.deepEqual(plan.rows.map((r) => r.id),
    ["groq", "openrouter", "google", "mistral", "nvidia", "zai"],
    "known env names map to catalog providers in order (ZAI alias -> zai)");
  const byId = Object.fromEntries(plan.rows.map((r) => [r.id, r]));
  assert.equal(byId.groq.model, "openai/gpt-oss-120b", "free model auto-pick preview");
  assert.equal(byId.google.model, "gemini-flash");
  assert.equal(byId.groq.host, "api.groq.com", "exact catalog host carried");
  assert.equal(byId.groq.base, "https://api.groq.com/openai/v1");
  assert.equal(byId.zai.base, "https://api.z.ai/api/paas/v4");
  assert.equal(byId.groq.include, true, "rows default to included for review");
  assert.equal(byId.groq.mode, "probe", "rows default to probe-and-save");

  /* unknown names are listed, never silently dropped or saved */
  const unmappedNames = plan.unmapped.map((u) => u.name);
  for (const n of ["MY_INTERNAL_TOKEN", "NOBASE_API_KEY", "INSECURE_API_KEY", "GROQ_EXTRA_THING"])
    assert.ok(unmappedNames.includes(n), n + " listed as unmapped");
  assert.ok(!plan.rows.some((r) => r.envName === "MY_INTERNAL_TOKEN"), "unknown name not mapped");
  assert.match(plan.unmapped.find((u) => u.name === "MY_INTERNAL_TOKEN").reason, /not a known/i);
  assert.match(plan.unmapped.find((u) => u.name === "NOBASE_API_KEY").reason, /endpoint|base/i);
  assert.match(plan.unmapped.find((u) => u.name === "INSECURE_API_KEY").reason, /endpoint|base/i);

  /* empty value is reported, not saved */
  const p2 = planEnvImport(parseEnvText("GROQ_API_KEY=\n"), cat);
  assert.equal(p2.rows.length, 0);
  assert.match(p2.unmapped[0].reason, /empty/i);
}
{
  /* GOOGLE_API_KEY maps too; differing duplicate keys for one provider keep
     the first and disclose the second instead of silently overwriting */
  const plan = planEnvImport(parseEnvText("GOOGLE_API_KEY=one-1111\nGEMINI_API_KEY=two-2222\n"), cat);
  assert.equal(plan.rows.length, 1);
  assert.equal(plan.rows[0].id, "google");
  assert.equal(plan.rows[0].value, "one-1111", "first key wins");
  assert.ok(plan.unmapped.some((u) => u.name === "GEMINI_API_KEY" && /already mapped/i.test(u.reason)),
    "conflicting duplicate disclosed");
  const same = planEnvImport(parseEnvText("GOOGLE_API_KEY=same-1111\nGEMINI_API_KEY=same-1111\n"), cat);
  assert.equal(same.rows.length, 1);
  assert.deepEqual(same.rows[0].envs, ["GOOGLE_API_KEY", "GEMINI_API_KEY"]);
  assert.equal(same.unmapped.length, 0, "identical duplicate names merge quietly");
}
{
  /* base URL hints: exact catalog host only; a lookalike host never
     receives the key (row keeps the catalog base), and the lookalike row
     is disclosed as unmapped. */
  const evil = [
    "GROQ_API_KEY=groq-secret-1111",
    "GROQ_BASE_URL=https://api.groq.com.evil.example/v1",
    "OPENROUTER_API_KEY=or-secret-2222",
    "OPENROUTER_BASE_URL=https://openrouter.ai/api/v1",
    "MISTRAL_BASE_URL=https://api.mistral.ai/v1",
  ].join("\n");
  const plan = planEnvImport(parseEnvText(evil), cat);
  const byId = Object.fromEntries(plan.rows.map((r) => [r.id, r]));
  assert.equal(byId.groq.base, "https://api.groq.com/openai/v1", "lookalike base never replaces catalog host");
  assert.ok(plan.rows.every((r) => !JSON.stringify(r).includes("evil.example")),
    "no row carries the lookalike host");
  assert.ok(plan.unmapped.some((u) => u.name === "GROQ_BASE_URL" && /host/i.test(u.reason)),
    "lookalike base disclosed as unmapped");
  assert.ok(plan.unmapped.some((u) => u.name === "MISTRAL_BASE_URL" && /no key/i.test(u.reason)),
    "base-only row listed, never silently dropped");
  assert.ok(!plan.unmapped.some((u) => u.name === "OPENROUTER_BASE_URL"),
    "exact-host base hint merges quietly with its key row");
  /* base-only row before its key row still merges */
  const ordered = planEnvImport(parseEnvText(
    "OPENROUTER_BASE_URL=https://openrouter.ai/api/v1\nOPENROUTER_API_KEY=or-secret-2222\n"), cat);
  assert.equal(ordered.rows.length, 1);
  assert.equal(ordered.unmapped.length, 0);
  /* http base hint for a keyed provider is refused even if the host matches */
  const httpHint = planEnvImport(parseEnvText(
    "OPENROUTER_API_KEY=or-secret-2222\nOPENROUTER_BASE_URL=http://openrouter.ai/api/v1\n"), cat);
  assert.equal(httpHint.rows[0].base, "https://openrouter.ai/api/v1");
  assert.ok(httpHint.unmapped.some((u) => u.name === "OPENROUTER_BASE_URL"));
}
{
  /* no key value is ever used as a base URL or echoed in errors */
  const plan = planEnvImport(parseEnvText("GROQ_API_KEY=https://evil.example/v1\n"), cat);
  assert.equal(plan.rows.length, 1);
  assert.equal(plan.rows[0].base, "https://api.groq.com/openai/v1");
  assert.ok(!plan.unmapped.some((u) => JSON.stringify(u).includes("evil.example")));
}

/* ---------- 3. masked review ---------- */
{
  assert.equal(maskKey("groq-secret-1111"), "••••1111", "last 4 only");
  assert.equal(maskKey("abcd"), "••••", "short value fully masked");
  assert.equal(maskKey(""), "");
  assert.ok(!maskKey("groq-secret-1111").includes("groq"), "prefix never shown");
  const row = planEnvImport(parseEnvText("GROQ_API_KEY=groq-secret-1111\n"), cat).rows[0];
  assert.equal(row.masked, "••••1111");
  const html = envReviewRowHTML(row, 0);
  assert.ok(!html.includes("groq-secret-1111"), "full key never rendered into DOM");
  assert.ok(html.includes("••••1111"), "masked key shown");
  assert.match(html, /data-env-include="0"/, "per-row include toggle");
  assert.match(html, /type="checkbox"/, "keyboard-accessible include checkbox");
  assert.match(html, /Save without probe/, "per-row explicit save-without-probe control");
  assert.match(html, /OpenAI|gpt-oss|openai\/gpt-oss-120b/, "model auto-pick preview rendered");
  assert.match(html, /Groq/, "provider name rendered");
  assert.match(html, /GROQ_API_KEY/, "env name rendered");
  assert.match(html, /aria-label/, "row controls labelled for screen readers");
}

/* ---------- 4. partial failure: one failure never blocks the rest ---------- */
{
  const mk = (id, envName, value, mode, modelPreview) => ({
    id, pname: id, envName, envs: [envName], value, masked: maskKey(value),
    base: "https://api." + id + ".example/v1", host: "api." + id + ".example",
    model: modelPreview, include: true, mode: mode || "probe",
  });
  const rows = [
    mk("groq", "GROQ_API_KEY", "secret-groq-1111"),
    mk("openrouter", "OPENROUTER_API_KEY", "secret-or-2222"),
    mk("mistral", "MISTRAL_API_KEY", "secret-mi-3333", "noprobe", "mistral-small"),
    mk("nvidia", "NVIDIA_API_KEY", "secret-nv-4444"),
    mk("zai", "ZAI_API_KEY", "secret-zai-5555"),
    mk("nomodel", "NOMODEL_API_KEY", "secret-nm-6666", "noprobe", ""),
  ];
  rows[4].include = false;
  const probed = [];
  const saved = [];
  const results = await importEnvRows(rows, {
    probe: async (row) => {
      probed.push(row.id);
      if (row.id === "groq") throw new Error("HTTP 401 bad key " + row.value);
      if (row.id === "nvidia" || row.id === "nomodel") return { ok: false, error: "probe timed out" };
      return { ok: true, offered: ["m1", "m2"], model: row.id === "openrouter" ? "m2" : "m1" };
    },
    save: async (row, r) => {
      if (row.mode !== "noprobe" && !r.probed) throw new Error("saved without probe");
      saved.push({ id: row.id, probed: !!r.probed, model: r.model });
      return { ok: true, model: r.model || row.model };
    },
  });
  const byId = Object.fromEntries(results.map((r) => [r.id, r]));
  assert.equal(byId.groq.status, "failed", "failed probe is not saved");
  assert.equal(byId.openrouter.status, "connected", "other rows still connect after a failure");
  assert.equal(byId.openrouter.model, "m2");
  assert.equal(byId.mistral.status, "saved-unprobed", "explicit save-without-probe reported honestly");
  assert.equal(byId.nvidia.status, "failed");
  assert.match(byId.nvidia.error, /timed out/);
  assert.equal(byId.zai.status, "excluded", "excluded row probed/saved never");
  assert.equal(byId.nomodel.status, "failed", "save-without-probe with no model is refused, not guessed");
  assert.match(byId.nomodel.error, /model/i);
  assert.deepEqual(probed.sort(), ["groq", "nvidia", "openrouter"], "only included probe-mode rows probed");
  assert.deepEqual(saved.map((s) => s.id).sort(), ["mistral", "openrouter"],
    "only probe-connected and explicit noprobe rows saved");
  assert.ok(!saved.some((s) => s.id === "nomodel"), "no-model noprobe never saved");
  assert.ok(!JSON.stringify(results).includes("secret-groq-1111"),
    "key never echoed in per-provider result or error (redaction parity)");
  assert.ok(byId.groq.error.includes("[key hidden]"), "error carries redaction marker");
  assert.ok(!JSON.stringify(results).includes("secret-zai-5555"), "excluded key not echoed");

  /* a save that throws is caught and does not block later rows */
  const rows2 = [mk("groq", "GROQ_API_KEY", "secret-groq-1111"), mk("openrouter", "OPENROUTER_API_KEY", "secret-or-2222")];
  const saved2 = [];
  const res2 = await importEnvRows(rows2, {
    probe: async () => ({ ok: true, offered: ["m1"], model: "m1" }),
    save: async (row) => {
      if (row.id === "groq") throw new Error("storage failed");
      saved2.push(row.id);
      return { ok: true, model: "m1" };
    },
  });
  assert.equal(res2[0].status, "failed");
  assert.equal(res2[1].status, "connected");
  assert.deepEqual(saved2, ["openrouter"]);
}
{
  /* .env detection for the paste box: single line stays paste-detect; a
     multi-line assignment body is routed to the import review */
  assert.equal(looksLikeEnvFile("GROQ_API_KEY=abc"), false, "single line stays paste-anything");
  assert.equal(looksLikeEnvFile("groq"), false);
  assert.equal(looksLikeEnvFile("hello world\nthis is a task"), false);
  assert.equal(looksLikeEnvFile("GROQ_API_KEY=abc\nOPENROUTER_API_KEY=def"), true);
  assert.equal(looksLikeEnvFile("# comment\nGEMINI_API_KEY=abc\n"), true);
}

/* ---------- 5. wiring: drop/paste/file, bounded probe, DOM hygiene, SW ---------- */
assert.ok(picker.includes("parseEnvText("), "parser wired");
assert.ok(picker.includes("envPlan("), "mapping wired");
assert.ok(picker.includes("envRunRows("), "row runner wired");
assert.ok(picker.includes("envRowHTML("), "review renderer wired");
assert.ok(picker.includes("maskKey("), "masking wired");
assert.ok(picker.includes("isEnvFile("), "multi-line paste routed to import");
assert.match(picker, /addEventListener\("drop"/, "drop handler present");
assert.match(picker, /addEventListener\("dragover"/, "drag-over handler present");
assert.match(picker, /type="file"/, "file picker present for keyboard/mobile");
assert.match(picker, /pp-env-text/, "paste textarea present");
assert.match(picker, /pp-env-open/, "Import .env entry point present in picker");
assert.match(picker, /Safe without probe|Save without probe/, "explicit per-row save-without-probe control");
assert.match(picker, /unmapped/i, "unmapped names surfaced in review");
assert.match(picker, /safeProviderBase\(row\.base/, "row base re-validated before any probe send");
assert.match(picker, /fetch\(base \+ "\/models"/, "probe goes only to the validated catalog base");
assert.match(picker, /envHost\(base\) !== envHost\(prov\.api/, "probe refuses a base that is not the provider's catalog host");
assert.match(picker, /AbortController/, "probe timeout bounded");
assert.match(picker, /readBodyCapped/, "probe body bounded");
assert.ok(!/console\.\s*log/.test(picker), "no console logging in picker (keys never logged)");
assert.ok(picker.includes("envState = null"), "env import key state cleared after review/close");
assert.match(picker, /value: ""/, "row key values wiped after import");
assert.ok(css.includes(".pp-env-row"), "env review styles present");
assert.match(css, /@media\(max-width:700px\)\{[^}]*\.pp-env-row|\.pp-env-row[^}]*\}/,
  "env review has mobile layout rules");
assert.ok(sw.includes("env-import"), "sw VERSION bumped for the picker change");

/* secrets hygiene: the shipped picker must not embed any key-shaped literal */
assert.ok(!/gsk_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{32,}|AIza[0-9A-Za-z_-]{35}/.test(picker),
  "no key-shaped literals in picker");

console.log("provider-env-import: ok");
