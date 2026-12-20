/**
 * Full custom tool catalog. Implemented tools ship handlers in this package;
 * adapter tools name the existing Winkit subsystem that executes them;
 * planned tools are honest placeholders that refuse invocation.
 * Audit basis (2026-12-19): capability-store, tool-risk, web-tools (Brave +
 * SSRF fetch), context-os-tools, computer broker/executor, journal, recurring.
 */
import { codingTools } from "./coding.mjs";
import { searchTools, verifyCitations } from "./search.mjs";
import { computerTools } from "./computer.mjs";

const base = (id, category, description, permissions, extra = {}) => ({
  id, category, description, permissions, version: "1.0.0",
  status: extra.status || "adapter", adapter: extra.adapter || null,
  costCredits: extra.costCredits ?? 1, latencyP50Ms: extra.latencyP50Ms ?? 500,
  latencyP95Ms: extra.latencyP95Ms ?? 5000, reliability: extra.reliability ?? 0.9,
  verification: extra.verification || "outcome ledger + verifier",
  input: extra.input || { type: "object", properties: {} },
  output: extra.output || { type: "object" },
  ...(extra.egressHosts ? { egressHosts: extra.egressHosts } : {}),
  ...(extra.handler ? { handler: extra.handler } : {}),
});

/** Catalog ids whose status is planned — Brain dispatch must refuse these. */
export function plannedToolIds(catalog = builtinCatalog()) {
  return catalog.filter((t) => t.status === "planned").map((t) => t.id);
}

export function builtinCatalog({ root = process.cwd(), searchSources = {} } = {}) {
  return [
    ...codingTools(root), ...searchTools({ sources: searchSources }), ...computerTools(),
    // coding (adapter: host runner / git)
    base("code.test", "coding", "Run the repo test suite in sandbox and return pass/fail counts with failing test names.", ["exec", "fs:read"], { adapter: "daemon/computer executor", verification: "exit code + test counts", latencyP50Ms: 5000, latencyP95Ms: 120000 }),
    base("code.git", "coding", "Git status/diff/branch/commit/PR operations; destructive git requires approval gate.", ["exec", "fs:write"], { adapter: "host git", verification: "git status after op" }),
    base("code.lint_typecheck", "coding", "Run lint and typecheck gates and return structured diagnostics.", ["exec", "fs:read"], { adapter: "daemon/computer executor", verification: "exit codes" }),
    // computer / browser
    base("computer.screenshot", "computer", "Capture screenshot of the agent computer session for grounding and trajectory display.", ["computer"], { adapter: "daemon/computer broker", verification: "image hash + dimensions" }),
    base("computer.act", "computer", "Click/type/key/scroll on the agent computer, then verify by state diff before reporting success.", ["computer"], { adapter: "daemon/computer executor", verification: "computer.verify_action diff" }),
    base("browser.navigate", "browser", "Navigate the agent browser, extract readable text and element list for grounding.", ["net:read", "computer"], { adapter: "computer session browser", verification: "URL + title + element count" }),
    base("browser.fetch", "browser", "SSRF-safe fetch of a public URL reduced to readable text with redirect re-validation.", ["net:read"], { adapter: "shared/web-tools", verification: "content-type + byte caps", reliability: 0.95 }),
    // files / docs / data
    base("files.read_write", "files", "Read/write workspace files inside the jailed root with atomic writes.", ["fs:read", "fs:write"], { adapter: "daemon workspace", verification: "byte counts + hash" }),
    base("docs.extract", "docs", "Extract text/tables from PDF, DOCX, XLSX, PPTX into structured markdown with provenance.", ["fs:read"], { status: "planned", verification: "page/sheet counts" }),
    base("docs.generate", "docs", "Generate PDF/DOCX/XLSX/PPTX deliverables from structured content.", ["fs:write"], { status: "planned", verification: "file exists + reopen parse" }),
    base("data.query", "data", "Query CSV/JSON/SQLite/Postgres read-only with row caps and schema introspection.", ["fs:read"], { status: "planned", verification: "row count + schema" }),
    base("data.chart", "data", "Render charts from tabular data with labeled axes and source note.", ["fs:write"], { status: "planned", verification: "image dimensions" }),
    // terminal / media
    base("terminal.sandbox", "terminal", "Run commands in the hardened computer container: egress allowlist, disk quota, timeout, journaled.", ["exec"], { adapter: "daemon/computer executor", verification: "exit code + output caps", reliability: 0.93 }),
    base("media.image", "media", "Generate or edit images; result stored as workspace artifact with provenance.", ["net:write", "fs:write"], { status: "planned", verification: "artifact hash" }),
    base("media.transcribe", "media", "Transcribe audio/video in bounded chunks with timestamps, resumable.", ["fs:read"], { status: "planned", verification: "duration coverage" }),
    // comms / calendar / scheduling / monitoring
    base("comms.email", "comms", "Search/read/draft email; sending is external-send and approval-gated.", ["credentials", "external-send"], { status: "planned", verification: "message id on send" }),
    base("comms.message", "comms", "Message people on connected channels; approval-gated, thread-preserving.", ["credentials", "external-send"], { status: "planned", verification: "delivery receipt" }),
    base("calendar.manage", "calendar", "Read calendars, find free times across timezones, create/change events with guest notice.", ["credentials"], { status: "planned", verification: "event id + readback" }),
    base("schedule.recurring", "scheduling", "Create recurring/deadline runs with DST handling, webhook/email notify on completion.", ["schedule"], { adapter: "daemon/runs recurring-pump", verification: "next-run timestamp", reliability: 0.94 }),
    base("monitor.watch", "monitoring", "Watch a URL/metric/price on a schedule and alert only on material change.", ["schedule", "net:read"], { adapter: "daemon/runs recurring + notify", verification: "change diff vs last snapshot" }),
    // memory / verification
    base("memory.context", "memory", "Page context in/out of Context OS: protected constraints, value-density eviction, provenance.", ["memory:read", "memory:write"], { adapter: "daemon/runs context-os-tools", verification: "page ids + refault telemetry", reliability: 0.95 }),
    base("verify.outcome", "verification", "Verify completion by hierarchy: deterministic checks, tool confirmation, reconciliation, user, independent model, self-report last.", [], { adapter: "intelligence verifier society (k_eff SPRT)", verification: "VERIFIED/FAILED/UNCERTAIN verdict", reliability: 0.96 }),
    base("verify.citations", "verification", "Check every citation in a draft resolves to a merged search result; dangling citations fail.", [], { status: "implemented", adapter: null, verification: "citation resolution", reliability: 0.99, costCredits: 0, latencyP50Ms: 5, latencyP95Ms: 50,
      input: { type: "object", required: ["draft", "results"], properties: { draft: { type: "string" }, results: { type: "array" } } },
      output: { type: "object", required: ["ok", "dangling"] },
      handler: ({ draft, results }) => verifyCitations(draft, results) }),
  ];
}
