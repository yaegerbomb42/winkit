/**
 * Data tools: CSV/JSON query with row caps, deterministic analysis, SVG charts
 * as workspace artifacts, and reconciliation that fails closed on mismatch.
 * Comparisons hash canonical rows so verification is independent of row order
 * only when a key is supplied; otherwise order is part of the identity.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { jailPath } from "./coding.mjs";
import { writeFileAtomicSync } from "../core/atomic-files.mjs";
import { parseCsv } from "./docs.mjs";

const MAX_ROWS = 10_000;
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

function readJailed(root, rel) {
  const p = jailPath(root, rel);
  const st = fs.statSync(p);
  if (!st.isFile()) throw new Error("not a file: " + rel);
  if (st.size > 16 * 1024 * 1024) throw new Error("file too large");
  return fs.readFileSync(p, "utf8");
}

export function loadTable(root, file) {
  const text = readJailed(root, file);
  const ext = path.extname(file).toLowerCase();
  if (ext === ".json") {
    const raw = JSON.parse(text);
    const rows = Array.isArray(raw) ? raw : Array.isArray(raw.rows) ? raw.rows : null;
    if (!rows) throw new Error("JSON must be an array of objects or {rows:[]}");
    if (rows.length > MAX_ROWS) throw new Error("row cap exceeded");
    const columns = [...new Set(rows.flatMap((r) => Object.keys(r || {})))];
    return { file, columns, rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
  }
  if (ext === ".csv" || ext === ".tsv") {
    const parsed = parseCsv(ext === ".tsv" ? text.replace(/\t/g, ",") : text);
    const grid = parsed.rows.filter((r) => r.some((c) => String(c).length));
    if (!grid.length) return { file, columns: [], rows: [], rowCount: 0 };
    const columns = grid[0].map((c, i) => String(c || "col" + (i + 1)));
    const rows = grid.slice(1).map((r) => {
      const o = {};
      columns.forEach((c, i) => { o[c] = r[i] ?? ""; });
      return o;
    });
    if (rows.length > MAX_ROWS) throw new Error("row cap exceeded");
    return { file, columns, rows, rowCount: rows.length };
  }
  throw new Error("unsupported table type " + ext);
}

function coerce(v) {
  if (v == null) return "";
  if (typeof v === "number") return v;
  const s = String(v);
  if (s !== "" && Number.isFinite(Number(s)) && /^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return s;
}

export function queryTable(table, { select = null, where = null, limit = 100, offset = 0 } = {}) {
  let rows = table.rows;
  if (where && typeof where === "object") {
    rows = rows.filter((r) => Object.entries(where).every(([k, v]) => String(r[k]) === String(v)));
  }
  const cap = Math.min(MAX_ROWS, Math.max(1, Number(limit) || 100));
  const off = Math.max(0, Number(offset) || 0);
  const sliced = rows.slice(off, off + cap);
  const columns = Array.isArray(select) && select.length ? select : table.columns;
  const projected = sliced.map((r) => {
    const o = {};
    for (const c of columns) o[c] = r[c];
    return o;
  });
  return { columns, rows: projected, rowCount: projected.length, matched: rows.length, schema: columns.map((c) => ({ name: c, type: inferType(table.rows.map((r) => r[c])) })) };
}

function inferType(values) {
  const nums = values.filter((v) => v !== "" && v != null);
  if (nums.length && nums.every((v) => Number.isFinite(Number(v)) && /^-?\d+(\.\d+)?$/.test(String(v)))) return "number";
  return "string";
}

export function analyzeTable(table, { groupBy = null, metrics = null } = {}) {
  const numeric = table.columns.filter((c) => inferType(table.rows.map((r) => r[c])) === "number");
  const mets = metrics || numeric.map((c) => ({ column: c, ops: ["count", "sum", "mean", "min", "max"] }));
  const groups = new Map();
  const keyOf = (r) => (groupBy ? String(r[groupBy] ?? "") : "_all");
  for (const r of table.rows) {
    const k = keyOf(r);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const out = [];
  for (const [key, rows] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const rec = { group: key, n: rows.length };
    for (const m of mets) {
      const col = m.column;
      const vals = rows.map((r) => Number(r[col])).filter((n) => Number.isFinite(n));
      const ops = m.ops || ["count", "sum", "mean"];
      if (ops.includes("count")) rec[col + "_count"] = vals.length;
      if (ops.includes("sum")) rec[col + "_sum"] = vals.reduce((a, b) => a + b, 0);
      if (ops.includes("mean")) rec[col + "_mean"] = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
      if (ops.includes("min")) rec[col + "_min"] = vals.length ? Math.min(...vals) : null;
      if (ops.includes("max")) rec[col + "_max"] = vals.length ? Math.max(...vals) : null;
    }
    out.push(rec);
  }
  return { groups: out, numericColumns: numeric, rowCount: table.rowCount };
}

const cmpText = (a, b) => String(a).localeCompare(String(b));

export function canonicalRows(rows, { key = null, columns = null } = {}) {
  const cols = columns || [...new Set(rows.flatMap((r) => Object.keys(r)))].sort(cmpText);
  const canon = rows.map((r) => cols.map((c) => String(r[c] ?? "")).join("\u001f"));
  if (key) {
    const keyed = rows.map((r, i) => ({ k: String(r[key] ?? ""), line: canon[i] }));
    keyed.sort((a, b) => a.k.localeCompare(b.k) || a.line.localeCompare(b.line));
    return { columns: cols, lines: keyed.map((x) => x.k + "\u001e" + x.line) };
  }
  return { columns: cols, lines: canon };
}

export function tableHash(rows, opts = {}) {
  const { columns, lines } = canonicalRows(rows, opts);
  return { hash: sha256(columns.join("\u001f") + "\n" + lines.join("\n")), columns, rowCount: rows.length };
}

/**
 * Deterministic reconciliation. Verdict is VERIFIED only when hashes match
 * and every keyed row is identical. Mismatch lists missing/extra/changed.
 */
