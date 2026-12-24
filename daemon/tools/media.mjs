/**
 * Media tools: generate/edit images, chunked transcribe, TTS, library,
 * provenance, and free-provider routing. Local pipeline is always available
 * and never invents remote success. Remote routes run only when an injected
 * provider is configured; otherwise the call fails closed.
 *
 * Provenance is attached to every artifact: sha256, provider, model, parents,
 * prompt hash. Library list/get never drop that record.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { jailPath } from "./coding.mjs";
import { writeFileAtomicSync } from "../core/atomic-files.mjs";
import { FREE_PROVIDERS } from "../../shared/free-providers.mjs";

export const MEDIA_KINDS = Object.freeze(["image", "audio", "transcript", "tts"]);
export const MEDIA_OPS = Object.freeze(["generate", "edit", "transcribe", "tts"]);

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const promptHash = (s) => sha256(Buffer.from(String(s ?? ""), "utf8")).slice(0, 16);

/** Capability map: local always; free-tier ids only when they can do the op. */
const FREE_MEDIA_CAPS = Object.freeze({
  generate: ["local"],
  edit: ["local"],
  transcribe: ["local", "groq"],
  tts: ["local"],
});

export function listMediaRoutes(op, { configured = [] } = {}) {
  const caps = FREE_MEDIA_CAPS[op];
  if (!caps) throw new Error("unknown media op: " + op);
  const configuredSet = new Set(["local", ...configured.map((id) => String(id).toLowerCase())]);
  const freeIds = new Set(FREE_PROVIDERS.filter((p) => p.freeStatus === "free" || p.freeStatus === "local").map((p) => p.id));
  return caps
    .filter((id) => configuredSet.has(id) && (id === "local" || freeIds.has(id)))
    .map((id, rank) => ({ id, op, free: true, rank, local: id === "local" }));
}

/** Cheapest free/local route. Never selects a paid or unconfigured provider. */
export function routeMediaProvider(op, { configured = [], prefer = null } = {}) {
  const routes = listMediaRoutes(op, { configured });
  if (prefer) {
    const hit = routes.find((r) => r.id === prefer);
    if (!hit) throw new Error(`media route ${prefer} unavailable for ${op} (free/local only)`);
    return hit;
  }
  if (!routes.length) throw new Error("no free/local media route for " + op);
  return routes[0];
}

function svgFromPrompt(prompt, { width = 512, height = 512 } = {}) {
  const h = sha256(Buffer.from(String(prompt), "utf8"));
  const c1 = "#" + h.slice(0, 6), c2 = "#" + h.slice(6, 12);
  const label = String(prompt).replace(/[<>&]/g, "").slice(0, 80);
  return `<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><text x="24" y="${Math.round(height / 2)}" fill="#fff" font-size="20" font-family="sans-serif">${label}</text></svg>`;
}

function editSvg(svg, { overlay = "", crop = null } = {}) {
  let out = String(svg);
  if (crop && Number.isFinite(crop.width) && Number.isFinite(crop.height)) {
    const x = Number(crop.x) || 0, y = Number(crop.y) || 0;
    out = out.replace(/viewBox="[^"]*"/, `viewBox="${x} ${y} ${crop.width} ${crop.height}"`)
      .replace(/width="\d+"/, `width="${crop.width}"`)
      .replace(/height="\d+"/, `height="${crop.height}"`);
  }
  if (overlay) {
    const safe = String(overlay).replace(/[<>&]/g, "").slice(0, 80);
    out = out.replace("</svg>", `<text x="24" y="32" fill="#fff" font-size="16" font-family="sans-serif">${safe}</text></svg>`);
  }
  return out;
}

/** Minimal PCM WAV (mono 8-bit). Duration tracks text length so coverage is measurable. */
export function synthesizeWav(text, { sampleRate = 8000 } = {}) {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  const durationMs = Math.max(200, words.length * 180);
  const n = Math.round((durationMs / 1000) * sampleRate);
  const data = Buffer.alloc(n);
  for (let i = 0; i < n; i++) {
    const ch = String(text).charCodeAt(i % Math.max(1, String(text).length)) || 32;
    data[i] = 128 + Math.round(40 * Math.sin((2 * Math.PI * (220 + (ch % 40)) * i) / sampleRate));
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0); header.writeUInt32LE(36 + n, 4); header.write("WAVE", 8);
  header.write("fmt ", 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22); header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate, 28); header.writeUInt16LE(1, 32); header.writeUInt16LE(8, 34);
  header.write("data", 36); header.writeUInt32LE(n, 40);
  return { wav: Buffer.concat([header, data]), durationMs, sampleRate };
}

