/**
 * Docs tools: parse PDF / DOCX / XLSX / PPTX / CSV into structured text with
 * provenance, transform to markdown, and generate deliverables that reopen.
 * Office files are ZIP+XML; PDF text is taken from literal strings in content
 * streams. Paths are workspace-jailed. No network.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { jailPath } from "./coding.mjs";
import { writeFileAtomicSync } from "../core/atomic-files.mjs";

const MAX_BYTES = 16 * 1024 * 1024;
// Decompressed budget for untrusted documents (estimate: real office XML
// parts are far smaller; the compressed file is already capped above, so
// this only stops expansion bombs, ~1000x measured on a 98 KB fixture).
const MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 4096;
const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

function readJailed(root, rel) {
  const p = jailPath(root, rel);
  const st = fs.statSync(p);
  if (!st.isFile()) throw new Error("not a file: " + rel);
  if (st.size > MAX_BYTES) throw new Error("file exceeds " + MAX_BYTES + " bytes");
  return { path: p, buf: fs.readFileSync(p), rel };
}

/** Minimal ZIP reader: stored + deflate, decompressed size bounded. */
export function unzip(buf) {
  const files = new Map();
  let i = 0;
  let total = 0;
  while (i + 30 <= buf.length) {
    if (buf.readUInt32LE(i) !== 0x04034b50) break;
    if (files.size >= MAX_ZIP_ENTRIES) throw new Error(`zip has too many entries (>${MAX_ZIP_ENTRIES})`);
    const method = buf.readUInt16LE(i + 8);
    const comp = buf.readUInt32LE(i + 18);
    const uncomp = buf.readUInt32LE(i + 22);
    const nameLen = buf.readUInt16LE(i + 26);
    const extraLen = buf.readUInt16LE(i + 28);
    const name = buf.subarray(i + 30, i + 30 + nameLen).toString("utf8");
    const start = i + 30 + nameLen + extraLen;
    if (start > buf.length || comp > buf.length - start) throw new Error("truncated zip entry " + name);
    if (files.has(name)) throw new Error("duplicate zip entry " + name);
    // Declared size is a cheap pre-check; the inflate cap below is the
    // real bound (headers can lie), sized to the remaining budget so a
    // bomb is refused during inflation, not after allocating it whole.
    const remaining = MAX_DECOMPRESSED_BYTES - total;
    if (uncomp > remaining) throw new Error(`zip entry ${name} decompressed size exceeds ${MAX_DECOMPRESSED_BYTES} bytes`);
    const data = buf.subarray(start, start + comp);
    let out;
    if (method === 0) {
      if (data.length > remaining) throw new Error(`zip entry ${name} decompressed size exceeds ${MAX_DECOMPRESSED_BYTES} bytes`);
      out = Buffer.from(data);
    } else if (method === 8) {
      try {
        out = zlib.inflateRawSync(data, { maxOutputLength: remaining });
      } catch (e) {
        if (e?.code === "ERR_BUFFER_TOO_LARGE") throw new Error(`zip entry ${name} decompressed size exceeds ${MAX_DECOMPRESSED_BYTES} bytes`);
        throw e;
      }
    } else throw new Error("unsupported zip method " + method + " in " + name);
    total += out.length;
    files.set(name, out);
    i = start + comp;
  }
  if (!files.size) throw new Error("not a zip archive");
  return files;
}

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

/** Minimal ZIP writer (deflate). */
export function zip(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content), "utf8");
    const compressed = zlib.deflateRawSync(data);
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    const localFull = Buffer.concat([local, nameBuf, compressed]);
    locals.push(localFull);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, nameBuf]));
    offset += localFull.length;
  }
  const centralDir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDir.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralDir, end]);
}

function xmlTexts(xml, tag) {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "g");
  const out = [];
  let m;
  while ((m = re.exec(xml))) out.push(decodeXml(m[1].replace(/<[^>]+>/g, "")));
  return out;
}

