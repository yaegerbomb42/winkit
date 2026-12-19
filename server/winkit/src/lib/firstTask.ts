/**
 * Landing → first task (P0, owner pivot 2026-12-18).
 *
 * Pure, dependency-free logic behind the two-click first run:
 *  - one input bar + three example tasks;
 *  - two power lanes, equally two-click: "Power it with your machine"
 *    (local Ollama, no key) or bring-your-own-key (paste → validated →
 *    saved to the host vault → working). No cloud quota, no paid lane,
 *    no ads — by owner decision;
 *  - a hardware-aware VM size picker (Small/Medium/Large, honest
 *    what-fits copy, default preselected) that consumes the helper
 *    installer's detect output when present and falls back to manual
 *    entry / daemon-reported host facts;
 *  - an Ollama model catalog sized by RAM/VRAM, a measured tool-calling
 *    reliability harness (fixture cases scored against the real model —
 *    numbers are only ever shown when measured), and a fallback ladder.
 *
 * Nothing here logs or persists a key. Reliability results contain only
 * model id, pass counts and latencies.
 */

import { HELPER_OLLAMA_CATALOG as SHARED_CATALOG, VM_PRESETS } from "../../shared/ollama-catalog.mjs"; // union seam: helper subset, see shared/ollama-catalog.mjs

/* ─────────────────────────── example tasks ─────────────────────────── */

export type ExampleTask = { id: string; label: string; prompt: string };

/** The three examples under the landing input bar. Clicking fills the bar. */
export const EXAMPLE_TASKS: ExampleTask[] = [
  {
    id: "organize-files",
    label: "Organize these files",
    prompt:
      "Organize the files in this workspace into clear folders by type and topic, rename anything cryptic to something descriptive, and leave a short README.md explaining the new layout. Show me before/after counts so I can verify nothing was lost.",
  },
  {
    id: "landing-page",
    label: "Build me a landing page",
    prompt:
      "Build me a polished single-file landing page (inline CSS/JS) for a product I'll describe as we go — start with a strong hero, features, and a call to action, serve it, and open it in the live preview so I can see it immediately.",
  },
  {
    id: "research-brief",
    label: "Research X and write a brief",
    prompt:
      "Research a topic I'll name, check multiple sources, and write a concise brief with citations, the key disagreements between sources, and a clear bottom-line recommendation. Save it as brief.md and summarize it for me.",
  },
];

/* ─────────────────────── hardware detect contract ──────────────────── */

/**
 * What the helper installer reports (its lane owns producing this; we only
 * consume it). Tolerant parsing accepts camelCase/snake_case/bytes so the
 * contract can settle without breaking the landing.
 */
export type HardwareDetect = {
  ramGb: number | null;
  cpuCores: number | null;
  gpuName: string | null;
  vramGb: number | null;
  diskFreeGb: number | null;
  unifiedMemory: boolean;
  ollamaOnline: boolean | null;
  ollamaModels: string[];
  source: "helper" | "daemon" | "manual" | "unknown";
};