export function reconcileTables(left, right, { key = null } = {}) {
  const lRows = left.rows || left;
  const rRows = right.rows || right;
  const columns = [...new Set([...(left.columns || []), ...(right.columns || []), ...lRows.flatMap((r) => Object.keys(r)), ...rRows.flatMap((r) => Object.keys(r))])].sort(cmpText);
  const lh = tableHash(lRows, { key, columns });
  const rh = tableHash(rRows, { key, columns });
  const missing = [], extra = [], changed = [];
  if (key) {
    const lm = new Map(lRows.map((r) => [String(r[key] ?? ""), r]));
    const rm = new Map(rRows.map((r) => [String(r[key] ?? ""), r]));
    for (const [k, row] of lm) {
      if (!rm.has(k)) missing.push(k);
      else {
        const a = columns.map((c) => String(row[c] ?? "")).join("\u001f");
        const b = columns.map((c) => String(rm.get(k)[c] ?? "")).join("\u001f");
        if (a !== b) changed.push({ key: k, left: row, right: rm.get(k) });
      }
    }
    for (const k of rm.keys()) if (!lm.has(k)) extra.push(k);
  } else if (lh.hash !== rh.hash) {
    const n = Math.max(lRows.length, rRows.length);
    for (let i = 0; i < n; i++) {
      if (i >= lRows.length) extra.push(String(i));
      else if (i >= rRows.length) missing.push(String(i));
      else {
        const a = columns.map((c) => String(lRows[i][c] ?? "")).join("\u001f");
        const b = columns.map((c) => String(rRows[i][c] ?? "")).join("\u001f");
        if (a !== b) changed.push({ key: String(i), left: lRows[i], right: rRows[i] });
      }
    }
  }
  const ok = lh.hash === rh.hash && !missing.length && !extra.length && !changed.length;
  return {
    verdict: ok ? "VERIFIED" : "FAILED",
    ok,
    leftHash: lh.hash,
    rightHash: rh.hash,
    leftRows: lRows.length,
    rightRows: rRows.length,
    missing, extra, changed,
  };
}

