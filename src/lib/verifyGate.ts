/**
 * Spec-Lock & Self-Healing Verification Gate.
 *
 * Pure, dependency-free logic shared by the swarm coordinator (server), the
 * autonomous-mode client, and unit tests. Command execution is injected so the
 * gate itself never shells out implicitly: callers pass an exec function that
 * runs an argument array (never a shell string) in a chosen directory.
 */

export type VerifyCommand = {
  id: string;
  label: string;
  command: string;
  args: string[];
  source: "package.json" | "Makefile" | "pyproject.toml";
};

export type VerifyCheckResult = {
  command: VerifyCommand;
  ok: boolean;
  exitCode: number | null;
  durationMs: number;
  output: string;
};

export type VerifyFailure = {
  command: VerifyCommand;
  exitCode: number | null;
  trace: string;
};

export type VerifyGateStatus = "passed" | "blocked" | "failed" | "no-checks" | "unavailable" | "disabled";

export type VerifyGateResult = {
  status: VerifyGateStatus;
  /** True only for passed; no-checks/disabled complete unverified. */
  verified?: boolean;
  attempts: number;
  maxRetries: number;
  checks: VerifyCheckResult[];
  failure: VerifyFailure | null;
  repairPrompt: string | null;
};

export type VerifyExecResult = { exitCode: number | null; stdout?: string; stderr?: string };
export type VerifyExec = (command: string, args: string[], cwd: string) => Promise<VerifyExecResult>;
export type VerifyRepair = (prompt: string, attempt: number, failure: VerifyFailure) => Promise<void>;

/* ───────────────────────── command auto-detection ───────────────────────── */

const PACKAGE_SCRIPT_ORDER = ["typecheck", "lint", "test", "build"] as const;
const MAKE_TARGET_ORDER = ["typecheck", "lint", "test", "build", "check"] as const;

function packageManagerFromLockfiles(lockfiles: readonly string[] = []): string {
  if (lockfiles.includes("pnpm-lock.yaml")) return "pnpm";
  if (lockfiles.includes("yarn.lock")) return "yarn";
  if (lockfiles.includes("bun.lockb") || lockfiles.includes("bun.lock")) return "bun";
  return "npm";
}

/**
 * Detects verification commands from repo manifest contents. Only well-known,
 * non-mutating check scripts/targets are selected; arbitrary scripts are never
 * auto-run. Order is typecheck → lint → test → build so cheap failures surface
 * before expensive ones, and duplicates across manifests are removed.
 */