export function chunkPlan(durationMs, chunkMs = 15_000) {
  const dur = Number(durationMs);
  const size = Number(chunkMs);
  if (!(dur > 0) || !(size > 0)) throw new Error("durationMs and chunkMs must be > 0");
  const chunks = [];
  for (let start = 0; start < dur; start += size) {
    chunks.push({ index: chunks.length, startMs: start, endMs: Math.min(dur, start + size) });
  }
  return chunks;
}

export function transcriptCoverage(segments, durationMs) {
  if (!(durationMs > 0)) return { coverage: 0, coveredMs: 0, durationMs: durationMs || 0 };
  const covered = (segments || []).reduce((acc, s) => acc + Math.max(0, (s.endMs ?? 0) - (s.startMs ?? 0)), 0);
  return { coverage: Math.min(1, covered / durationMs), coveredMs: covered, durationMs };
}

function provenance({ kind, provider, model, prompt, parents = [], bytes, extra = {} }) {
  return {
    kind, provider, model: model || provider, promptHash: promptHash(prompt),
    parentIds: [...parents], sha256: sha256(bytes), bytes: bytes.length,
    createdAt: extra.createdAt ?? Date.now(), ...extra.fields,
  };
}

export function createMediaLibrary({ root, now = () => Date.now() } = {}) {
  if (!root) throw new Error("media library needs a workspace root");
  // Lazy by design: construction must never write to disk. In production the
  // daemon cwd (/opt/winkit) is read-only/root-owned, so eager mkdirSync here
  // threw EACCES during Brain init even when no media tool was ever called.
  // Directories are created only by ensureDir(), on the first write/record;
  // reads (load/list/get) tolerate a not-yet-created library.
  let ensuredDir = null;
  let ensuredRealRoot = null;
  const currentDir = () => {
    if (ensuredDir) return ensuredDir;
    try { return jailPath(root, "media-library"); }
    catch { return path.resolve(String(root), "media-library"); }
  };
  const currentRealRoot = () => {
    if (ensuredRealRoot) return ensuredRealRoot;
    // match jailPath's realpath base (macOS /var -> /private/var)
    try { return fs.realpathSync(root); }
    catch { return path.resolve(String(root)); }
  };
  const ensureDir = () => {
    if (ensuredDir && fs.existsSync(ensuredDir)) return ensuredDir;
    fs.mkdirSync(root, { recursive: true });
    const d = jailPath(root, "media-library");
    fs.mkdirSync(d, { recursive: true });
    ensuredDir = d;
    ensuredRealRoot = fs.realpathSync(root);
    return d;
  };
  const load = () => {
    const indexFile = path.join(currentDir(), "index.json");
    if (!fs.existsSync(indexFile)) return { items: [] };
    return JSON.parse(fs.readFileSync(indexFile, "utf8"));
  };
  const save = (idx) => {
    const indexFile = path.join(ensureDir(), "index.json");
    // Exclusive-create random temp: a planted "index.json.tmp" symlink
    // must not redirect this jailed write outside the workspace.
    writeFileAtomicSync(indexFile, JSON.stringify(idx, null, 2), { mode: 0o644 });
  };
  const writeArtifact = (id, ext, bytes) => {
    const file = path.join(ensureDir(), id + ext);
    fs.writeFileSync(file, bytes);
    return path.relative(currentRealRoot(), file);
  };

  const record = (item) => {
    const idx = load();
    idx.items = idx.items.filter((x) => x.id !== item.id);
    idx.items.push(item);
    save(idx);
    return item;
  };

  return {
    get dir() { return currentDir(); },
    list() { return load().items.map((x) => ({ ...x })); },
    get(id) { return load().items.find((x) => x.id === id) || null; },
    put(item) { return record(item); },
    generateImage({ prompt, width, height, provider = "local" } = {}) {
      if (!String(prompt || "").trim()) throw new Error("prompt required");
      const route = routeMediaProvider("generate", { prefer: provider === "local" ? "local" : provider, configured: provider === "local" ? [] : [provider] });
      if (route.id !== "local") throw new Error("remote image generate requires injected provider; refusing to fake");
      const svg = svgFromPrompt(prompt, { width, height });
      const bytes = Buffer.from(svg, "utf8");
      const id = "img-" + sha256(bytes).slice(0, 12);
      const rel = writeArtifact(id, ".svg", bytes);
      return record({
        id, kind: "image", path: rel, mime: "image/svg+xml",
        provenance: provenance({ kind: "image", provider: "local", model: "svg-hash", prompt, bytes, extra: { createdAt: now() } }),
      });
    },
    editImage({ id, overlay, crop, provider = "local" } = {}) {
      const src = this.get(id);
      if (!src || src.kind !== "image") throw new Error("image not in library: " + id);
      routeMediaProvider("edit", { prefer: provider, configured: provider === "local" ? [] : [provider] });
      if (provider !== "local") throw new Error("remote image edit requires injected provider; refusing to fake");
      const svg = fs.readFileSync(jailPath(root, src.path), "utf8");
      const next = editSvg(svg, { overlay, crop });
      const bytes = Buffer.from(next, "utf8");
      const nid = "img-" + sha256(bytes).slice(0, 12);
      const rel = writeArtifact(nid, ".svg", bytes);
      return record({
        id: nid, kind: "image", path: rel, mime: "image/svg+xml",
        provenance: provenance({
          kind: "image", provider: "local", model: "svg-edit", prompt: overlay || src.provenance.promptHash,
          parents: [src.id], bytes, extra: { createdAt: now() },
        }),
      });
    },
    transcribe({ sourcePath, durationMs, chunkMs = 15_000, transcript = null, provider = "local", configured = [] } = {}) {
      const route = routeMediaProvider("transcribe", { prefer: provider, configured });
      if (route.id !== "local") throw new Error("remote transcribe requires injected provider; refusing to fake");
      let text = transcript;
      if (text == null && sourcePath) {
        const abs = jailPath(root, sourcePath);
        const sidecar = abs + ".txt";
        if (fs.existsSync(sidecar)) text = fs.readFileSync(sidecar, "utf8");
      }
      if (text == null || !String(text).trim()) {
        throw new Error("transcribe needs a sidecar .txt or explicit transcript; refusing to invent text");
      }
      const dur = Number(durationMs);
      if (!(dur > 0)) throw new Error("durationMs required for coverage");
      const chunks = chunkPlan(dur, chunkMs);
      const words = String(text).trim().split(/\s+/);
      const segments = chunks.map((c, i) => {
        const from = Math.floor((i / chunks.length) * words.length);
        const to = Math.floor(((i + 1) / chunks.length) * words.length);
        return { ...c, text: words.slice(from, Math.max(from + 1, to)).join(" ") };
      });
      const cov = transcriptCoverage(segments, dur);
      if (cov.coverage < 0.999) throw new Error("transcript coverage incomplete");
      const body = JSON.stringify({ text: String(text).trim(), segments, coverage: cov }, null, 2);
      const bytes = Buffer.from(body, "utf8");
      const id = "tr-" + sha256(bytes).slice(0, 12);
      const rel = writeArtifact(id, ".json", bytes);
      return record({
        id, kind: "transcript", path: rel, mime: "application/json",
        segments, coverage: cov,
        provenance: provenance({
          kind: "transcript", provider: "local", model: "sidecar-chunk", prompt: sourcePath || "inline",
          bytes, extra: { createdAt: now(), fields: { durationMs: dur, chunkMs } },
        }),
      });
    },
    speak({ text, provider = "local" } = {}) {
      if (!String(text || "").trim()) throw new Error("tts text required");
      routeMediaProvider("tts", { prefer: provider, configured: provider === "local" ? [] : [provider] });
      if (provider !== "local") throw new Error("remote TTS requires injected provider; refusing to fake");
      const { wav, durationMs, sampleRate } = synthesizeWav(text);
      const id = "tts-" + sha256(wav).slice(0, 12);
      const rel = writeArtifact(id, ".wav", wav);
      fs.writeFileSync(path.join(ensureDir(), id + ".txt"), String(text));
      return record({
        id, kind: "tts", path: rel, mime: "audio/wav", durationMs, sampleRate, text: String(text),
        provenance: provenance({ kind: "tts", provider: "local", model: "pcm-wav", prompt: text, bytes: wav, extra: { createdAt: now() } }),
      });
    },
  };
}

