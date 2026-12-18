/**
 * Hardware detection for the helper installer: CPU / GPU / RAM / disk.
 *
 * Parsers are pure functions over captured command output so fixtures for
 * macOS, Linux and Windows drive them in tests without the hardware.
 * detectHardware() takes injectable exec/readFile seams for the same reason.
 * Every field is best-effort: unknown stays 0/"" and the recommendation
 * layer (shared/ollama-catalog.mjs) labels the gap instead of guessing.
 */
import os from "node:os";
import fs from "node:fs";
import { spawnSync } from "node:child_process";

const GIB = 1024 ** 3;
const round1 = (n) => Math.round(n * 10) / 10;

/* ───────────────────────── parsers (pure) ───────────────────────── */

/** Linux /proc/meminfo → total RAM in GiB. */
export function parseMeminfo(text) {
  const m = String(text || "").match(/^MemTotal:\s+(\d+)\s*kB/m);
  return m ? round1((Number(m[1]) * 1024) / GIB) : 0;
}

/** `lscpu` output → { cpuModel, cpuCores } (logical CPUs). */
export function parseLscpu(text) {
  const t = String(text || "");
  const model = (t.match(/^Model name:\s+(.+)$/m) || [])[1]?.trim() || "";
  const cpus = Number((t.match(/^CPU\(s\):\s+(\d+)$/m) || [])[1] || 0);
  return { cpuModel: model, cpuCores: cpus };
}

/** `nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits` (MiB). */
export function parseNvidiaSmi(text) {
  const gpus = [];
  for (const line of String(text || "").split("\n")) {
    const m = line.trim().match(/^(.+?),\s*(\d+)$/);
    if (m) gpus.push({ name: m[1].trim(), vramGb: round1((Number(m[2]) * 1024 ** 2) / GIB) });
  }
  return gpus;
}

/** `df -kP <path>` → free GiB on that filesystem (last data line wins). */
export function parseDfK(text) {
  const lines = String(text || "").trim().split("\n").filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const cols = lines[i].trim().split(/\s+/);
    // Filesystem 1024-blocks Used Available Capacity Mounted-on
    if (cols.length >= 6 && /^\d+$/.test(cols[3])) return round1((Number(cols[3]) * 1024) / GIB);
  }
  return 0;
}

/**
 * macOS `system_profiler SPDisplaysDataType` → GPUs. Apple silicon reports
 * no VRAM (unified memory); discrete cards report `VRAM (Total): 8 GB`.
 */
export function parseMacDisplays(text) {
  const gpus = [];
  let current = null;
  for (const line of String(text || "").split("\n")) {
    const chip = line.match(/Chipset Model:\s+(.+)$/);
    if (chip) {
      current = { name: chip[1].trim(), vramGb: 0 };
      gpus.push(current);
      continue;
    }
    const vram = line.match(/VRAM \((?:Total|Dynamic, Max)\):\s+([\d.]+)\s*(GB|MB)/i);
    if (vram && current) current.vramGb = round1(Number(vram[1]) * (/MB/i.test(vram[2]) ? 1 / 1024 : 1));
  }
  return gpus;
}

/** True for Apple-silicon chip names (M1/M2/…), which use unified memory. */
export function isAppleSilicon(cpuModel) {
  return /\bApple M\d/i.test(String(cpuModel || ""));
}

/**
 * Windows: install.ps1 / helper emit one JSON object from CIM queries:
 * { cpuModel, cpuCores, ramBytes, gpus: [{name, adapterRamBytes}], diskFreeBytes }
 * AdapterRAM is a 32-bit field on some drivers and saturates near 4GB;
 * treat a saturated value as a floor, flagged via vramIsFloor.
 */
export function parseWindowsCim(jsonText) {
  let j;
  try { j = JSON.parse(String(jsonText || "")); } catch { return null; }
  if (!j || typeof j !== "object") return null;
  const gpus = (Array.isArray(j.gpus) ? j.gpus : []).map((g) => {
    const bytes = Number(g?.adapterRamBytes) || 0;
    return {
      name: String(g?.name || "").trim(),
      vramGb: bytes ? round1(bytes / GIB) : 0,
      ...(bytes >= 4_290_000_000 && bytes <= 4_300_000_000 ? { vramIsFloor: true } : {}),
    };
  }).filter((g) => g.name);
  return {
    cpuModel: String(j.cpuModel || "").trim(),
    cpuCores: Number(j.cpuCores) || 0,
    ramGb: j.ramBytes ? round1(Number(j.ramBytes) / GIB) : 0,
    gpus,
    diskFreeGb: j.diskFreeBytes ? round1(Number(j.diskFreeBytes) / GIB) : 0,
  };
}