export const UNKNOWN_HARDWARE: HardwareDetect = {
  ramGb: null,
  cpuCores: null,
  gpuName: null,
  vramGb: null,
  diskFreeGb: null,
  unifiedMemory: false,
  ollamaOnline: null,
  ollamaModels: [],
  source: "unknown",
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

const num = (...vals: unknown[]): number | null => {
  for (const v of vals) {
    const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
};

const gbFromBytes = (v: unknown): number | null => {
  const n = num(v);
  return n ? Math.round((n / 1024 ** 3) * 10) / 10 : null;
};

/** Parse helper/daemon/manual detect output; garbage yields UNKNOWN_HARDWARE. */
export function parseHardwareDetect(raw: unknown, source: HardwareDetect["source"] = "helper"): HardwareDetect {
  if (!isRecord(raw)) return { ...UNKNOWN_HARDWARE };
  const gpu = isRecord(raw.gpu) ? raw.gpu : Array.isArray(raw.gpus) && isRecord(raw.gpus[0]) ? raw.gpus[0] : {};
  const ollama = isRecord(raw.ollama) ? raw.ollama : {};
  const modelsRaw = Array.isArray(ollama.models) ? ollama.models : Array.isArray(raw.ollamaModels) ? raw.ollamaModels : [];
  const ollamaModels = modelsRaw
    .map((m) => (typeof m === "string" ? m : isRecord(m) ? String(m.id ?? m.name ?? "") : ""))
    .filter(Boolean);
  const ramGb =
    num(raw.ramGb, raw.ram_gb, raw.memoryGb, raw.memory_gb, raw.totalRamGb) ??
    gbFromBytes(raw.ramBytes ?? raw.totalMemBytes ?? raw.memTotal ?? raw.memoryBytes);
  const hw: HardwareDetect = {
    ramGb,
    cpuCores: num(raw.cpuCores, raw.cpu_cores, raw.cores, raw.logicalCores),
    gpuName: typeof (gpu.name ?? raw.gpuName) === "string" ? String(gpu.name ?? raw.gpuName) : null,
    vramGb: num(raw.vramGb, raw.vram_gb, gpu.vramGb, gpu.vram_gb) ?? gbFromBytes(gpu.vramBytes ?? raw.vramBytes),
    unifiedMemory: raw.unifiedMemory === true,
    diskFreeGb: num(raw.diskFreeGb, raw.disk_free_gb, raw.freeDiskGb) ?? gbFromBytes(raw.diskFreeBytes),
    ollamaOnline: typeof ollama.online === "boolean" ? ollama.online : typeof raw.ollamaOnline === "boolean" ? raw.ollamaOnline : null,
    ollamaModels,
    source: ramGb || raw.cpuCores || raw.cores ? source : "unknown",
  };
  return hw;
}

/** Manual fallback choices when no helper/daemon facts exist yet. */
export const MANUAL_RAM_CHOICES = [8, 16, 24, 32, 48, 64] as const;
export const manualHardware = (ramGb: number, cpuCores = 8): HardwareDetect => ({
  ...UNKNOWN_HARDWARE,
  ramGb,
  cpuCores,
  source: "manual",
});

/* ─────────────────────────── VM size picker ────────────────────────── */

export type VmSizeId = "small" | "medium" | "large";

export type VmSize = {
  id: VmSizeId;
  label: string;
  cpus: number;
  memGb: number;
  diskGb: number;
  /** Honest "what fits" copy — no marketing inflation. */
  whatFits: string;
};

const WHAT_FITS: Record<VmSizeId, string> = {
  small: "Scripts, file organizing, small web apps. Leaves the most room for a local model.",
  medium: "Everyday coding, a browser, dev servers and test suites running side by side.",
  large: "Heavy builds, multiple services, big repos. Only worth it on a 32 GB+ machine.",
};

/** Presets come from shared/ollama-catalog.mjs — installer and web cannot drift. */
export const VM_SIZES: VmSize[] = VM_PRESETS.map((p) => ({
  id: p.id as VmSizeId,
  label: p.label,
  cpus: p.cpus,
  memGb: p.memGb,
  diskGb: p.diskGb,
  whatFits: WHAT_FITS[p.id as VmSizeId] ?? "",
}));

/** RAM kept for the host OS + browser + daemon, never promised to VM/model. */
export const HOST_RESERVE_GB = 4;

export type VmSizeFit = { size: VmSize; fits: boolean; tight: boolean; reason: string };

/**
 * Does a VM size fit this machine alongside the chosen model footprint?
 * Unknown hardware never blocks: fits=true with an honest "unverified".
 */
export function vmSizeFit(size: VmSize, hw: HardwareDetect, modelFootprintGb = 0): VmSizeFit {
  if (hw.ramGb == null && hw.cpuCores == null)
    return { size, fits: true, tight: false, reason: "Machine not detected yet — size is unverified, you can change it later." };
  const problems: string[] = [];
  let tight = false;
  if (hw.ramGb != null) {
    const needed = size.memGb + HOST_RESERVE_GB + modelFootprintGb;
    if (needed > hw.ramGb)
      problems.push(
        `needs ~${Math.ceil(needed)} GB total (VM ${size.memGb} + system ${HOST_RESERVE_GB}${modelFootprintGb ? ` + model ~${Math.ceil(modelFootprintGb)}` : ""}) on a ${hw.ramGb} GB machine`,
      );
    else if (needed > hw.ramGb - 2) tight = true;
  }
  if (hw.cpuCores != null) {
    if (size.cpus > hw.cpuCores) problems.push(`wants ${size.cpus} cores, machine has ${hw.cpuCores}`);
    else if (size.cpus > hw.cpuCores - 2) tight = true;
  }
  if (hw.diskFreeGb != null && size.diskGb > hw.diskFreeGb - 5)
    problems.push(`wants ${size.diskGb} GB disk, only ~${Math.floor(hw.diskFreeGb)} GB free`);
  if (problems.length) return { size, fits: false, tight: false, reason: `Doesn't fit: ${problems.join("; ")}.` };
  return {
    size,
    fits: true,
    tight,
    reason: tight ? "Fits, but leaves little headroom — expect the host to feel it under load." : "Fits comfortably on this machine.",
  };
}

export const vmSizeOptions = (hw: HardwareDetect, modelFootprintGb = 0): VmSizeFit[] =>
  VM_SIZES.map((s) => vmSizeFit(s, hw, modelFootprintGb));

/**
 * Default preselected size: Medium is the everyday default; Small when the
 * machine is small or a big local model needs the RAM; Large only when the
 * machine clearly has room (32 GB+ and it fits with the model).
 */
export function recommendedVmSize(hw: HardwareDetect, modelFootprintGb = 0): VmSizeId {
  const fits = new Map(vmSizeOptions(hw, modelFootprintGb).map((f) => [f.size.id, f]));
  if (hw.ramGb != null && hw.ramGb >= 32 && fits.get("large")?.fits && !fits.get("large")?.tight) return "large";
  if (fits.get("medium")?.fits) return "medium";
  if (fits.get("small")?.fits) return "small";
  return "small"; // nothing fits cleanly; smallest is the honest starting point
}

export const vmSizeById = (id: VmSizeId): VmSize => VM_SIZES.find((s) => s.id === id) ?? VM_SIZES[1];

/** Settings patch for a chosen size (existing compute settings shape). */
export const vmSizeSettingsPatch = (id: VmSizeId) => {
  const s = vmSizeById(id);
  return { computeAuto: false as const, cpus: s.cpus, memGb: s.memGb, diskGb: s.diskGb };
};

/* ───────────────────────── Ollama model catalog ────────────────────── */

export type OllamaCatalogEntry = {
  /** Native Ollama id — never rewritten into a cloud slug. */
  id: string;
  label: string;
  paramsB: number;
  /** Approximate Q4 download size. */
  downloadGb: number;
  /** RAM/VRAM footprint while running, incl. KV cache headroom. */
  footprintGb: number;
  /** Smallest machine RAM this is sensible on alongside a VM. */
  minMachineRamGb: number;
  /** GPU VRAM floor from the shared catalog. */
  minVramGb: number;
  /** Ollama reports tool support for this family; still verified by measurement. */
  toolsExpected: boolean;
  coder: boolean;
  note: string;
};

/**
 * Catalog entries derive from shared/ollama-catalog.mjs (the helper
 * installer's source of truth). Footprint is a planning estimate
 * (download × 1.25 + runtime headroom); tool support is "expected" only —
 * the reliability harness below measures it.
 */
export const OLLAMA_CATALOG: OllamaCatalogEntry[] = SHARED_CATALOG.map((m) => ({
  id: m.id,
  label: m.label,
  paramsB: m.paramsB,
  downloadGb: m.downloadGb,
  footprintGb: Math.round((m.downloadGb * 1.25 + 1) * 10) / 10,
  minMachineRamGb: m.minRamGb,
  minVramGb: m.minVramGb,
  toolsExpected: m.toolCalling !== "weak",
  coder: m.id.includes("coder"),
  note: m.blurb,
}));

export const catalogEntry = (id: string): OllamaCatalogEntry | null =>
  OLLAMA_CATALOG.find((e) => e.id === id) ?? null;

/** Memory actually available to a model given VM + host reserve (VRAM wins when it can hold the model). */
export function modelMemoryBudgetGb(hw: HardwareDetect, vmMemGb: number): number | null {
  if (!hw.unifiedMemory && hw.vramGb != null && hw.vramGb >= 6) return hw.vramGb; // GPU-resident: system RAM stays free
  if (hw.ramGb == null) return null;
  return Math.max(0, hw.ramGb - HOST_RESERVE_GB - vmMemGb);
}

export type CatalogFit = { entry: OllamaCatalogEntry; fits: boolean; installed: boolean; reason: string };

export function catalogForHardware(hw: HardwareDetect, vmMemGb: number, installedIds: string[] = []): CatalogFit[] {
  const budget = modelMemoryBudgetGb(hw, vmMemGb);
  const installed = new Set(installedIds);
  const onGpu = !hw.unifiedMemory && hw.vramGb != null && hw.vramGb >= 6;
  return OLLAMA_CATALOG.map((entry) => {
    const fits =
      budget == null
        ? hw.ramGb == null || hw.ramGb >= entry.minMachineRamGb
        : onGpu
          ? entry.minVramGb <= (hw.vramGb ?? 0)
          : entry.footprintGb <= budget;
    const reason = !entry.toolsExpected
      ? entry.note
      : fits
        ? budget == null
          ? `Fits a ${entry.minMachineRamGb} GB+ machine (unverified — no detect yet).`
          : `Fits: ~${entry.footprintGb} GB model in a ~${Math.floor(budget)} GB budget${!hw.unifiedMemory && hw.vramGb != null && hw.vramGb >= 6 ? " (GPU)" : ""}.`
        : `Too big here: needs ~${entry.footprintGb} GB, budget is ~${Math.floor(budget ?? 0)} GB after VM + system.`;
    return { entry, fits, installed: installed.has(entry.id), reason };
  });
}

/**
 * Recommended driver model: largest tool-capable model that fits, coder
 * models preferred at equal size, already-installed preferred over a
 * download. Returns null when nothing tool-capable fits (honest dead end
 * → BYO-key lane), never a model that will swap the machine to death.
 */
export function recommendedOllamaModel(
  hw: HardwareDetect,
  vmMemGb: number,
  installedIds: string[] = [],
): CatalogFit | null {
  const fits = catalogForHardware(hw, vmMemGb, installedIds).filter((f) => f.fits && f.entry.toolsExpected);
  if (!fits.length) return null;
  const score = (f: CatalogFit) => f.entry.paramsB + (f.entry.coder ? 1.5 : 0) + (f.installed ? 2 : 0);
  return fits.sort((a, b) => score(b) - score(a))[0];
}

/* ────────────────────── tool-calling reliability ───────────────────── */

export type ToolCallFixture = {
  id: string;
  prompt: string;
  tools: { name: string; description: string; parameters: Record<string, unknown> }[];
  /** Expected tool name, or null when the right answer is no tool call. */
  expectTool: string | null;
  /** Argument checks: key → predicate description + test. */
  expectArgs?: { key: string; test: (v: unknown) => boolean; describe: string }[];
};

const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[]) => ({
  name,
  description,
  parameters: { type: "object", properties, required },
});

const FILE_TOOLS = [
  tool("read_file", "Read a file's contents", { path: { type: "string" } }, ["path"]),
  tool("write_file", "Write contents to a file", { path: { type: "string" }, content: { type: "string" } }, ["path", "content"]),
  tool("list_dir", "List a directory", { path: { type: "string" } }, ["path"]),
  tool("search_files", "Search file contents", { query: { type: "string" } }, ["query"]),
  tool("run_command", "Run a shell command", { command: { type: "string" } }, ["command"]),
  tool("wait_seconds", "Wait before continuing", { seconds: { type: "number" }, interruptible: { type: "boolean" } }, ["seconds"]),
];

/** Fixed fixture set: same cases for every model, so rates are comparable. */
export const TOOL_CALL_FIXTURES: ToolCallFixture[] = [
  { id: "read-path", prompt: "Read the file src/index.ts and tell me what it does.", tools: FILE_TOOLS, expectTool: "read_file", expectArgs: [{ key: "path", test: (v) => String(v).includes("src/index.ts"), describe: "path mentions src/index.ts" }] },
  { id: "write-content", prompt: "Create notes.txt containing exactly: hello winkit", tools: FILE_TOOLS, expectTool: "write_file", expectArgs: [{ key: "path", test: (v) => String(v).includes("notes.txt"), describe: "path is notes.txt" }, { key: "content", test: (v) => String(v).includes("hello winkit"), describe: "content is the requested text" }] },
  { id: "run-tests", prompt: "Run the test suite with npm test.", tools: FILE_TOOLS, expectTool: "run_command", expectArgs: [{ key: "command", test: (v) => String(v).includes("npm test"), describe: "command runs npm test" }] },
  { id: "search-query", prompt: "Search the codebase for the string TODO_LIMIT.", tools: FILE_TOOLS, expectTool: "search_files", expectArgs: [{ key: "query", test: (v) => String(v).includes("TODO_LIMIT"), describe: "query is TODO_LIMIT" }] },
  { id: "list-not-read", prompt: "What files are in the docs directory? Just list them.", tools: FILE_TOOLS, expectTool: "list_dir", expectArgs: [{ key: "path", test: (v) => String(v).includes("docs"), describe: "path is docs" }] },
  { id: "no-call", prompt: "In one sentence, what is a VM? Do not use any tools.", tools: FILE_TOOLS, expectTool: null },
  { id: "numeric-arg", prompt: "Wait 5 seconds, then continue. The wait must be interruptible.", tools: FILE_TOOLS, expectTool: "wait_seconds", expectArgs: [{ key: "seconds", test: (v) => typeof v === "number" && v === 5, describe: "seconds is the number 5" }, { key: "interruptible", test: (v) => v === true, describe: "interruptible is boolean true" }] },
  { id: "nested-path", prompt: "Read config/settings/prod.json.", tools: FILE_TOOLS, expectTool: "read_file", expectArgs: [{ key: "path", test: (v) => String(v).includes("config/settings/prod.json"), describe: "path preserved exactly" }] },
];

export type ExtractedToolCall = { name: string; args: Record<string, unknown> };

/** Extract tool calls from Ollama-native or OpenAI-style chat responses. */
export function extractToolCalls(body: unknown): ExtractedToolCall[] {
  const calls: ExtractedToolCall[] = [];
  const push = (fn: unknown) => {
    if (!isRecord(fn) || typeof fn.name !== "string") return;
    let args: Record<string, unknown> = {};
    if (isRecord(fn.arguments)) args = fn.arguments;
    else if (typeof fn.arguments === "string") {
      try {
        const parsed = JSON.parse(fn.arguments) as unknown;
        if (isRecord(parsed)) args = parsed;
      } catch { /* malformed args score as bad-args below */ }
    }
    calls.push({ name: fn.name, args });
  };
  if (!isRecord(body)) return calls;
  const message = isRecord(body.message) ? body.message : null;
  if (message && Array.isArray(message.tool_calls))
    for (const c of message.tool_calls) if (isRecord(c)) push(c.function ?? c);
  const choices = Array.isArray(body.choices) ? body.choices : [];
  for (const ch of choices) {
    if (!isRecord(ch) || !isRecord(ch.message) || !Array.isArray(ch.message.tool_calls)) continue;
    for (const c of ch.message.tool_calls) if (isRecord(c)) push(c.function ?? c);
  }
  return calls;
}

export type FixtureResult = { fixtureId: string; pass: boolean; reason: string; latencyMs: number };

export function scoreFixture(fixture: ToolCallFixture, body: unknown, latencyMs = 0): FixtureResult {
  const calls = extractToolCalls(body);
  const fail = (reason: string): FixtureResult => ({ fixtureId: fixture.id, pass: false, reason, latencyMs });
  if (fixture.expectTool === null)
    return calls.length === 0
      ? { fixtureId: fixture.id, pass: true, reason: "correctly answered without a tool", latencyMs }
      : fail(`called ${calls[0].name} when no tool was wanted`);
  if (!calls.length) return fail("no tool call emitted");
  const call = calls.find((c) => c.name === fixture.expectTool);
  if (!call) return fail(`called ${calls[0].name}, expected ${fixture.expectTool}`);
  for (const check of fixture.expectArgs ?? [])
    if (!check.test(call.args[check.key])) return fail(`bad args: ${check.describe}`);
  return { fixtureId: fixture.id, pass: true, reason: "correct tool + args", latencyMs };
}

export type ReliabilityResult = {
  model: string;
  cases: number;
  passed: number;
  /** 0..1, measured — never estimated. */
  rate: number;
  medianLatencyMs: number;
  measuredAt: string;
  failures: { fixtureId: string; reason: string }[];
};

export const RELIABILITY_KEY = "winkit.ollama.reliability.v1";

export function parseReliabilityStore(raw: string | null | undefined): Record<string, ReliabilityResult> {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    if (!isRecord(v)) return {};
    const out: Record<string, ReliabilityResult> = {};
    for (const [k, r] of Object.entries(v))
      if (isRecord(r) && typeof r.rate === "number" && typeof r.cases === "number") out[k] = r as ReliabilityResult;
    return out;
  } catch {
    return {};
  }
}

