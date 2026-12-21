import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { realpathSync, lstatSync } from "node:fs";
import path from "node:path";
import { lookup } from "node:dns/promises";
import https from "node:https";
import ip from "ipaddr.js";
import { digest, RunJournal } from "../persistence/journal";
export type TerminalOutcome = "VERIFIED" | "UNCERTAIN" | "FAILED";
export type CapabilityRequest = {
  id: string;
  capability:
    | "fs.read"
    | "fs.write"
    | "exec.run"
    | "net.fetch"
    | "browser.act"
    | "ui.control";
  target: string;
  riskTier: "T0" | "T1" | "T2";
  idempotencyKey: string;
  payload: Record<string, unknown>;
};
export type ExecutionEvidence = {
  outcome: TerminalOutcome;
  summary: string;
  recipe?: unknown;
};
export function sanitizeProxyPath(root: string, name: string) {
  if (!name || /[\\%:\0]/.test(name) || name.split("/").includes(".."))
    throw Error("Path escape rejected");
  let current = realpathSync(root);
  for (const part of name.split("/").filter(Boolean)) {
    current = path.join(current, part);
    if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink())
      throw Error("Symlink rejected");
  }
  return current;
}
export function assertSafeEgressUrl(raw: string, allow: string[] = []) {
  const u = new URL(raw);
  const h = u.hostname;
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    u.port ||
    !allow.includes(h) ||
    ip.isValid(h.replace(/[\[\]]/g, "")) ||
    !h.includes(".") ||
    /(\.local|\.internal|\.localhost|\.)$/.test(h)
  )
    throw Error("Egress denied");
  return u;
}
export function redactSecrets(s: string) {
  return s
    .replace(
      /(?:sk-|AIza|gh[pousr]_|github_pat_|xox[baprs]-|gsk_|Bearer\s+)[\w.\-+/=]+/gi,
      "[REDACTED]",
    )
    .replace(
      /((?:password|api[_-]?key|token|secret)["']?\s*[:=]\s*["']?)[^\s,"']+/gi,
      "$1[REDACTED]",
    );
}
export async function githubJson(raw: string) {
  const u = assertSafeEgressUrl(raw, ["api.github.com"]);
  const ips = await lookup(u.hostname, { all: true, family: 4 });
  if (
    !ips.length ||
    ips.some(({ address }) => ip.parse(address).range() !== "unicast")
  )
    throw Error("Non-public DNS answer");
  return new Promise<any>((resolve, reject) => {
    const req = https.get(
      u,
      {
        agent: false,
        family: 4,
        lookup: (_, __, cb) => cb(null, ips[0].address, 4),
        headers: {
          "User-Agent": "Winkit",
          Accept: "application/vnd.github+json",
        },
        signal: AbortSignal.timeout(12000),
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.destroy();
          reject(
            Error(
              `GitHub HTTP ${res.statusCode}. Check the public URL and rate limit.`,
            ),
          );
          return;
        }
        let body = "";
        res.setEncoding("utf8");
        res.on("error", reject);
        res.on("data", (s) => {
          body += s;
          if (body.length > 1500000) req.destroy(Error("Manifest too large"));
        });
        res.on("end", () => {
          try {
            resolve(JSON.parse(body));
          } catch {
            reject(Error("Invalid GitHub response"));
          }
        });
      },
    );
    req.on("error", reject);
  });
}
type Token = {
  tokenId: string;
  requestDigest: string;
  scope: string;
  expiresAt: number;
  signature: string;
};
export class CapabilityBroker {
  private journal: RunJournal;
  private key: Buffer;
  private root: string;
  private hosts: string[];
  constructor(journal: RunJournal, key: Buffer, root: string, hosts: string[] = []) {
    this.journal = journal; this.key = key; this.root = root; this.hosts = hosts;
    if (key.length < 32) throw Error("Missing signing key");
  }
  private sign(t: Omit<Token, "signature">) {
    return createHmac("sha256", this.key)
      .update(
        JSON.stringify([t.tokenId, t.scope, t.expiresAt, t.requestDigest]),
      )
      .digest("hex");
  }
  issueApproval(r: CapabilityRequest) {
    const t = {
      tokenId: randomUUID(),
      scope: r.capability,
      expiresAt: Date.now() + 300000,
      requestDigest: digest(r),
    };
    return { ...t, signature: this.sign(t) };
  }
  verifyApproval(r: CapabilityRequest, t: Token) {
    return (
      t.expiresAt > Date.now() &&
      t.scope === r.capability &&
      t.requestDigest === digest(r) &&
      typeof t.signature === "string" &&
      /^[a-f0-9]{64}$/.test(t.signature) &&
      timingSafeEqual(Buffer.from(t.signature), Buffer.from(this.sign(t))) &&
      this.journal.consume(t.tokenId)
    );
  }
  async execute(
    r: CapabilityRequest,
    opts: {
      approval?: Token;
      toolsDisabled?: boolean;
      approveEach?: boolean;
      runner: (target: string) => Promise<ExecutionEvidence>;
    },
  ): Promise<ExecutionEvidence> {
    if (
      !r.idempotencyKey ||
      !r.id ||
      !r.target ||
      ![
        "fs.read",
        "fs.write",
        "exec.run",
        "net.fetch",
        "browser.act",
        "ui.control",
      ].includes(r.capability) ||
      !["T0", "T1", "T2"].includes(r.riskTier)
    )
      throw Error("Invalid capability");
    const emit = (type: string, summary: string) =>
      this.journal.append(r.id, type, { summary, capability: r.capability });
    let target = r.target;
    const prior = this.journal.atomic(() => {
      emit("Tool.Received", r.capability);
      if (opts.toolsDisabled && r.capability !== "ui.control") {
        emit("Tool.Denied", "Tools disabled");
        return { outcome: "FAILED", summary: "Tools disabled by policy." };
      }
      if (r.capability.startsWith("fs."))
        target = sanitizeProxyPath(this.root, target);
      if (["net.fetch", "browser.act"].includes(r.capability))
        target = assertSafeEgressUrl(target, this.hosts).href;
      const p = this.journal.claim(r.idempotencyKey, digest(r));
      if (p !== undefined) {
        emit("Tool.Deduplicated", "Prior dispatch found");
        return (
          p ?? {
            outcome: "UNCERTAIN",
            summary: "Reconcile prior dispatch before retry.",
          }
        );
      }
      if (
        (opts.approveEach ||
          r.riskTier === "T2" ||
          ["exec.run", "browser.act", "fs.write"].includes(r.capability)) &&
        (!opts.approval || !this.verifyApproval(r, opts.approval))
      )
        throw Error("Approval required");
      emit("Tool.Dispatched", "Policy checks passed");
    });
    if (prior) return prior;
    let result: ExecutionEvidence;
    try {
      result = await opts.runner(target);
      result.summary = redactSecrets(result.summary);
    } catch {
      result = {
        outcome: "UNCERTAIN",
        summary: "Execution interrupted. Reconcile before retry.",
      };
    }
    this.journal.atomic(() => {
      this.journal.finish(r.idempotencyKey, result);
      emit("Tool.Completed", result.summary);
      this.journal.checkpoint(r.id, { outcome: result.outcome });
    });
    return result;
  }
}