/** PowerShell one-liner that emits the JSON parseWindowsCim consumes. */
export const WINDOWS_CIM_COMMAND =
  "$cpu=Get-CimInstance Win32_Processor | Select-Object -First 1; " +
  "$cs=Get-CimInstance Win32_ComputerSystem; " +
  "$gpus=@(Get-CimInstance Win32_VideoController | ForEach-Object { @{name=$_.Name; adapterRamBytes=[int64]$_.AdapterRAM} }); " +
  "$disk=Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='$($env:SystemDrive)'\"; " +
  "@{cpuModel=$cpu.Name; cpuCores=$cpu.NumberOfLogicalProcessors; ramBytes=[int64]$cs.TotalPhysicalMemory; gpus=$gpus; diskFreeBytes=[int64]$disk.FreeSpace} | ConvertTo-Json -Compress";

/* ───────────────────────── detection ───────────────────────── */

function defaultExec(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 15_000 });
  return { ok: r.status === 0, stdout: r.stdout || "" };
}

/**
 * Detect hardware on this machine. deps: { platform, arch, exec, readFile,
 * totalMemBytes, cpuCount, homeDir } — all injectable for tests.
 * Returns { platform, arch, cpuModel, cpuCores, ramGb, gpus, vramGb,
 * unifiedMemory, diskFreeGb }.
 */
export function detectHardware(deps = {}) {
  const platform = deps.platform || process.platform;
  const arch = deps.arch || process.arch;
  const exec = deps.exec || defaultExec;
  const readFile = deps.readFile || ((p) => fs.readFileSync(p, "utf8"));
  const homeDir = deps.homeDir || os.homedir();
  const out = {
    platform, arch, cpuModel: "", cpuCores: deps.cpuCount ?? os.cpus().length,
    ramGb: round1((deps.totalMemBytes ?? os.totalmem()) / GIB),
    gpus: [], vramGb: 0, unifiedMemory: false, diskFreeGb: 0,
  };
  const run = (cmd, args) => { try { const r = exec(cmd, args); return r.ok ? r.stdout : ""; } catch { return ""; } };

  if (platform === "darwin") {
    out.cpuModel = run("sysctl", ["-n", "machdep.cpu.brand_string"]).trim();
    const memsize = Number(run("sysctl", ["-n", "hw.memsize"]).trim());
    if (memsize > 0) out.ramGb = round1(memsize / GIB);
    const ncpu = Number(run("sysctl", ["-n", "hw.ncpu"]).trim());
    if (ncpu > 0) out.cpuCores = ncpu;
    out.gpus = parseMacDisplays(run("system_profiler", ["SPDisplaysDataType"]));
    out.unifiedMemory = isAppleSilicon(out.cpuModel) || (arch === "arm64" && out.gpus.every((g) => !g.vramGb));
    out.diskFreeGb = parseDfK(run("df", ["-kP", homeDir]));
  } else if (platform === "linux") {
    try { const ram = parseMeminfo(readFile("/proc/meminfo")); if (ram) out.ramGb = ram; } catch { /* keep os.totalmem */ }
    const cpu = parseLscpu(run("lscpu", []));
    if (cpu.cpuModel) out.cpuModel = cpu.cpuModel;
    if (cpu.cpuCores) out.cpuCores = cpu.cpuCores;
    out.gpus = parseNvidiaSmi(run("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]));
    out.diskFreeGb = parseDfK(run("df", ["-kP", homeDir]));
  } else if (platform === "win32") {
    const parsed = parseWindowsCim(run("powershell", ["-NoProfile", "-Command", WINDOWS_CIM_COMMAND]));
    if (parsed) Object.assign(out, parsed);
  }
  out.vramGb = out.gpus.reduce((max, g) => Math.max(max, g.vramGb || 0), 0);
  if (!out.cpuModel) out.cpuModel = (os.cpus()[0]?.model || "").trim();
  return out;
}
