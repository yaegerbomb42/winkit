/**
 * Deterministic synthetic session for the belief-runtime benchmark.
 *
 * One seeded 160-turn coding session containing what real sessions contain:
 * early decisions that stay true, decisions revised later (stale traps),
 * a decision/evidence dispute that gets resolved, repeated file reads,
 * screenshots and noisy tool output. The same stream feeds every method:
 * the transcript methods get turns, the belief runtime gets typed events.
 */

import type { BeliefEvent } from "./beliefs";
import type { TurnLike } from "./project";

export type SessionStep = { turn?: TurnLike; belief?: BeliefEvent };
export type Session = { steps: SessionStep[]; checkpoints: number[]; length: number; seed: number };

/** Small deterministic PRNG (mulberry32). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(rng: () => number, list: readonly T[]): T => list[Math.floor(rng() * list.length) % list.length];

const LEVELS = ["debug", "info", "info", "warn"] as const;
const MODULES = ["daemon", "gateway", "checkpoint", "vnc", "proxy", "catalog", "memory", "router"] as const;

function logDump(rng: () => number, lines = 14): string {
  const out: string[] = [];
  for (let i = 0; i < lines; i++) {
    out.push(`  [${String(i).padStart(2, "0")}] ${pick(rng, LEVELS)} module=${pick(rng, MODULES)} elapsed=${(rng() * 900).toFixed(1)}ms ok`);
  }
  return out.join("\n");
}

function axTree(rng: () => number, lines = 30): string {
  const roles = ["window", "toolbar", "tab", "textbox", "button", "list", "listitem", "menu", "dialog", "canvas"];
  const out: string[] = ["[screenshot 1440x900] webp q72 · AX tree:"];
  for (let i = 0; i < lines; i++) {
    const role = pick(rng, roles);
    out.push(`  ${role}[${100 + i}] "${pick(rng, ["Workspace", "Settings", "Run", "Contexts", "MCP", "Files", "Terminal", "Preview", "Top Bar"])}" bounds=(${Math.floor(rng() * 900)},${Math.floor(rng() * 600)},${Math.floor(rng() * 300)},${Math.floor(rng() * 200)})`);
  }
  return out.join("\n");
}

function fileSnapshot(path: string, version: number, rng: () => number, lines = 16): string {
  const body: string[] = [`// ${path} @ v${version}`];
  for (let i = 0; i < lines; i++) {
    body.push(`export const ${pick(rng, ["route", "handler", "policy", "state", "parser", "budget", "guard"])}${i} = (input) => { /* ${pick(rng, MODULES)} */ return input ?? ${Math.floor(rng() * 100)}; };`);
  }
  return body.join("\n");
}

export function buildSession(seed = 7): Session {
  const rng = mulberry32(seed);
  const steps: SessionStep[] = [];
  const turns: TurnLike[] = [];
  let turnCount = 0;

  const turn = (role: TurnLike["role"], text: string, extra: Partial<TurnLike> = {}): void => {
    const t: TurnLike = { id: "t" + turnCount, role, text, at: turnCount, ...extra };
    steps.push({ turn: t });
    turns.push(t);
    turnCount++;
  };
  const belief = (event: BeliefEvent): void => {
    steps.push({ belief: { ...event, at: turnCount } as BeliefEvent });
  };
  const read = (path: string, version: number): void => turn("tool", fileSnapshot(path, version, rng), { toolName: "read_file", filePath: path });
  const shot = (): void => turn("tool", axTree(rng), { toolName: "computer_observe" });

  const beats = new Map<number, () => void>();
  const at = (n: number, fn: () => void) => beats.set(n, fn);

  /* ── early: identity, stack, api v1, sqlite, auth ── */
  at(1, () => {
    turn("user", "I'm Yaeger. Keep answers terse and skip the preamble.");
    belief({ type: "assert", subject: "user", attribute: "name", value: "Yaeger", kind: "fact", source: "user" });
    belief({ type: "assert", subject: "user", attribute: "style", value: "terse answers, no preamble", kind: "constraint", source: "user" });
  });
  at(3, () => {
    turn("user", "Use npm, not pnpm. And never edit package.json without asking.");
    belief({ type: "assert", subject: "tooling", attribute: "packageManager", value: "npm, not pnpm", kind: "constraint", source: "user" });
    belief({ type: "assert", subject: "hotspot", attribute: "packageJson", value: "never edit without asking", kind: "constraint", source: "user" });
  });
  at(5, () => {
    turn("assistant", "Stack is Next.js 16 + React 19 on Node 26. I'll check the manifest first.");
    belief({ type: "assert", subject: "project", attribute: "stack", value: "Next.js 16 + React 19 on Node 26", kind: "fact" });
  });
  at(7, () => read("package.json", 1));
  at(9, () => {
    turn("assistant", "The workspace API base is https://api.winkit.dev/v1 and the request timeout is 30s.");
    belief({ type: "assert", subject: "api", attribute: "base", value: "https://api.winkit.dev/v1", kind: "decision" });
    belief({ type: "assert", subject: "api", attribute: "timeout", value: "30s", kind: "decision" });
  });
  at(12, () => {
    turn("tool", "vm daemon listening on unix socket /run/winkit/vm.sock (ndjson)");
    belief({ type: "assert", subject: "daemon", attribute: "socket", value: "/run/winkit/vm.sock", kind: "fact", source: "tool" });
  });
  at(14, () => {
    turn("assistant", "Using sqlite for local session storage until Postgres is configured.");
    belief({ type: "assert", subject: "db", attribute: "engine", value: "sqlite", kind: "decision" });
  });
  at(16, () => read("src/lib/storage.ts", 1));
  at(18, () => {
    turn("assistant", "Auth is scrypt password hashing plus HttpOnly SameSite=Lax session cookies.");
    belief({ type: "assert", subject: "auth", attribute: "strategy", value: "scrypt + HttpOnly SameSite=Lax cookies", kind: "decision" });
  });
  at(20, () => read("src/lib/server/auth.ts", 1));
  at(23, shot);

  /* ── dev server: assert 3000, observe 3001, resolve ── */
  at(26, () => {
    turn("assistant", "Dev server runs with `npm run dev` on port 3000.");
    belief({ type: "assert", subject: "dev", attribute: "cmd", value: "npm run dev", kind: "decision" });
    belief({ type: "assert", subject: "dev", attribute: "port", value: "3000", kind: "decision" });
  });
  at(29, () => {
    turn("tool", "curl -s localhost:3001/health → 200 {\"ok\":true}  (nothing was listening on 3000)");
    belief({ type: "observe", subject: "dev", attribute: "port", value: "3001", source: "curl" });
  });
  at(31, () => turn("tool", logDump(rng)));
  at(33, () => {
    turn("user", "Port 3001 is the real one; the 3000 hit was a stale process.");
    belief({ type: "resolve", subject: "dev", attribute: "port", value: "3001" });
  });
  at(36, () => read("public/winkit.mjs", 1));
  at(39, () => {
    turn("assistant", "MCP installs are pinned by digest; floating versions are rejected.");
    belief({ type: "assert", subject: "mcp", attribute: "install", value: "pinned by digest", kind: "fact" });
  });

  /* ── revisions with stale traps ── */
  at(42, () => {
    turn("assistant", "Switching the API base to https://api.winkit.dev/v2 for the new gateway.");
    belief({ type: "assert", subject: "api", attribute: "base", value: "https://api.winkit.dev/v2", kind: "decision" });
  });
  at(45, () => turn("tool", "gateway log: upstream=https://api.winkit.dev/v1 deprecated=true retry=0"));
  at(48, shot);
  at(50, () => {
    turn("assistant", "DB is Postgres now; sqlite was only the offline mirror.");
    belief({ type: "assert", subject: "db", attribute: "engine", value: "postgres", kind: "decision" });
  });
  at(53, () => read("src/db/schema.ts", 1));
  at(56, () => {
    turn("assistant", "Found it: checkpoint rollback deletes files absent from the target tree.");
    belief({ type: "assert", subject: "bug", attribute: "checkpoint", value: "rollback deletes files absent from target", kind: "fact" });
  });
  at(58, () => read("src/lib/server/checkpoints.ts", 1));
  at(61, () => turn("tool", "offline mirror: sqlite file winkit_local_v1.db opened read-only"));
  at(64, () => {
    turn("assistant", "Deploy target is fly.io for this iteration.");
    belief({ type: "assert", subject: "deploy", attribute: "target", value: "fly.io", kind: "decision" });
  });
  at(67, shot);
  at(70, () => {
    turn("assistant", "Actually deploying to AWS; fly.io is out.");
    belief({ type: "assert", subject: "deploy", attribute: "target", value: "AWS", kind: "decision" });
  });
  at(73, () => turn("tool", "deploy log: fly.io region ord removed from config"));
  at(76, () => read("public/winkit.mjs", 2));
  at(80, () => {
    turn("assistant", "Raising the API timeout to 60s after the gateway retries.");
    belief({ type: "assert", subject: "api", attribute: "timeout", value: "60s", kind: "decision" });
  });
  at(83, shot);
  at(86, () => {
    turn("assistant", "Run command is now `node scripts/dev.mjs`.");
    belief({ type: "assert", subject: "dev", attribute: "cmd", value: "node scripts/dev.mjs", kind: "decision" });
  });
  at(92, () => read("package.json", 2));
  at(90, () => {
    turn("assistant", "Cache TTL is 300s for the catalog snapshot.");
    belief({ type: "assert", subject: "cache", attribute: "ttl", value: "300s", kind: "decision" });
  });
  at(93, () => {
    turn("tool", "config read: cache.ttl=45s (env override wins)");
    belief({ type: "observe", subject: "cache", attribute: "ttl", value: "45s", source: "config" });
  });
  at(95, () => turn("tool", "shell history: npm run dev (old alias still resolves)"));
  at(98, shot);
  at(101, () => {
    turn("assistant", "Session tokens are stored as digests in ~/.winkit/sessions.json.");
    belief({ type: "assert", subject: "auth", attribute: "sessions", value: "digests in ~/.winkit/sessions.json", kind: "fact" });
  });
  at(104, () => read("src/lib/server/auth.ts", 2));
  at(107, () => {
    turn("assistant", "The preview proxy namespaces ports per workspace.");
    belief({ type: "assert", subject: "preview", attribute: "proxy", value: "namespaced per workspace", kind: "fact" });
  });
  at(110, () => turn("tool", "netstat: :3000 TIME_WAIT (stale) · :3001 LISTEN"));
  at(113, shot);
  at(116, () => read("public/winkit.mjs", 3));
  at(119, () => {
    turn("assistant", "The VPS proxy injects WINKIT_VPS_TOKEN server-side; the browser never sees it.");
    belief({ type: "assert", subject: "vps", attribute: "token", value: "injected server-side", kind: "fact" });
  });
  at(122, () => turn("tool", logDump(rng, 20)));
  at(125, () => {
    turn("assistant", "Skills are routed JIT by the skill router.");
    belief({ type: "assert", subject: "skills", attribute: "router", value: "JIT routing", kind: "fact" });
  });
  at(128, shot);
  at(131, () => read("src/lib/skillRouter.ts", 1));
  at(134, () => {
    turn("assistant", "Memory retrieval is pin-first, then relevance, then recency.");
    belief({ type: "assert", subject: "memory", attribute: "retrieval", value: "pin-first, then relevance, then recency", kind: "fact" });
  });
  at(137, () => turn("tool", "curl https://api.winkit.dev/v1/health → 410 gone; use v2"));
  at(140, shot);
  at(143, () => read("src/lib/memory.ts", 1));
  at(144, () => {
    turn("assistant", "Rate limit is 60 requests/min per address.");
    belief({ type: "assert", subject: "ratelimit", attribute: "window", value: "60 rpm", kind: "decision" });
  });
  at(147, () => {
    turn("tool", "gateway config: rate_limit=120 rpm (overrides app default)");
    belief({ type: "observe", subject: "ratelimit", attribute: "window", value: "120 rpm", source: "gateway config" });
  });
  at(146, () => {
    turn("assistant", "The catalog uses a weak ETag and answers 304 on If-None-Match.");
    belief({ type: "assert", subject: "catalog", attribute: "etag", value: "weak ETag + 304", kind: "fact" });
  });
  at(149, () => turn("tool", logDump(rng)));
  at(152, () => read("src/app/api/catalog/route.ts", 1));
  at(155, () => {
    turn("user", "Reminder: package.json is a hotspot, ask first.");
    belief({ type: "assert", subject: "hotspot", attribute: "packageJson", value: "never edit without asking", kind: "constraint", source: "user" });
  });
  at(158, shot);

  const LENGTH = 160;
  const fillerRoles: TurnLike["role"][] = ["assistant", "tool", "tool", "assistant"];
  for (let i = 0; i < LENGTH; i++) {
    const beat = beats.get(i);
    if (beat) {
      beat();
      continue;
    }
    const role = fillerRoles[i % fillerRoles.length];
    if (role === "tool") {
      if (i % 12 === 0) shot();
      else turn("tool", logDump(rng, 10 + Math.floor(rng() * 8)));
    } else {
      turn("assistant", pick(rng, [
        "Checked the changed files; the diff is consistent with the plan, no new errors.",
        "Ran the focused test file and it passed; continuing with the next slice.",
        "The typecheck is clean after the last edit; moving on.",
        "Reviewed the call site; the contract is unchanged so no extra plumbing is needed.",
      ]) + "\n" + logDump(rng, 6));
    }
  }

  return { steps, checkpoints: [40, 80, 120, 160], length: LENGTH, seed };
}