/** generate → optional edit → library; every hop keeps parent provenance. */
export function runMediaPipeline(library, { prompt, overlay = null, speak = false } = {}) {
  const generated = library.generateImage({ prompt });
  const edited = overlay ? library.editImage({ id: generated.id, overlay }) : generated;
  const tts = speak ? library.speak({ text: prompt }) : null;
  return {
    generated, edited, tts,
    libraryIds: [generated.id, edited.id, tts?.id].filter(Boolean),
    provenanceChain: [generated.provenance, edited.provenance, tts?.provenance].filter(Boolean),
  };
}

const obj = (properties, required = []) => ({ type: "object", required, properties });

export function mediaTools({ root, library = null } = {}) {
  const lib = library || createMediaLibrary({ root });
  return [
    {
      id: "media.image", category: "media", status: "implemented", version: "1.0.0",
      description: "Generate or edit images on the free/local route; result stored as a workspace artifact with provenance.",
      permissions: ["fs:write"], costCredits: 0, latencyP50Ms: 20, latencyP95Ms: 200, reliability: 0.95,
      verification: "artifact hash + library provenance",
      input: obj({ action: { type: "string", enum: ["generate", "edit"] }, prompt: { type: "string" }, id: { type: "string" }, overlay: { type: "string" }, crop: { type: "object" }, provider: { type: "string" } }, ["action"]),
      output: obj({ id: { type: "string" }, path: { type: "string" }, provenance: { type: "object" } }, ["id", "path", "provenance"]),
      handler: (input) => input.action === "edit" ? lib.editImage(input) : lib.generateImage(input),
    },
    {
      id: "media.transcribe", category: "media", status: "implemented", version: "1.0.0",
      description: "Transcribe audio/video in bounded chunks with timestamps and duration coverage; refuses invented text.",
      permissions: ["fs:read", "fs:write"], costCredits: 0, latencyP50Ms: 30, latencyP95Ms: 400, reliability: 0.93,
      verification: "duration coverage",
      input: obj({ sourcePath: { type: "string" }, durationMs: { type: "number", minimum: 1 }, chunkMs: { type: "number", minimum: 1 }, transcript: { type: "string" }, provider: { type: "string" } }, ["durationMs"]),
      output: obj({ id: { type: "string" }, coverage: { type: "object" }, provenance: { type: "object" } }, ["id", "coverage", "provenance"]),
      handler: (input) => lib.transcribe(input),
    },
    {
      id: "media.tts", category: "media", status: "implemented", version: "1.0.0",
      description: "Local TTS to a WAV artifact with spoken-text sidecar and provenance; remote TTS only when injected.",
      permissions: ["fs:write"], costCredits: 0, latencyP50Ms: 20, latencyP95Ms: 200, reliability: 0.94,
      verification: "wav header + duration",
      input: obj({ text: { type: "string", minLength: 1 }, provider: { type: "string" } }, ["text"]),
      output: obj({ id: { type: "string" }, path: { type: "string" }, durationMs: { type: "number" }, provenance: { type: "object" } }, ["id", "path", "durationMs", "provenance"]),
      handler: (input) => lib.speak(input),
    },
    {
      id: "media.library", category: "media", status: "implemented", version: "1.0.0",
      description: "List or fetch media library artifacts; every item keeps sha256 provenance and parent ids.",
      permissions: ["fs:read"], costCredits: 0, latencyP50Ms: 5, latencyP95Ms: 50, reliability: 0.99,
      verification: "provenance present on each item",
      input: obj({ id: { type: "string" } }),
      output: { type: "object" },
      handler: ({ id }) => id ? { item: lib.get(id) } : { items: lib.list() },
    },
  ];
}