function decodeXml(s) {
  return String(s).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

function encodeXml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function parsePdf(buf) {
  const raw = buf.toString("latin1");
  if (!raw.startsWith("%PDF")) throw new Error("not a PDF");
  const pages = [];
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m, page = 0;
  const all = [];
  while ((m = streamRe.exec(raw))) {
    let body = m[1];
    const dictStart = raw.lastIndexOf("<<", m.index);
    const dict = dictStart >= 0 ? raw.slice(dictStart, m.index) : "";
    if (/\/FlateDecode/.test(dict)) {
      // Same decompressed budget as unzip: an oversized stream is skipped
      // like a corrupt one instead of inflating whole into memory.
      try { body = zlib.inflateSync(Buffer.from(body, "latin1"), { maxOutputLength: MAX_DECOMPRESSED_BYTES }).toString("latin1"); }
      catch { continue; }
    }
    const texts = [];
    const tj = /\((?:\\.|[^\\)])*\)\s*Tj/g;
    let t;
    while ((t = tj.exec(body))) texts.push(unescapePdf(t[0].replace(/\)\s*Tj$/, "").slice(1)));
    const tjArr = /\[(.*?)\]\s*TJ/g;
    while ((t = tjArr.exec(body))) {
      const inner = t[1];
      const parts = [];
      const lit = /\((?:\\.|[^\\)])*\)/g;
      let p;
      while ((p = lit.exec(inner))) parts.push(unescapePdf(p[0].slice(1, -1)));
      if (parts.length) texts.push(parts.join(""));
    }
    if (texts.length) {
      page++;
      pages.push({ page, text: texts.join(" ") });
      all.push(texts.join(" "));
    }
  }
  if (!pages.length) {
    const fallback = [];
    const lit = /\((?:\\.|[^\\)]){2,}\)/g;
    let t;
    while ((t = lit.exec(raw))) fallback.push(unescapePdf(t[0].slice(1, -1)));
    if (fallback.length) pages.push({ page: 1, text: fallback.join(" ") });
  }
  return { kind: "pdf", pages: pages.length, units: pages, text: pages.map((p) => p.text).join("\n\n") };
}

function unescapePdf(s) {
  return s.replace(/\\n/g, "\n").replace(/\\r/g, "\r").replace(/\\t/g, "\t").replace(/\\\(/g, "(").replace(/\\\)/g, ")").replace(/\\\\/g, "\\");
}

export function parseDocx(buf) {
  const files = unzip(buf);
  const xml = files.get("word/document.xml");
  if (!xml) throw new Error("docx missing word/document.xml");
  const paras = xml.toString("utf8").split(/<\/w:p>/).map((chunk) => xmlTexts(chunk, "w:t").join("")).filter((s) => s.trim());
  return { kind: "docx", pages: paras.length, units: paras.map((text, i) => ({ paragraph: i + 1, text })), text: paras.join("\n") };
}

export function parsePptx(buf) {
  const files = unzip(buf);
  const slides = [...files.keys()].filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k)).sort((a, b) => {
    return Number(a.match(/slide(\d+)/)[1]) - Number(b.match(/slide(\d+)/)[1]);
  });
  if (!slides.length) throw new Error("pptx has no slides");
  const units = slides.map((name, i) => ({ slide: i + 1, text: xmlTexts(files.get(name).toString("utf8"), "a:t").join(" ") }));
  return { kind: "pptx", pages: units.length, units, text: units.map((u) => u.text).join("\n\n") };
}

export function parseXlsx(buf) {
  const files = unzip(buf);
  const ssXml = files.get("xl/sharedStrings.xml")?.toString("utf8") || "";
  const strings = [];
  const siRe = /<si[\s\S]*?<\/si>/g;
  let m;
  while ((m = siRe.exec(ssXml))) strings.push(xmlTexts(m[0], "t").join(""));
  const sheets = [...files.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort((a, b) => Number(a.match(/sheet(\d+)/)[1]) - Number(b.match(/sheet(\d+)/)[1]));
  if (!sheets.length) throw new Error("xlsx has no sheets");
  const units = sheets.map((name, idx) => {
    const xml = files.get(name).toString("utf8");
    const rows = [];
    const rowRe = /<row[^>]*>([\s\S]*?)<\/row>/g;
    let r;
    while ((r = rowRe.exec(xml))) {
      const cells = [];
      const cRe = /<c([^>]*)>([\s\S]*?)<\/c>|<c([^>]*)\/>/g;
      let c;
      while ((c = cRe.exec(r[1]))) {
        const attrs = c[1] || c[3] || "";
        const inner = c[2] || "";
        const isShared = /\bt="s"/.test(attrs);
        const v = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        const inline = xmlTexts(inner, "t").join("");
        if (isShared && v != null) cells.push(strings[Number(v)] ?? "");
        else if (inline) cells.push(inline);
        else cells.push(v != null ? decodeXml(v) : "");
      }
      rows.push(cells);
    }
    return { sheet: idx + 1, name, rows, text: rows.map((row) => row.join("\t")).join("\n") };
  });
  return { kind: "xlsx", pages: units.length, units, text: units.map((u) => `# ${u.name}\n${u.text}`).join("\n\n") };
}

export function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", q = false;
  const s = String(text).replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (ch !== "\r") cell += ch;
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  return { kind: "csv", pages: 1, units: [{ sheet: 1, rows, text: rows.map((r) => r.join("\t")).join("\n") }], text: rows.map((r) => r.join("\t")).join("\n"), rows };
}

