// VPS Winkit-only audit grading. Pure functions, no SSH: vps.mjs collects
// read-only evidence, this grades it. Report-first: nothing here deletes,
// stops, or edits anything on the VPS. Unknown evidence is UNCERTAIN/WARN,
// never a silent pass. Sanctioned personal infra (2026-12-22 personal-first
// pivot): litellm-pool container + ghcr.io/berriai/litellm image + 62.conf
// (litellm.winkit.live) are intentional; pool missing = FAIL by design so a
// dead default test endpoint turns deploy red instead of rotting silently.
import { VERDICT } from "./proof-core.mjs";

export const ALLOWED_CONTAINERS = ["winkit-runner", "traffic-controller", "litellm-pool"];
export const ALLOWED_PROXY_CONFS = ["55.conf", "60.conf", "61.conf", "62.conf"];
export const ALLOWED_PUBLIC_PORTS = [22, 80, 443];
const CRON_ALLOW = [/backup\.sh/, /certbot/, /letsencrypt/, /winkit/i, /sslip/i];
// SERTH daily auto-update (2026-12-27, approved by James): exactly this line,
// tagged "# serth-autoupdate". Fires at 10:00 and 11:00 UTC; the script itself
// only acts when it is 05:00 in America/Chicago.
const SERTH_AUTOUPDATE_CRON = /^\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+\/home\/ubuntu\/serth-autoupdate\.sh --cron >> \/home\/ubuntu\/Serth-deploy\.log 2>&1 # serth-autoupdate$/;

// SERTH game server (2026-12-27, approved by James): deployed separately from
// this repo, in ~/Serth on the VPS. Known optional infra: its absence is not a
// failure, and anything else extra is still flagged.
// container serth-serth-1 (compose project "serth"), image serth-serth,
// proxy host 63.conf (serth.147-224-158-118.sslip.io -> 172.17.0.1:2567),
// cron line tagged "# serth-renew" (already matched by /certbot/ and /sslip/i).
export const KNOWN_OPTIONAL_CONTAINERS = ["serth-serth-1"];
export const KNOWN_OPTIONAL_PROXY_CONFS = ["63.conf"];
const KNOWN_OPTIONAL_IMAGE_VOLUME_RE = /^serth-serth$/;

const check = (id, verdict, detail) => ({ id, verdict, detail });
const lines = (v) => (Array.isArray(v) ? v : String(v ?? "").split("\n")).map((s) => String(s).trim()).filter(Boolean);

// Persistent admin computer (2026-12-23): exactly one session container
// (winkit-computer-cs-*) + its egress proxy (+ optional screen proxy) are
// sanctioned. More than one session container = FAIL (single-computer
// invariant broken / orphan), never a silent pass.
const COMPUTER_SESSION_RE = /^winkit-computer-cs-[a-zA-Z0-9_.-]+$/;
const COMPUTER_SIDECARS = ["winkit-egress-proxy"];
const COMPUTER_SCREEN_RE = /^winkit-screen-cs-[a-zA-Z0-9_.-]+$/;

export function evaluateContainers(names) {
  const got = lines(names);
  if (!got.length) return check("containers", VERDICT.UNCERTAIN, "no container evidence collected");
  const sessions = got.filter((n) => COMPUTER_SESSION_RE.test(n));
  const extra = got.filter((n) => !ALLOWED_CONTAINERS.includes(n) && !KNOWN_OPTIONAL_CONTAINERS.includes(n)
    && !COMPUTER_SESSION_RE.test(n) && !COMPUTER_SIDECARS.includes(n) && !COMPUTER_SCREEN_RE.test(n));
  const missing = ALLOWED_CONTAINERS.filter((n) => !got.includes(n));
  if (extra.length) return check("containers", VERDICT.FAIL, `non-Winkit containers present: ${extra.join(", ")} (report only, remove deliberately)`);
  if (sessions.length > 1) return check("containers", VERDICT.FAIL, `multiple computer session containers (single persistent computer invariant): ${sessions.join(", ")}`);
  if (missing.length) return check("containers", VERDICT.FAIL, `expected containers missing: ${missing.join(", ")}`);
  return check("containers", VERDICT.PASS, sessions.length
    ? `only ${ALLOWED_CONTAINERS.join(" + ")} + persistent admin computer (${sessions[0]}) + egress proxy`
    : `only ${ALLOWED_CONTAINERS.join(" + ")}`);
}

export function evaluateListeners(addrs) {
  const got = lines(addrs);
  if (!got.length) return check("listeners", VERDICT.UNCERTAIN, "no listener evidence collected");
  const problems = [];
  for (const a of got) {
    const m = a.match(/^(.*):(\d+)$/);
    if (!m) continue;
    const host = m[1].replace(/^\[|\]$/g, "").replace(/%.*$/, "");
    const port = Number(m[2]);
    const loopback = /^127\.\d+\.\d+\.\d+$/.test(host) || host === "::1" || host === "localhost" || host.startsWith("172.17.") || host.startsWith("172.18.");
    if (port === 81 && !loopback) problems.push(`NPM admin :81 publicly bound (${a})`);
    else if (!loopback && !ALLOWED_PUBLIC_PORTS.includes(port)) problems.push(`unexpected public listener ${a}`);
  }
  if (problems.length) return check("listeners", VERDICT.FAIL, problems.join("; "));
  return check("listeners", VERDICT.PASS, `public ports subset of ${ALLOWED_PUBLIC_PORTS.join("/")}, daemon/admin not public`);
}

