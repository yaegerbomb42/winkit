// Egress policy for computer sessions: none | allowlist | web | open.
//
// "web" is any public website and nothing private. Its sidecar is
// deploy/computer/egress-proxy.cjs, which resolves names itself and refuses
// private answers, so the DNS limit described below does not apply to it.
// "open" puts the desktop on the ordinary docker bridge, where it can also
// reach the host and other containers; avoid it.
//
// Allowlist policy:
// Enforcement model (honest): session containers attach ONLY to an
// internal docker network (no direct internet). The single way out is a
// tinyproxy sidecar on that network + a bridge network, configured with
// a default-deny filter file generated here. Sessions get http(s)_proxy
// env pointing at it. Apps that ignore proxy env simply have no route
// out — that is the point. Hosts not on the allowlist get 403 from the
// proxy. HONEST LIMIT: DNS is resolved by tinyproxy and the filter
// below matches hostnames/URLs only — tinyproxyFilter emits NO
// private-range deny rules (with FilterDefaultDeny the filter file is
// an allowlist, so IP-range lines would allow, not deny), so an
// allowlisted name rebinding to a private/metadata IP is NOT blocked
// on this path. Closing it needs the sidecar's egress firewalled from
// private ranges or a pinned-resolver proxy (the terminal sandbox
// proxy does pin; see daemon/tools/terminal.mjs). Queued on CEO-BOARD.
export const DEFAULT_ALLOWLIST = Object.freeze([
  "github.com", "api.github.com", "raw.githubusercontent.com",
  "registry.npmjs.org", "pypi.org", "files.pythonhosted.org",
  "deb.debian.org", "security.debian.org",
  "openrouter.ai", "generativelanguage.googleapis.com",
  "api.groq.com", "api.cerebras.ai", "api.z.ai",
  // Claude Code runs inside the desktop: API plus its browser sign-in.
  "api.anthropic.com", "claude.ai", "platform.claude.com", "console.anthropic.com",
]);

const HOST_RE = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

export function parseAllowlist(raw) {
  const list = Array.isArray(raw) ? raw : String(raw || "").split(/[,\s]+/);
  const out = [];
  for (const h of list) {
    const host = String(h).trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    if (!host) continue;
    if (!HOST_RE.test(host)) throw new Error(`invalid egress allowlist host: ${h}`);
    if (!out.includes(host)) out.push(host);
  }
  return out;
}

export function egressConfig(env = process.env) {
  const policy = String(env.WINKIT_COMPUTER_EGRESS || "allowlist").trim().toLowerCase();
  if (!["none", "allowlist", "web", "open"].includes(policy)) throw new Error("WINKIT_COMPUTER_EGRESS must be none|allowlist|web|open");
  const allowlist = policy === "allowlist"
    ? parseAllowlist(env.WINKIT_COMPUTER_EGRESS_ALLOWLIST ?? DEFAULT_ALLOWLIST.join(","))
    : [];
  if (policy === "allowlist" && !allowlist.length) throw new Error("egress=allowlist needs a non-empty allowlist (or use egress=none)");
  return {
    policy,
    allowlist,
    network: env.WINKIT_COMPUTER_NETWORK || "winkit-egress",
    proxyName: env.WINKIT_COMPUTER_PROXY || "winkit-egress-proxy",
    proxyPort: 8888,
  };
}

/** Is `host` allowed? Exact or *.suffix wildcard entries. */
export function hostAllowed(allowlist, host) {
  const h = String(host || "").toLowerCase().replace(/:\d+$/, "");
  return allowlist.some((e) => e.startsWith("*.") ? h.endsWith(e.slice(1)) && h !== e.slice(2) : h === e);
}

/**
 * tinyproxy filter file: default-deny, one anchored regex per host.
 *
 * tinyproxy 1.11.2 (FilterURLs On + FilterExtended On) matches the filter
 * regex against both CONNECT targets (`github.com:443`) and full proxy
 * request URLs (`http://github.com/foo`, `https://github.com:443/foo`),
 * using POSIX Extended Regular Expressions — hence `[0-9]+` for ports.
 * The optional scheme, `:port`, and `/path` suffixes therefore have to be
 * part of each line, anchored so suffix/prefix lookalikes
 * (`github.com.evil.com`, `evilgithub.com`, `http://evil.com/github.com`)
 * stay denied.
 */
export function tinyproxyFilter(allowlist) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const lines = allowlist.map((e) => e.startsWith("*.")
    ? `^(https?://)?([a-z0-9-]+\\.)*${esc(e.slice(2))}(:[0-9]+)?(/.*)?$`
    : `^(https?://)?${esc(e)}(:[0-9]+)?(/.*)?$`);
  return lines.join("\n") + "\n";
}

export function tinyproxyConf({ port = 8888, filterPath = "/etc/tinyproxy/filter" } = {}) {
  return [
    `Port ${port}`,
    "Listen 0.0.0.0",
    "Timeout 30",
    "MaxClients 64",
    "StartServers 2",
    "MinSpareServers 1",
    "MaxSpareServers 4",
    `Filter "${filterPath}"`,
    "FilterURLs On",
    "FilterDefaultDeny Yes",
    "FilterExtended On",
    "DisableViaHeader Yes",
    "ConnectPort 443",
    "ConnectPort 80",
    "",
  ].join("\n");
}

/** True when sessions live on the internal network and leave through the sidecar. */
export const usesProxy = (cfg) => cfg.policy === "allowlist" || cfg.policy === "web";

/** Proxy env injected into session containers. */
export function proxyEnv(cfg) {
  if (!usesProxy(cfg)) return {};
  const url = `http://${cfg.proxyName}:${cfg.proxyPort}`;
  return { http_proxy: url, https_proxy: url, HTTP_PROXY: url, HTTPS_PROXY: url, no_proxy: "localhost,127.0.0.1" };
}
