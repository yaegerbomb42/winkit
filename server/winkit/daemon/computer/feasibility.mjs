// Computer-service feasibility probe (WINKIT_COMPUTER, default off).
//
// Honest verdict first: microVMs (Firecracker / Cloud Hypervisor / Kata)
// need nested virtualization — a usable /dev/kvm. OCI VM shapes (including
// the Oracle Ampere A1 aarch64 VPS this targets: 4 vCPU / 23 GiB) do not
// expose nested KVM, so on that host microVM isolation is infeasible and
// the fallback is a hardened GUI container (Xvfb + x11vnc + noVNC), with
// gVisor (runsc) preferred over runc when the runtime is present.
// This module only probes and judges; it never starts anything.
import fs from "node:fs";
import os from "node:os";
import { execFileSync } from "node:child_process";

export const HOST_RESERVE = Object.freeze({ cpus: 1, memGiB: 3 }); // daemon + proxy + OS
export const SESSION_PROFILE = Object.freeze({ cpus: 1, memGiB: 4 }); // GUI + Chromium + terminal
export const HEAVY_PROFILE = Object.freeze({ cpus: 2, memGiB: 8 }); // Blender / game builds
export const MAX_SLOTS = 3;

/** Slots that fit a host after the reserve, clamped to the 1..3 service cap. */
export function capacitySlots({ cpus, memGiB, profile = SESSION_PROFILE } = {}) {
  const byCpu = Math.floor((cpus - HOST_RESERVE.cpus) / profile.cpus);
  const byMem = Math.floor((memGiB - HOST_RESERVE.memGiB) / profile.memGiB);
  return Math.max(0, Math.min(MAX_SLOTS, byCpu, byMem));
}

const FIXED_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
function defaultWhich(name) {
  try {
    return execFileSync("/bin/sh", ["-c", 'command -v "$1"', "sh", name], { encoding: "utf8", timeout: 2000, env: { PATH: FIXED_PATH } }).trim() || null;
  } catch { return null; }
}
function cgroupVersionOf(exists) {
  if (exists("/sys/fs/cgroup/cgroup.controllers")) return 2;
  if (exists("/sys/fs/cgroup")) return 1;
  return 0;
}
function microvmAssessment(probe) {
  const reasons = [];
  if (probe.platform !== "linux") reasons.push(`platform ${probe.platform} is not linux`);
  if (!probe.kvm.present) reasons.push("/dev/kvm absent (no nested virtualization — expected on OCI VM shapes)");
  else if (!probe.kvm.usable) reasons.push("/dev/kvm present but not read/write usable by the daemon user");
  const vmm = probe.runtimes.firecracker || probe.runtimes.cloudHypervisor || probe.runtimes.kata;
  if (!vmm) reasons.push("no firecracker/cloud-hypervisor/kata binary on PATH");
  return { feasible: reasons.length === 0, reasons };
}
function containerAssessment(probe) {
  const reasons = [];
  if (probe.platform !== "linux") reasons.push(`platform ${probe.platform} is not linux`);
  if (!probe.runtimes.docker && !probe.runtimes.podman) reasons.push("neither docker nor podman on PATH");
  if (probe.cgroupVersion === 0) reasons.push("no cgroup hierarchy found; cpu/mem/pids limits cannot be enforced");
  let runtime = null;
  if (probe.runtimes.docker) runtime = "docker";
  else if (probe.runtimes.podman) runtime = "podman";
  return { feasible: reasons.length === 0, reasons, runtime, isolation: probe.runtimes.gvisor ? "gvisor" : "runc" };
}

/**
 * Probe the host. All inputs injectable for tests; defaults read the real host.
 * @returns {{platform,arch,cpus,memGiB,kvm:{present,usable},cgroupVersion,
 *   runtimes:{docker,podman,gvisor,firecracker,cloudHypervisor,kata}}}
 */
export function probeHost({ fsImpl = fs, which = defaultWhich, platform = process.platform, arch = process.arch, cpus = os.cpus().length, memGiB = os.totalmem() / 2 ** 30 } = {}) {
  const exists = (p) => { try { return fsImpl.existsSync(p); } catch { return false; } };
  const usable = (p) => { try { fsImpl.accessSync(p, fs.constants.R_OK | fs.constants.W_OK); return true; } catch { return false; } };
  return {
    platform,
    arch,
    cpus,
    memGiB: Math.round(memGiB * 10) / 10,
    kvm: { present: exists("/dev/kvm"), usable: exists("/dev/kvm") && usable("/dev/kvm") },
    cgroupVersion: cgroupVersionOf(exists),
    runtimes: {
      docker: !!which("docker"),
      podman: !!which("podman"),
      gvisor: !!which("runsc"),
      firecracker: !!which("firecracker"),
      cloudHypervisor: !!which("cloud-hypervisor"),
      kata: !!which("kata-runtime"),
    },
  };
}

/**
 * Pure verdict over a probe result.
 * verdict: "microvm" | "container" | "unavailable".
 * Container isolation is "gvisor" when runsc exists, else "runc" — runc
 * shares the host kernel, which the docs call out as the weaker boundary.
 */
export function assessFeasibility(probe) {
  const reasons = [];
  const microvm = microvmAssessment(probe);
  const container = containerAssessment(probe);
  if (container.feasible && container.isolation === "runc") {
    reasons.push("gVisor (runsc) not present: container shares the host kernel (weaker boundary than microVM/gVisor)");
  }
  const slots = capacitySlots(probe);
  const heavySlots = capacitySlots({ ...probe, profile: HEAVY_PROFILE });
  if (slots === 0) reasons.push(`host ${probe.cpus} vCPU / ${probe.memGiB} GiB fits 0 sessions after the ${HOST_RESERVE.cpus} vCPU / ${HOST_RESERVE.memGiB} GiB host reserve`);
  let verdict = "unavailable";
  if (microvm.feasible) verdict = "microvm";
  else if (container.feasible && slots > 0) verdict = "container";
  return { verdict, microvm, container, capacity: { slots, heavySlots, profile: SESSION_PROFILE, heavyProfile: HEAVY_PROFILE, reserve: HOST_RESERVE }, reasons, probe };
}

export function probeFeasibility(opts) {
  return assessFeasibility(probeHost(opts));
}