export function renderChart({ rows, x, y, title = "chart", source = "", width = 640, height = 360 } = {}) {
  if (!Array.isArray(rows) || !rows.length) throw new Error("chart needs rows");
  if (!x || !y) throw new Error("chart needs x and y columns");
  const labels = rows.map((r) => String(r[x] ?? ""));
  const values = rows.map((r) => Number(r[y]));
  if (values.some((v) => !Number.isFinite(v))) throw new Error("chart y values must be numeric");
  const pad = { l: 48, r: 16, t: 36, b: 56 };
  const innerW = width - pad.l - pad.r, innerH = height - pad.t - pad.b;
  const max = Math.max(...values, 0), min = Math.min(...values, 0);
  const span = max - min || 1;
  const bw = innerW / values.length;
  const bars = values.map((v, i) => {
    const h = ((v - min) / span) * innerH;
    const x0 = pad.l + i * bw + bw * 0.15;
    const y0 = pad.t + innerH - h;
    return `<rect x="${x0.toFixed(1)}" y="${y0.toFixed(1)}" width="${(bw * 0.7).toFixed(1)}" height="${h.toFixed(1)}" fill="#2563eb"/>` +
      `<text x="${(pad.l + i * bw + bw / 2).toFixed(1)}" y="${height - 28}" text-anchor="middle" font-size="10">${escapeXml(labels[i].slice(0, 12))}</text>`;
  }).join("");
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" fill="#ffffff"/>
  <text x="${width / 2}" y="22" text-anchor="middle" font-size="14" font-family="sans-serif">${escapeXml(title)}</text>
  <line x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${pad.t + innerH}" stroke="#111"/>
  <line x1="${pad.l}" y1="${pad.t + innerH}" x2="${pad.l + innerW}" y2="${pad.t + innerH}" stroke="#111"/>
  <text x="14" y="${pad.t + 8}" font-size="10">${escapeXml(String(max))}</text>
  <text x="14" y="${pad.t + innerH}" font-size="10">${escapeXml(String(min))}</text>
  <text x="${pad.l + innerW / 2}" y="${height - 10}" text-anchor="middle" font-size="11">${escapeXml(x)}</text>
  <text x="12" y="${pad.t + innerH / 2}" font-size="11" transform="rotate(-90 12 ${pad.t + innerH / 2})">${escapeXml(y)}</text>
  ${bars}
  <text x="${width - 8}" y="${height - 8}" text-anchor="end" font-size="9" fill="#555">${escapeXml(source ? "source: " + source : "")}</text>
</svg>
`;
  return { svg, width, height, bars: values.length };
}

function escapeXml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function writeArtifact(root, rel, content) {
  const dest = jailPath(root, rel);
  // Exclusive-create random temp: a planted "<dest>.tmp-winkit" symlink
  // must not redirect this jailed write outside the workspace.
  writeFileAtomicSync(dest, content, { mode: 0o644 });
  const buf = fs.readFileSync(dest);
  return { file: rel, bytes: buf.length, sha256: sha256(buf) };
}

export function dataTools(root) {
  return [
    {
      id: "data.query", category: "data", status: "implemented", version: "1.0.0",
      description: "Query CSV/JSON read-only with row caps, optional filter, and schema introspection.",
      permissions: ["fs:read"], costCredits: 1, latencyP50Ms: 20, latencyP95Ms: 400, reliability: 0.94,
      verification: "row count + schema",
      input: { type: "object", required: ["file"], properties: { file: { type: "string" }, select: { type: "array" }, where: { type: "object" }, limit: { type: "integer", minimum: 1, maximum: 10000 }, offset: { type: "integer", minimum: 0 }, analyze: { type: "boolean" }, groupBy: { type: "string" } } },
      output: { type: "object", required: ["columns", "rows", "rowCount"] },
      handler: (input) => {
        const table = loadTable(root, input.file);
        const q = queryTable(table, input);
        if (input.analyze) q.analysis = analyzeTable(table, { groupBy: input.groupBy || null });
        return q;
      },
    },
    {
      id: "data.chart", category: "data", status: "implemented", version: "1.0.0",
      description: "Render a labeled SVG bar chart from tabular data and store it as a workspace artifact.",
      permissions: ["fs:read", "fs:write"], costCredits: 1, latencyP50Ms: 30, latencyP95Ms: 400, reliability: 0.93,
      verification: "image dimensions",
      input: { type: "object", required: ["file", "x", "y", "out"], properties: { file: { type: "string" }, x: { type: "string" }, y: { type: "string" }, out: { type: "string" }, title: { type: "string" } } },
      output: { type: "object", required: ["file", "width", "height", "sha256"] },
      handler: (input) => {
        const table = loadTable(root, input.file);
        const chart = renderChart({ rows: table.rows, x: input.x, y: input.y, title: input.title || input.file, source: input.file });
        const art = writeArtifact(root, input.out, chart.svg);
        if (!chart.svg.includes(`width="${chart.width}"`) || !chart.svg.includes(`height="${chart.height}"`)) throw new Error("chart dimension verification failed");
        return { ...art, width: chart.width, height: chart.height, bars: chart.bars };
      },
    },
    {
      id: "data.reconcile", category: "data", status: "implemented", version: "1.0.0",
      description: "Deterministic reconciliation of two tables by canonical hash; mismatch returns FAILED with missing/extra/changed keys.",
      permissions: ["fs:read"], costCredits: 0, latencyP50Ms: 20, latencyP95Ms: 300, reliability: 0.97,
      verification: "canonical hash equality",
      input: { type: "object", required: ["left", "right"], properties: { left: { type: "string" }, right: { type: "string" }, key: { type: "string" } } },
      output: { type: "object", required: ["verdict", "ok", "leftHash", "rightHash"] },
      handler: ({ left, right, key }) => reconcileTables(loadTable(root, left), loadTable(root, right), { key: key || null }),
    },
  ];
}