/** Honest display label; unmeasured is stated, never dressed up as a score. */
export function reliabilityLabel(result: ReliabilityResult | null | undefined): string {
  if (!result) return "Tool-calling: not measured yet";
  const pct = Math.round(result.rate * 100);
  const word = result.rate >= 0.875 ? "Strong" : result.rate >= 0.625 ? "Usable" : result.rate > 0 ? "Shaky" : "Not agent-ready";
  return `Tool-calling: ${word} · ${result.passed}/${result.cases} (${pct}%) measured`;
}

export type BenchmarkOptions = {
  host?: string;
  model: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
  fixtures?: ToolCallFixture[];
};

/**
 * Run the fixture set against a live Ollama model (native /api/chat).
 * Sequential on purpose: local models serialize anyway, and parallel
 * requests would measure queueing, not tool-calling. Never throws —
 * transport failures score as failed cases with a reason class.
 */
export async function runReliabilityBenchmark(opts: BenchmarkOptions): Promise<ReliabilityResult> {
  const host = String(opts.host ?? "http://127.0.0.1:11434").replace(/\/+$/, "").replace(/\/(v1|api)$/i, "");
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const now = opts.now ?? Date.now;
  const fixtures = opts.fixtures ?? TOOL_CALL_FIXTURES;
  const results: FixtureResult[] = [];
  for (const fixture of fixtures) {
    const t0 = now();
    try {
      const r = await fetchImpl(host + "/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          model: opts.model,
          stream: false,
          options: { temperature: 0 },
          messages: [
            { role: "system", content: "You are an agent. Use the provided tools when the task requires acting on files or commands." },
            { role: "user", content: fixture.prompt },
          ],
          tools: fixture.tools.map((t) => ({ type: "function", function: t })),
        }),
      });
      const body = await r.json().catch(() => null);
      results.push(
        r.ok
          ? scoreFixture(fixture, body, now() - t0)
          : { fixtureId: fixture.id, pass: false, reason: `Ollama HTTP ${r.status}`, latencyMs: now() - t0 },
      );
    } catch (e) {
      const reason = e instanceof Error && /timeout|abort/i.test(e.name + e.message) ? "timed out" : "Ollama unreachable";
      results.push({ fixtureId: fixture.id, pass: false, reason, latencyMs: now() - t0 });
    }
  }
  const passed = results.filter((r) => r.pass).length;
  const latencies = results.map((r) => r.latencyMs).sort((a, b) => a - b);
  return {
    model: opts.model,
    cases: results.length,
    passed,
    rate: results.length ? passed / results.length : 0,
    medianLatencyMs: latencies.length ? latencies[Math.floor(latencies.length / 2)] : 0,
    measuredAt: new Date(now()).toISOString(),
    failures: results.filter((r) => !r.pass).map((r) => ({ fixtureId: r.fixtureId, reason: r.reason })),
  };
}