export function parseDocument(buf, filename) {
  const ext = path.extname(filename).toLowerCase();
  if (ext === ".pdf") return parsePdf(buf);
  if (ext === ".docx") return parseDocx(buf);
  if (ext === ".pptx") return parsePptx(buf);
  if (ext === ".xlsx") return parseXlsx(buf);
  if (ext === ".csv" || ext === ".tsv" || ext === ".txt" || ext === ".md") {
    const text = buf.toString("utf8");
    if (ext === ".csv") return parseCsv(text);
    return { kind: ext.slice(1), pages: 1, units: [{ page: 1, text }], text };
  }
  throw new Error("unsupported document type " + ext);
}

export function toMarkdown(parsed, { source = "" } = {}) {
  const lines = [`# Extracted ${parsed.kind}`, source ? `Source: ${source}` : null, `Units: ${parsed.pages}`, ""].filter((x) => x != null);
  for (const u of parsed.units || []) {
    if (u.rows) {
      lines.push(`## Sheet ${u.sheet}`);
      if (u.rows.length) {
        const width = Math.max(...u.rows.map((r) => r.length));
        const pad = (r) => { const c = r.slice(); while (c.length < width) c.push(""); return c; };
        const head = pad(u.rows[0]);
        lines.push("| " + head.join(" | ") + " |");
        lines.push("| " + head.map(() => "---").join(" | ") + " |");
        for (const r of u.rows.slice(1)) lines.push("| " + pad(r).join(" | ") + " |");
      }
    } else {
      const label = u.page || u.slide || u.paragraph;
      lines.push(`## ${u.slide ? "Slide" : u.paragraph ? "Paragraph" : "Page"} ${label}`);
      lines.push(u.text || "");
    }
    lines.push("");
  }
  return lines.join("\n");
}

export function buildPdf(text) {
  const safe = String(text).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const lines = safe.split(/\n/).slice(0, 60);
  const ops = ["BT", "/F1 12 Tf", "50 760 Td"];
  lines.forEach((ln, i) => { if (i) ops.push("0 -16 Td"); ops.push(`(${ln.slice(0, 90)}) Tj`); });
  ops.push("ET");
  const stream = ops.join("\n");
  const objs = [];
  objs.push("1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n");
  objs.push("2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n");
  objs.push("3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n");
  objs.push(`4 0 obj << /Length ${Buffer.byteLength(stream)} >> stream\n${stream}\nendstream endobj\n`);
  objs.push("5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n");
  let body = "%PDF-1.4\n";
  const offsets = [0];
  for (const o of objs) { offsets.push(Buffer.byteLength(body)); body += o; }
  const xrefPos = Buffer.byteLength(body);
  body += `xref\n0 6\n0000000000 65535 f \n`;
  for (let i = 1; i <= 5; i++) body += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
  body += `trailer << /Size 6 /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

export function buildDocx(paragraphs) {
  const body = paragraphs.map((p) => `<w:p><w:r><w:t>${encodeXml(p)}</w:t></w:r></w:p>`).join("");
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
  return zip([
    ["[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`],
    ["_rels/.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`],
    ["word/document.xml", document],
  ]);
}

