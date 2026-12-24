// Deliverable generators: run output / structured content -> real files
// (brief/doc/deck/sheet/site/pdf) with a receipt record.
//
// Parity slice (docs/COMPETITOR-PARITY.md: deliverable studio). Files land in
// <workspace>/deliverables/, the index in <workspace>/.winkit/deliverables.json.
// Every create reopen-parses the generated file (docs.mjs) before claiming
// verified; a failed generation writes no receipt — never a fabricated
// deliverable. Site HTML escapes all interpolated text (no script injection
// from run output).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { buildDocx, buildPdf, buildPptx, buildXlsx, parseDocument } from "../tools/docs.mjs";

export class DeliverableError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export const DELIVERABLE_KINDS = Object.freeze({
  brief: { ext: "md", mime: "text/markdown; charset=utf-8" },
  doc: { ext: "docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  deck: { ext: "pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
  sheet: { ext: "xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  site: { ext: "html", mime: "text/html; charset=utf-8" },
  pdf: { ext: "pdf", mime: "application/pdf" },
});

const CONTENT_MAX = 200_000;
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const slug = (s) => String(s || "deliverable").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "deliverable";

/** Final run text from journal frames: result frame, else last assistant text. */
export function runOutputText(frames) {
  if (!Array.isArray(frames)) return "";
  let lastAssistant = "";
  for (const f of frames) {
    if (!f || typeof f !== "object") continue;
    if (f.type === "result" && typeof f.result === "string" && f.result.trim()) return f.result;
    if (f.type === "assistant" && f.message && Array.isArray(f.message.content)) {
      const text = f.message.content.filter((b) => b && b.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n").trim();
      if (text) lastAssistant = text;
    }
  }
  return lastAssistant;
}

function normalizeSections(input) {
  if (!Array.isArray(input.sections)) return null;
  const sections = input.sections.slice(0, 100).map((s) => ({
    heading: String((s && s.heading) || "").slice(0, 200),
    body: String((s && s.body) || "").slice(0, CONTENT_MAX),
  })).filter((s) => s.heading || s.body);
  return sections.length ? sections : null;
}

export class DeliverableStore {
  constructor(workDir) {
    this.workDir = workDir;
    this.dir = path.join(workDir, "deliverables");
    this.indexFile = path.join(workDir, ".winkit", "deliverables.json");
    this.items = [];
    let raw = null;
    try { raw = fs.readFileSync(this.indexFile, "utf8"); } catch (e) { if (e.code !== "ENOENT") throw e; }
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.items)) throw new DeliverableError("invalid deliverables index; refusing overwrite", 500);
      this.items = parsed.items;
    }
  }

  saveIndex() {
    fs.mkdirSync(path.dirname(this.indexFile), { recursive: true });
    const tmp = this.indexFile + "." + process.pid + ".tmp";
    const fd = fs.openSync(tmp, "w", 0o600);
    try { fs.writeFileSync(fd, JSON.stringify({ version: 1, items: this.items })); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(tmp, this.indexFile);
  }

  list() {
    return [...this.items].reverse().map((d) => ({ ...d, downloadUrl: "/deliverables/" + d.id + "/download" }));
  }

  get(id) {
    const d = this.items.find((x) => x.id === id);
    return d ? { ...d, downloadUrl: "/deliverables/" + d.id + "/download" } : null;
  }

  filePath(d) {
    // fileName is store-generated (id-slug.ext); refuse anything else.
    if (!/^dv-[0-9a-f]{16}-[a-z0-9-]+\.[a-z]{2,4}$/.test(d.fileName)) throw new DeliverableError("invalid deliverable file", 500);
    return path.join(this.dir, d.fileName);
  }

  create(input = {}) {
    const kind = String(input.kind || "");
    const spec = DELIVERABLE_KINDS[kind];
    if (!spec) throw new DeliverableError("kind must be one of " + Object.keys(DELIVERABLE_KINDS).join(", "));
    const title = String(input.title || "").trim().slice(0, 200);
    if (!title) throw new DeliverableError("title is required");
    const sections = normalizeSections(input);
    const content = typeof input.content === "string" ? input.content.slice(0, CONTENT_MAX) : "";
    let rows = null;
    if (input.rows !== undefined && input.rows !== null) {
      if (!Array.isArray(input.rows) || input.rows.some((r) => !Array.isArray(r))) throw new DeliverableError("rows must be an array of arrays");
      rows = input.rows.slice(0, 5000).map((r) => r.slice(0, 64).map((c) => String(c ?? "").slice(0, 2000)));
    }
    if (!content && !sections && !rows) throw new DeliverableError("content, sections, or rows is required");
    if (kind === "sheet" && !rows) {
      rows = (content || (sections || []).map((s) => s.heading + "," + s.body).join("\n")).split(/\n/).filter(Boolean).map((l) => l.split(","));
      if (!rows.length) throw new DeliverableError("sheet needs rows or CSV-like content");
    }
    const md = "# " + title + "\n\n" + (sections
      ? sections.map((s) => "## " + s.heading + "\n\n" + s.body).join("\n\n")
      : content) + "\n";
    let buf;
    if (kind === "brief") buf = Buffer.from(md, "utf8");
    else if (kind === "pdf") buf = buildPdf(title + "\n\n" + (sections ? sections.map((s) => s.heading + "\n" + s.body).join("\n\n") : content));
    else if (kind === "doc") buf = buildDocx([title, ...(sections ? sections.flatMap((s) => [s.heading, s.body]) : content.split(/\n/))]);
    else if (kind === "deck") buf = buildPptx([title, ...(sections ? sections.map((s) => s.heading + "\n" + s.body) : content.split(/\n\n+/))].slice(0, 100));
    else if (kind === "sheet") buf = buildXlsx(rows);
    else buf = Buffer.from(
      "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">" +
      "<title>" + esc(title) + "</title></head><body><main><h1>" + esc(title) + "</h1>" +
      (sections
        ? sections.map((s) => "<section><h2>" + esc(s.heading) + "</h2><p>" + esc(s.body).replace(/\n/g, "<br>") + "</p></section>").join("")
        : "<p>" + esc(content).replace(/\n/g, "<br>") + "</p>") +
      "</main></body></html>\n", "utf8");

    const id = "dv-" + crypto.randomBytes(8).toString("hex");
    const fileName = id + "-" + slug(title) + "." + spec.ext;
    fs.mkdirSync(this.dir, { recursive: true });
    const dest = path.join(this.dir, fileName);
    const tmp = dest + "." + process.pid + ".tmp";
    const fd = fs.openSync(tmp, "wx", 0o644);
    try { fs.writeFileSync(fd, buf); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, dest);
    // Reopen-verify before any receipt exists.
    let verified = false;
    try {
      const reopened = fs.readFileSync(dest);
      if (kind === "brief" || kind === "site") verified = reopened.length === buf.length && reopened.includes(Buffer.from(kind === "site" ? esc(title) : title));
      else { const parsed = parseDocument(reopened, fileName); verified = parsed.pages >= 1 && typeof parsed.text === "string"; }
    } catch { verified = false; }
    if (!verified) {
      try { fs.unlinkSync(dest); } catch { /* already gone */ }
      throw new DeliverableError("generated deliverable failed reopen verification; no receipt written", 500);
    }
    const receipt = {
      id, kind, title, fileName, mime: spec.mime, bytes: buf.length,
      sha256: crypto.createHash("sha256").update(buf).digest("hex"),
      runId: typeof input.runId === "string" && input.runId ? input.runId.slice(0, 128) : null,
      verified: true, createdAt: new Date().toISOString(),
    };
    this.items.push(receipt);
    this.saveIndex();
    return { ...receipt, downloadUrl: "/deliverables/" + id + "/download" };
  }
}