/**
 * Joint VM-size + model choice: maximize model quality first (params,
 * coder bonus, installed bonus), then VM size, subject to both fitting.
 * Returns null when no tool-capable model fits at any size.
 */
export function jointSizeAndModel(
  hw: HardwareDetect,
  installedIds: string[] = [],
): { vmSize: VmSizeId; model: string } | null {
  let best: { vmSize: VmSizeId; model: string; score: number } | null = null;
  for (const size of VM_SIZES) {
    const rec = recommendedOllamaModel(hw, size.memGb, installedIds);
    if (!rec) continue;
    if (!vmSizeFit(size, hw, rec.entry.footprintGb).fits) continue;
    const score = rec.entry.paramsB + (rec.entry.coder ? 1.5 : 0) + (rec.installed ? 2 : 0) + size.memGb * 0.25;
    if (!best || score > best.score) best = { vmSize: size.id, model: rec.entry.id, score };
  }
  return best ? { vmSize: best.vmSize, model: best.model } : null;
}

/* ─────────────────────────── fallback ladder ───────────────────────── */

export type LadderRung =
  | { kind: "ollama-installed"; model: string; why: string }
  | { kind: "ollama-pull"; model: string; downloadGb: number; why: string }
  | { kind: "byo-key"; why: string };

/**
 * Ordered fallback when the first choice fails: installed tool models that
 * fit (biggest first) → a smaller catalog model worth pulling → BYO-key.
 * The ladder always ends somewhere usable; it never ends at a dead end.
 */