export function buildPptx(slides) {
  const entries = [
    ["[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>${slides.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join("")}</Types>`],
    ["ppt/presentation.xml", `<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">${slides.map((_, i) => `<p:sldIdLst><p:sldId id="${256 + i}"/></p:sldIdLst>`).join("")}</p:presentation>`],
  ];
  slides.forEach((text, i) => {
    entries.push([`ppt/slides/slide${i + 1}.xml`, `<?xml version="1.0"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${encodeXml(text)}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`]);
  });
  return zip(entries);
}

export function buildXlsx(rows) {
  const strings = [];
  const indexOf = (v) => { const s = String(v ?? ""); let i = strings.indexOf(s); if (i < 0) { i = strings.length; strings.push(s); } return i; };
  const sheetRows = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((c, ci) => `<c r="${colName(ci)}${ri + 1}" t="s"><v>${indexOf(c)}</v></c>`).join("")}</row>`).join("");
  const ss = `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${strings.map((s) => `<si><t>${encodeXml(s)}</t></si>`).join("")}</sst>`;
  const sheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`;
  return zip([
    ["[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`],
    ["xl/workbook.xml", `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/></sheets></workbook>`],
    ["xl/worksheets/sheet1.xml", sheet],
    ["xl/sharedStrings.xml", ss],
  ]);
}

function colName(i) {
  let n = i + 1, s = "";
  while (n) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

export function extractDoc(root, { file, format = "markdown" } = {}) {
  const { buf, rel } = readJailed(root, file);
  const parsed = parseDocument(buf, rel);
  const markdown = toMarkdown(parsed, { source: rel });
  return {
    file: rel, kind: parsed.kind, pages: parsed.pages, sha256: sha256(buf),
    text: parsed.text, markdown: format === "json" ? undefined : markdown,
    units: parsed.units, provenance: { file: rel, bytes: buf.length, sha256: sha256(buf) },
  };
}

export function generateDoc(root, { file, kind = null, content = "", rows = null, slides = null } = {}) {
  const dest = jailPath(root, file);
  const ext = (kind || path.extname(file).slice(1) || "md").toLowerCase();
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  let buf;
  if (ext === "pdf") buf = buildPdf(content);
  else if (ext === "docx") buf = buildDocx(Array.isArray(content) ? content : String(content).split(/\n/));
  else if (ext === "pptx") buf = buildPptx(slides || String(content).split(/\n\n+/));
  else if (ext === "xlsx") buf = buildXlsx(rows || String(content).split(/\n/).map((l) => l.split(",")));
  else if (ext === "csv") buf = Buffer.from((rows || []).map((r) => r.map(csvEscape).join(",")).join("\n") + "\n", "utf8");
  else buf = Buffer.from(String(content), "utf8");
  // Exclusive-create random temp: a planted "<dest>.tmp-winkit" symlink
  // must not redirect this jailed write outside the workspace.
  writeFileAtomicSync(dest, buf, { mode: 0o644 });
  const reopened = parseDocument(fs.readFileSync(dest), dest);
  const verified = reopened.pages >= 1 && typeof reopened.text === "string";
  if (!verified) throw new Error("generated document failed reopen parse");
  return { file, kind: reopened.kind, bytes: buf.length, sha256: sha256(buf), pages: reopened.pages, verified };
}

function csvEscape(v) {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function docsTools(root) {
  return [
    {
      id: "docs.extract", category: "docs", status: "implemented", version: "1.0.0",
      description: "Extract text/tables from PDF, DOCX, XLSX, PPTX, CSV into structured markdown with provenance.",
      permissions: ["fs:read"], costCredits: 1, latencyP50Ms: 40, latencyP95Ms: 800, reliability: 0.92,
      verification: "page/sheet counts",
      input: { type: "object", required: ["file"], properties: { file: { type: "string" }, format: { type: "string", enum: ["markdown", "json"] } } },
      output: { type: "object", required: ["kind", "pages", "text", "sha256"] },
      handler: (input) => extractDoc(root, input),
    },
    {
      id: "docs.generate", category: "docs", status: "implemented", version: "1.0.0",
      description: "Generate PDF/DOCX/XLSX/PPTX/CSV/markdown deliverables and reopen-parse to verify.",
      permissions: ["fs:write", "fs:read"], costCredits: 1, latencyP50Ms: 40, latencyP95Ms: 800, reliability: 0.92,
      verification: "file exists + reopen parse",
      input: { type: "object", required: ["file"], properties: { file: { type: "string" }, kind: { type: "string" }, content: { type: "string" }, rows: { type: "array" }, slides: { type: "array" } } },
      output: { type: "object", required: ["file", "bytes", "sha256", "verified"] },
      handler: (input) => generateDoc(root, input),
    },
  ];
}