export function detectVerifyCommands(input: {
  packageJson?: string | Record<string, unknown> | null;
  makefile?: string | null;
  pyproject?: string | null;
  lockfiles?: readonly string[];
} = {}): VerifyCommand[] {
  const out: VerifyCommand[] = [];
  const seen = new Set<string>();
  const push = (cmd: VerifyCommand) => {
    const key = cmd.command + "\0" + cmd.args.join("\0");
    if (seen.has(key)) return;
    seen.add(key);
    out.push(cmd);
  };

  let pkg: Record<string, unknown> | null = null;
  if (typeof input.packageJson === "string") {
    try {
      const parsed = JSON.parse(input.packageJson) as unknown;
      if (parsed && typeof parsed === "object") pkg = parsed as Record<string, unknown>;
    } catch {}
  } else if (input.packageJson && typeof input.packageJson === "object") {
    pkg = input.packageJson;
  }
  const scripts = pkg && pkg.scripts && typeof pkg.scripts === "object" ? (pkg.scripts as Record<string, unknown>) : {};
  const pm = packageManagerFromLockfiles(input.lockfiles);
  for (const name of PACKAGE_SCRIPT_ORDER) {
    if (typeof scripts[name] !== "string" || !String(scripts[name]).trim()) continue;
    // `npm test` is the canonical invocation; other scripts need `run`.
    const args = pm === "npm" && name === "test" ? ["test"] : pm === "yarn" ? [name] : ["run", name];
    push({ id: `package:${name}`, label: `${pm} ${args.join(" ")}`, command: pm, args, source: "package.json" });
  }

  if (typeof input.makefile === "string") {
    const targets = new Set<string>();
    for (const line of input.makefile.split(/\r?\n/)) {
      const m = line.match(/^([A-Za-z0-9_.-]+)\s*:(?!=)/);
      if (m && !line.startsWith("\t") && !line.startsWith(" ")) targets.add(m[1]);
    }
    for (const name of MAKE_TARGET_ORDER) {
      if (!targets.has(name)) continue;
      // A Makefile `check` target conventionally aggregates the others; if it
      // exists alongside specific targets, the specific ones already ran.
      if (name === "check" && out.some((c) => c.source === "Makefile")) continue;
      push({ id: `make:${name}`, label: `make ${name}`, command: "make", args: [name], source: "Makefile" });
    }
  }

  if (typeof input.pyproject === "string" && input.pyproject.trim()) {
    const text = input.pyproject;
    const has = (re: RegExp) => re.test(text);
    if (has(/\[tool\.mypy\]/) || has(/["']mypy["']/)) {
      push({ id: "py:mypy", label: "python -m mypy .", command: "python3", args: ["-m", "mypy", "."], source: "pyproject.toml" });
    }
    if (has(/\[tool\.ruff/) || has(/["']ruff["']/)) {
      push({ id: "py:ruff", label: "python -m ruff check .", command: "python3", args: ["-m", "ruff", "check", "."], source: "pyproject.toml" });
    }
    if (has(/\[tool\.pytest/) || has(/["']pytest["']/)) {
      push({ id: "py:pytest", label: "python -m pytest", command: "python3", args: ["-m", "pytest"], source: "pyproject.toml" });
    }
  }

  return out;
}

export const verifyCommandLine = (cmd: VerifyCommand): string =>
  [cmd.command, ...cmd.args].map((a) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(a) ? a : JSON.stringify(a))).join(" ");

/* ───────────────────────── spec-lock scope matching ───────────────────────── */

/** Normalizes a repo-relative path or glob: forward slashes, no leading ./, no trailing /. */
export function normalizeScopePath(value: string): string {
  const raw = String(value || "").replace(/\\/g, "/").trim();
  // Resolve "." and ".." segments so "src/../etc/passwd" cannot masquerade
  // as inside "src/**". A leading ".." that escapes the repo root is kept,
  // so pathInScope rejects it against every repo-relative scope.
  const out: string[] = [];
  for (const part of raw.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (out.length && out[out.length - 1] !== "..") out.pop();
      else out.push("..");
    } else out.push(part);
  }
  return (raw.startsWith("/") ? "/" : "") + out.join("/");
}

const globToRegExp = (pattern: string): RegExp => {
  const p = normalizeScopePath(pattern);
  let re = "^";
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === "*") {
      if (p[i + 1] === "*") {
        // `**/` matches zero or more directories; trailing `/**` matches everything below.
        if (p[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else {
        re += "[^/]*";
      }
    } else if (c === "?") {
      re += "[^/]";
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(re + "$");
};

/** True when a repo-relative file path is inside one declared ownership scope glob. */
export function pathInScope(file: string, scope: string): boolean {
  const f = normalizeScopePath(file);
  const s = normalizeScopePath(scope);
  if (!f || !s || f === ".." || f.startsWith("../")) return false;
  if (!/[*?]/.test(s)) return f === s || f.startsWith(s + "/");
  return globToRegExp(s).test(f);
}

export const fileInScopes = (file: string, scopes: readonly string[]): boolean =>
  scopes.some((scope) => pathInScope(file, scope));

/** Files in a lane's actual diff that escape its declared ownership boundary. */
export function diffEscapesScope(files: readonly string[], scopes: readonly string[]): string[] {
  return [...new Set(files.map(normalizeScopePath).filter(Boolean))].filter((f) => !fileInScopes(f, scopes)).sort();
}

/**
 * Conservative overlap test between two ownership globs. Exact/prefix scopes
 * are decided precisely; wildcard scopes are compared by their static prefix
 * so `src/**` vs `src/lib/*.ts` overlaps while `src/**` vs `tests/**` does not.
 */
export function scopesOverlap(a: string, b: string): boolean {
  const x = normalizeScopePath(a);
  const y = normalizeScopePath(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const xWild = /[*?]/.test(x);
  const yWild = /[*?]/.test(y);
  if (!xWild && !yWild) return x.startsWith(y + "/") || y.startsWith(x + "/");
  if (!xWild) return pathInScope(x, y) || staticPrefix(y).startsWith(x + "/") || x.startsWith(staticPrefix(y) + "/");
  if (!yWild) return pathInScope(y, x) || staticPrefix(x).startsWith(y + "/") || y.startsWith(staticPrefix(x) + "/");
  const px = staticPrefix(x);
  const py = staticPrefix(y);
  if (!px || !py) return true; // a root-level wildcard can reach anywhere
  return px === py || px.startsWith(py + "/") || py.startsWith(px + "/");
}

function staticPrefix(pattern: string): string {
  const parts = normalizeScopePath(pattern).split("/");
  const kept: string[] = [];
  for (const part of parts) {
    if (/[*?]/.test(part)) break;
    kept.push(part);
  }
  return kept.join("/");
}

export type ScopeOverlap = { lanes: [string, string]; scopes: [string, string] };

/** All declared-scope overlaps between lanes (plan-time spec-lock check). */
export function findScopeOverlaps(lanes: readonly { id: string; scope: readonly string[] }[]): ScopeOverlap[] {
  const out: ScopeOverlap[] = [];
  for (let i = 0; i < lanes.length; i++) {
    for (let j = i + 1; j < lanes.length; j++) {
      for (const a of lanes[i].scope) {
        for (const b of lanes[j].scope) {
          if (scopesOverlap(a, b)) out.push({ lanes: [lanes[i].id, lanes[j].id], scopes: [a, b] });
        }
      }
    }
  }
  return out;
}

/* ───────────────────────── failure packaging & repair loop ───────────────────────── */

/** Trims an error trace to its most informative tail, bounded for prompt use. */
export function trimErrorTrace(raw: string, maxChars = 6000): string {
  const text = String(raw || "").replace(/\r\n/g, "\n").trim();
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.25);
  const tail = maxChars - head - 40;
  return text.slice(0, head) + "\n… [trace trimmed] …\n" + text.slice(-tail);
}

export function packageRepairPrompt(input: {
  goal: string;
  laneTitle: string;
  scope: readonly string[];
  failure: VerifyFailure;
  attempt: number;
  maxRetries: number;
}): string {
  return [
    `Verification gate failed for lane "${input.laneTitle}" (repair attempt ${input.attempt} of ${input.maxRetries}).`,
    `Overall goal: ${input.goal}`,
    `Your file-ownership boundary is: ${input.scope.join(", ") || "(none declared)"}. Do not edit files outside it.`,
    `Failing command: ${verifyCommandLine(input.failure.command)} (exit ${input.failure.exitCode ?? "unknown"})`,
    "Error trace (trimmed):",
    "```",
    input.failure.trace || "(no output captured)",
    "```",
    "Fix the root cause with the smallest change inside your boundary, then stop. Do not weaken, skip, or delete the failing check.",
  ].join("\n");
}

export const normalizeMaxRetries = (value: unknown, fallback = 2): number => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(5, Math.max(0, Math.floor(n))) : fallback;
};

/**
 * Runs the verification gate. Checks run sequentially and stop at the first
 * failure. When a repair callback is supplied, a failure is packaged into a
 * structured auto-repair prompt and retried at most `maxRetries` times;
 * exhaustion returns "blocked" — a lane/run can never silently complete.
 */
export async function runVerificationGate(input: {
  cwd: string;
  commands: readonly VerifyCommand[];
  exec: VerifyExec;
  goal: string;
  laneTitle: string;
  scope: readonly string[];
  maxRetries?: unknown;
  repair?: VerifyRepair;
  now?: () => number;
}): Promise<VerifyGateResult> {
  const maxRetries = normalizeMaxRetries(input.maxRetries);
  const now = input.now ?? Date.now;
  if (!input.commands.length) {
    return { status: "no-checks", attempts: 0, maxRetries, checks: [], failure: null, repairPrompt: null };
  }
  let attempts = 0;
  for (;;) {
    attempts++;
    const checks: VerifyCheckResult[] = [];
    let failure: VerifyFailure | null = null;
    for (const command of input.commands) {
      const started = now();
      let result: VerifyExecResult;
      try {
        result = await input.exec(command.command, command.args, input.cwd);
      } catch (e) {
        result = { exitCode: null, stderr: String(e instanceof Error ? e.message : e) };
      }
      const output = trimErrorTrace([result.stdout, result.stderr].filter(Boolean).join("\n"));
      const ok = result.exitCode === 0;
      checks.push({ command, ok, exitCode: result.exitCode, durationMs: Math.max(0, now() - started), output });
      if (!ok) {
        failure = { command, exitCode: result.exitCode, trace: output };
        break;
      }
    }
    if (!failure) return { status: "passed", attempts, maxRetries, checks, failure: null, repairPrompt: null };
    const repairAttempt = attempts; // first failure → repair attempt 1
    const prompt = packageRepairPrompt({
      goal: input.goal,
      laneTitle: input.laneTitle,
      scope: input.scope,
      failure,
      attempt: Math.min(repairAttempt, Math.max(1, maxRetries)),
      maxRetries,
    });
    if (!input.repair || repairAttempt > maxRetries) {
      return { status: "blocked", attempts, maxRetries, checks, failure, repairPrompt: prompt };
    }
    await input.repair(prompt, repairAttempt, failure);
  }
}

/**
 * Completion decision shared by swarm lanes and autonomous runs: only a
 * passed gate (or a repo with genuinely no detectable checks, explicitly
 * surfaced) may mark work complete.
 */
export function gateCompletionDecision(result: Pick<VerifyGateResult, "status"> | null | undefined): {
  canComplete: boolean;
  verified: boolean;
  reason: string;
} {
  if (!result) return { canComplete: false, verified: false, reason: "verification gate has not run" };
  if (result.status === "passed") return { canComplete: true, verified: true, reason: "verification gate passed" };
  if (result.status === "no-checks") return { canComplete: true, verified: false, reason: "complete unverified: no verification commands detected in this repo" };
  if (result.status === "disabled") return { canComplete: true, verified: false, reason: "complete unverified: verification gate disabled" };
  if (result.status === "unavailable") return { canComplete: false, verified: false, reason: "verification unavailable: required checks could not run" };
  return { canComplete: false, verified: false, reason: "verification gate blocked completion" };
}

/* ───────────────────────── invariant checks ───────────────────────── */

/**
 * A structured invariant result. The same shape is consumed by the command
 * gate above and by Skill Packs: a failure carries a stable code and path so a
 * targeted repair can act on exactly that defect.
 */
export type InvariantCheckResult = {
  id: string;
  label: string;
  ok: boolean;
  /** Machine code used for targeted repair ("overlap", "budget-exceeded", ...). */
  code?: string;
  /** Artifact path or field the failure concerns. */
  path?: string;
  detail?: string;
  severity?: "error" | "warning";
};

export type InvariantCheck<T> = {
  id: string;
  label: string;
  check: (value: T) => InvariantCheckResult | InvariantCheckResult[] | boolean;
};

const asResults = (check: Pick<InvariantCheck<unknown>, "id" | "label">, raw: InvariantCheckResult | InvariantCheckResult[] | boolean): InvariantCheckResult[] => {
  if (raw === true) return [{ id: check.id, label: check.label, ok: true }];
  if (raw === false) return [{ id: check.id, label: check.label, ok: false, code: check.id, detail: "check returned false" }];
  if (Array.isArray(raw)) {
    // An empty result set would silently pass; that is exactly the failure mode
    // this gate exists to prevent.
    if (!raw.length) return [{ id: check.id, label: check.label, ok: false, code: "empty-check", detail: "invariant produced no check results" }];
    return raw.map((r) => ({ ...r, id: r.id || check.id, label: r.label || check.label }));
  }
  return [{ ...raw, id: raw.id || check.id, label: raw.label || check.label }];
};

/**
 * Runs invariant checks, converting throws and empty result sets into
 * failures. Never throws, so a buggy validator cannot take the gate down.
 */
export function runInvariantChecks<T>(checks: readonly InvariantCheck<T>[], value: T): InvariantCheckResult[] {
  const out: InvariantCheckResult[] = [];
  for (const check of checks) {
    try {
      out.push(...asResults(check, check.check(value) as InvariantCheckResult | InvariantCheckResult[] | boolean));
    } catch (e) {
      out.push({
        id: check.id,
        label: check.label,
        ok: false,
        code: "check-threw",
        detail: e instanceof Error ? e.message.slice(0, 500) : String(e).slice(0, 500),
      });
    }
  }
  return out;
}

/**
 * Completion decision for invariant results: warnings never block, but any
 * failed error check does. An empty result list is a failure too.
 */
export function invariantGateDecision(results: readonly InvariantCheckResult[]): {
  canComplete: boolean;
  reason: string;
  failed: InvariantCheckResult[];
} {
  if (!results.length) return { canComplete: false, reason: "no invariant checks ran", failed: [] };
  const failed = results.filter((r) => !r.ok && r.severity !== "warning");
  if (failed.length) return { canComplete: false, reason: "invariant gate blocked: " + failed.map((f) => f.code ?? f.id).join(", "), failed };
  return { canComplete: true, reason: "all invariants passed", failed: [] };
}