export function evaluateCron(entries) {
  const got = lines(entries).filter((l) => !l.startsWith("#"));
  if (!got.length) return check("cron", VERDICT.UNCERTAIN, "no crontab evidence (empty or unreadable)");
  const unknown = got.filter((l) => !CRON_ALLOW.some((re) => re.test(l)) && !SERTH_AUTOUPDATE_CRON.test(l));
  if (unknown.length) return check("cron", VERDICT.WARN ?? VERDICT.UNCERTAIN, `${unknown.length} unrecognized cron entr${unknown.length === 1 ? "y" : "ies"}: ${unknown[0].slice(0, 120)}`);
  return check("cron", VERDICT.PASS, `${got.length} known backup/cert/winkit cron entries`);
}

export function evaluateProxyConfs(names) {
  const got = lines(names).map((n) => n.split("/").pop());
  if (!got.length) return check("proxy", VERDICT.UNCERTAIN, "no proxy_host evidence collected");
  const extra = got.filter((n) => !ALLOWED_PROXY_CONFS.includes(n) && !KNOWN_OPTIONAL_PROXY_CONFS.includes(n));
  const missing = ALLOWED_PROXY_CONFS.filter((n) => !got.includes(n));
  if (missing.length) return check("proxy", VERDICT.FAIL, `expected proxy confs missing: ${missing.join(", ")} (never recreate 55.conf in NPM UI)`);
  if (extra.length) return check("proxy", VERDICT.WARN ?? VERDICT.UNCERTAIN, `extra proxy confs to review: ${extra.join(", ")}`);
  const serth = got.includes("63.conf") ? " + 63.conf (serth.147-224-158-118.sslip.io, SERTH)" : "";
  return check("proxy", VERDICT.PASS, "55.conf (sslip, hand-written) + 60/61.conf (winkit.live) + 62.conf (litellm.winkit.live pool)" + serth + " only");
}

export function evaluateDisk(pct) {
  const n = Number(String(pct ?? "").replace("%", ""));
  if (!Number.isFinite(n)) return check("disk", VERDICT.UNCERTAIN, "no disk evidence");
  if (n >= 90) return check("disk", VERDICT.FAIL, `disk ${n}% full`);
  if (n >= 80) return check("disk", VERDICT.WARN ?? VERDICT.UNCERTAIN, `disk ${n}% full — plan cleanup`);
  return check("disk", VERDICT.PASS, `disk ${n}% full`);
}

export function evaluateImagesVolumes({ images = [], volumes = [] } = {}) {
  const imgs = lines(images); const vols = lines(volumes);
  if (!imgs.length && !vols.length) return check("images-volumes", VERDICT.UNCERTAIN, "no image/volume evidence");
  const known = /(winkit|traffic|nginx|npm|node|certbot|letsencrypt|litellm|berriai)/i;
  const stray = [...imgs, ...vols].filter((n) => !known.test(n) && !KNOWN_OPTIONAL_IMAGE_VOLUME_RE.test(n));
  if (stray.length) return check("images-volumes", VERDICT.WARN ?? VERDICT.UNCERTAIN, `${stray.length} unrecognized image/volume names (report only): ${stray.slice(0, 5).join(", ")}`);
  return check("images-volumes", VERDICT.PASS, `${imgs.length} images, ${vols.length} volumes, all Winkit/proxy-shaped`);
}

/** evidence: {containers, listeners, cron, proxyConfs, diskPct, images, volumes} */
export function auditVps(evidence = {}) {
  const checks = [
    evaluateContainers(evidence.containers),
    evaluateListeners(evidence.listeners),
    evaluateCron(evidence.cron),
    evaluateProxyConfs(evidence.proxyConfs),
    evaluateDisk(evidence.diskPct),
    evaluateImagesVolumes(evidence),
  ];
  const verdict = checks.some((c) => c.verdict === VERDICT.FAIL) ? VERDICT.FAIL
    : checks.some((c) => c.verdict === VERDICT.UNCERTAIN) ? VERDICT.UNCERTAIN : VERDICT.PASS;
  return { verdict, checks };
}

export function formatAudit({ verdict, checks }) {
  const label = { [VERDICT.PASS]: "PASS", [VERDICT.FAIL]: "FAIL", [VERDICT.UNCERTAIN]: "UNCERTAIN", [VERDICT.SKIP]: "SKIP" };
  return [...checks.map((c) => `${label[c.verdict] ?? c.verdict} ${c.id}: ${c.detail}`),
    `vps-audit: ${label[verdict] ?? verdict} (report-first; nothing was changed)`].join("\n");
}