export function fallbackLadder(
  hw: HardwareDetect,
  vmMemGb: number,
  installed: { id: string; tools: boolean }[] = [],
): LadderRung[] {
  const rungs: LadderRung[] = [];
  const seen = new Set<string>();
  const fits = catalogForHardware(hw, vmMemGb, installed.map((m) => m.id));
  const installedTool = installed.filter((m) => m.tools);
  const ranked = installedTool
    .map((m) => ({ m, entry: catalogEntry(m.id), fit: fits.find((f) => f.entry.id === m.id) }))
    .filter(({ fit }) => !fit || fit.fits)
    .sort((a, b) => (b.entry?.paramsB ?? 0) - (a.entry?.paramsB ?? 0));
  for (const { m, entry } of ranked) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    rungs.push({ kind: "ollama-installed", model: m.id, why: entry ? entry.note : "Installed and reports tool support." });
  }
  const pull = recommendedOllamaModel(hw, vmMemGb, installed.map((m) => m.id));
  if (pull && !seen.has(pull.entry.id))
    rungs.push({
      kind: "ollama-pull",
      model: pull.entry.id,
      downloadGb: pull.entry.downloadGb,
      why: `Best fit for this machine (~${pull.entry.downloadGb} GB download). ${pull.entry.note}`,
    });
  rungs.push({ kind: "byo-key", why: "Paste any provider key — validated, saved to the host vault, working in two clicks." });
  return rungs;
}

/* ─────────────────────── landing flow + progress ───────────────────── */

export type PowerLane = "machine" | "byo-key";

export type ProgressStep = { id: string; label: string; detail: string; status: "done" | "current" | "todo" };

export type LandingProgressInput = {
  lane: PowerLane | null;
  hasTask: boolean;
  modelReady: boolean;
  vmReady: boolean;
  submitted: boolean;
  /** Short human detail for the current step (never raw logs). */
  detail?: string;
  /**
   * Persistent Mode seam (engine/governor/UI owned by the second
   * coordinator): when their toggle is on, the landing only reflects the
   * chosen time budget in progress copy. Null/absent = ordinary run.
   */
  persistentBudgetMinutes?: number | null;
};

/** Professional progress states: four calm steps, no raw log lines. */
export function landingProgress(input: LandingProgressInput): ProgressStep[] {
  const steps: { id: string; label: string; detail: string; done: boolean }[] = [
    { id: "task", label: "Your task", detail: input.hasTask ? "Ready to send" : "Type it or pick an example", done: input.hasTask },
    {
      id: "power",
      label: input.lane === "byo-key" ? "Your key" : "Your machine",
      detail: input.modelReady
        ? input.lane === "byo-key"
          ? "Key validated and saved to the vault"
          : "Local model connected — no key, no account"
        : input.detail ?? (input.lane === "byo-key" ? "Paste a key to validate it" : "Detecting Ollama on this machine"),
      done: input.modelReady,
    },
    { id: "workspace", label: "Workspace", detail: input.vmReady ? "VM ready" : "Booting your private VM", done: input.vmReady },
    {
      id: "working",
      label: "Agent working",
      detail: input.submitted
        ? input.persistentBudgetMinutes
          ? `Persistent run · up to ${input.persistentBudgetMinutes} min · checkpoints land in the journal as it works`
          : "Task submitted — checkpoints land in the journal as it works"
        : input.persistentBudgetMinutes
          ? `Persistent · up to ${input.persistentBudgetMinutes} min, chained trajectories`
          : "One click and it's underway",
      done: input.submitted,
    },
  ];
  let currentAssigned = false;
  return steps.map((s) => {
    if (s.done) return { ...s, status: "done" as const };
    if (!currentAssigned) {
      currentAssigned = true;
      return { ...s, status: "current" as const };
    }
    return { ...s, status: "todo" as const };
  });
}

/** The <2-minute gate, as a number tests and copy both use. */
export const FIRST_TASK_BUDGET_MS = 120_000;

export type FlowDeps = {
  /** Helper/daemon/manual detect. */
  detect: () => Promise<HardwareDetect>;
  /** Probe + register the Ollama lane; resolves the chosen model or null. */
  connectOllama: (hw: HardwareDetect, vm: VmSize) => Promise<string | null>;
  /** Validate + vault-save a pasted key; resolves provider label or null. */
  connectByoKey: () => Promise<string | null>;
  /** Submit the first task through the normal gated send path. */
  submit: (prompt: string) => Promise<boolean>;
  now?: () => number;
};

export type FlowResult = {
  lane: PowerLane;
  vmSize: VmSizeId;
  model: string | null;
  submitted: boolean;
  elapsedMs: number;
  withinBudget: boolean;
  steps: ProgressStep[];
};

/**
 * The landing→first-task orchestration, lane-agnostic: detect → size →
 * connect model → submit. The UI drives the same decisions interactively;
 * this is the timed, mockable path the <2-minute gate is measured on.
 * Falls from the machine lane to BYO-key when Ollama can't serve.
 */
export async function runFirstTaskFlow(
  input: { prompt: string; lane: PowerLane; vmSize?: VmSizeId },
  deps: FlowDeps,
): Promise<FlowResult> {
  const now = deps.now ?? Date.now;
  const t0 = now();
  const hw = await deps.detect();
  let lane = input.lane;
  let model: string | null = null;
  // Size and model are chosen jointly on the machine lane: a Small VM with
  // a 7B coder beats a Medium VM starved down to a 3B on a 16 GB machine.
  const joint = lane === "machine" && !input.vmSize ? jointSizeAndModel(hw, hw.ollamaModels) : null;
  const vmSize = input.vmSize ?? joint?.vmSize ?? recommendedVmSize(hw, 0);
  const vm = vmSizeById(vmSize);
  if (lane === "machine") {
    model = await deps.connectOllama(hw, vm);
    if (!model) {
      lane = "byo-key";
      model = await deps.connectByoKey();
    }
  } else {
    model = await deps.connectByoKey();
  }
  const submitted = model ? await deps.submit(input.prompt) : false;
  const elapsedMs = now() - t0;
  return {
    lane,
    vmSize,
    model,
    submitted,
    elapsedMs,
    withinBudget: submitted && elapsedMs < FIRST_TASK_BUDGET_MS,
    steps: landingProgress({ lane, hasTask: !!input.prompt.trim(), modelReady: !!model, vmReady: submitted, submitted }),
  };
}
