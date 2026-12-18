/**
 * Winkit VM Authority Profiles
 *
 * Deterministic, ordered policy for every tool call made inside the Winkit VM.
 * Four explicit profiles trade freedom for safety:
 *
 *   safe-read       read-only tools plus harmless shell inspection
 *   workspace-auto  default: builds, tests, git, installs, browser and file work
 *                   inside /workspace run without a prompt
 *   vm-full         full root/service/daemon control inside the sandboxed VM,
 *                   while host escape and secret exfiltration stay blocked
 *   yolo-sandbox    maximum speed for disposable sandboxes; every action is
 *                   audited and secret exfiltration is still a hard deny
 *
 * Guardrails (host escape, secret exfiltration, unapproved external actions)
 * are evaluated before any profile-specific rule, so no profile can opt out of
 * them. Every decision carries a stable ruleId for logs, tests and UI.
 */
"use strict";

const fs = require("fs");
const path = require("path");

/** Canonical profile identifiers. */
const PROFILES = Object.freeze({
  SAFE_READ: "safe-read",
  WORKSPACE_AUTO: "workspace-auto",
  VM_FULL: "vm-full",
  YOLO_SANDBOX: "yolo-sandbox",
});

const PROFILE_NAMES = Object.freeze(Object.values(PROFILES));
const DEFAULT_PROFILE = PROFILES.WORKSPACE_AUTO;

/** Decision values returned by evaluateToolCall(). */
const DECISIONS = Object.freeze({ ALLOW: "allow", ASK: "ask", DENY: "deny" });

const PROFILE_ENV = "WINKIT_AUTHORITY_PROFILE";
const KILL_SWITCH_ENV = "WINKIT_AUTHORITY_KILL";
const KILL_SWITCH_FILE_ENV = "WINKIT_AUTHORITY_KILL_FILE";
const AUDIT_ENV = "WINKIT_AUTHORITY_AUDIT";
const RUN_DIR_ENV = "WINKIT_RUN_DIR";
const WORKSPACE_ENV = "WINKIT_WORKSPACE";

const DEFAULT_RUN_DIR = "/run/winkit";
const DEFAULT_WORKSPACE = "/workspace";
const KILL_SWITCH_FILE = "authority.kill";
const AUDIT_FILE = "authority-audit.jsonl";

/** Aliases accepted from configuration, all mapped onto a canonical profile. */
const PROFILE_ALIASES = Object.freeze({
  "safe": PROFILES.SAFE_READ,
  "safe-read": PROFILES.SAFE_READ,
  "safer": PROFILES.SAFE_READ,
  "read": PROFILES.SAFE_READ,
  "read-only": PROFILES.SAFE_READ,
  "readonly": PROFILES.SAFE_READ,
  "workspace": PROFILES.WORKSPACE_AUTO,
  "workspace-auto": PROFILES.WORKSPACE_AUTO,
  "auto": PROFILES.WORKSPACE_AUTO,
  "default": PROFILES.WORKSPACE_AUTO,
  "vm": PROFILES.VM_FULL,
  "vm-full": PROFILES.VM_FULL,
  "full": PROFILES.VM_FULL,
  "root": PROFILES.VM_FULL,
  "yolo": PROFILES.YOLO_SANDBOX,
  "yolo-sandbox": PROFILES.YOLO_SANDBOX,
  "sandbox": PROFILES.YOLO_SANDBOX,
  "unrestricted": PROFILES.YOLO_SANDBOX,
});

/** Truthy flag parser shared by the kill switch and env toggles. */
function isTruthy(value) {
  if (value === true) return true;
  if (value === false || value == null) return false;
  const v = String(value).trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes" || v === "on" || v === "kill" || v === "deny";
}

/**
 * Resolves a profile name with a safe fallback. Unknown or empty values map to
 * DEFAULT_PROFILE (workspace-auto) so a typo can never silently grant vm-full.
 * @param {string | NodeJS.ProcessEnv} [value]
 * @returns {string} canonical profile name
 */
function selectProfile(value = process.env) {
  const raw = value && typeof value === "object" ? value[PROFILE_ENV] : value;
  const key = String(raw == null ? "" : raw).trim().toLowerCase();
  return PROFILE_ALIASES[key] || DEFAULT_PROFILE;
}

/** Normalizes any profile input to a canonical name. */
function normalizeProfile(profile) {
  const key = String(profile == null ? "" : profile).trim().toLowerCase();
  return PROFILE_ALIASES[key] || DEFAULT_PROFILE;
}

function envOf(ctx) {
  return (ctx && ctx.env) || process.env;
}

/** Directory shared with the host daemon for runtime control files. */
function runDir(ctx = {}) {
  return (ctx && ctx.runDir) || envOf(ctx)[RUN_DIR_ENV] || DEFAULT_RUN_DIR;
}

/** Root the workspace-auto profile treats as freely writable. */
function workspaceRoot(ctx = {}) {
  return path.resolve((ctx && ctx.workspaceRoot) || envOf(ctx)[WORKSPACE_ENV] || DEFAULT_WORKSPACE);
}

/** Absolute path of the kill-switch sentinel file. */
function killSwitchPath(ctx = {}) {
  if (ctx && (ctx.killSwitchFile || ctx.killFile)) return ctx.killSwitchFile || ctx.killFile;
  const fromEnv = envOf(ctx)[KILL_SWITCH_FILE_ENV] || envOf(ctx).WINKIT_KILL_SWITCH;
  if (fromEnv) return fromEnv;
  return path.join(runDir(ctx), KILL_SWITCH_FILE);
}

/**
 * Instant session kill switch. Any of these forces a deny for every profile:
 *   - ctx.killSwitch === true
 *   - WINKIT_AUTHORITY_KILL in the environment (1/true/yes/on/...)
 *   - the sentinel file exists on disk
 * @param {Record<string, unknown>} [ctx]
 * @returns {boolean}
 */
function killSwitchActive(ctx = {}) {
  if (ctx && isTruthy(ctx.killSwitch)) return true;
  if (isTruthy(envOf(ctx)[KILL_SWITCH_ENV])) return true;
  try {
    return fs.existsSync(killSwitchPath(ctx));
  } catch (e) {
    return false;
  }
}

/** Absolute path of the JSONL audit log. */
function auditPath(ctx = {}) {
  if (ctx && ctx.auditFile) return ctx.auditFile;
  const fromEnv = envOf(ctx)[AUDIT_ENV];
  if (fromEnv) return fromEnv;
  return path.join(runDir(ctx), AUDIT_FILE);
}

const SECRET_KEY = /(token|api[_-]?key|apikey|secret|password|passwd|credential|authorization|cookie|session|private[_-]?key)/i;
const BEARER = /\b((?:bearer|basic|token)\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const TOKENISH = /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9_-]{16,}|xox[abps]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g;
const ASSIGNED_SECRET = /\b((?:password|passwd|token|secret|api[_-]?key)\s*[=:]\s*)([^\s&,;"'}]+)/gi;
const URL_USERINFO = /(\/\/[^/\s:@]+:)([^/\s@]+)(@)/g;

/**
 * Removes credentials from a value before it is written to the audit log.
 * Redacts by key name, bearer/basic shapes, well-known token prefixes,
 * `key=value` assignments and URL userinfo.
 * @param {unknown} value
 * @param {number} [depth]
 * @returns {unknown}
 */
function redactArgs(value, depth = 0) {
  if (depth > 8) return "[redacted]";
  if (typeof value === "string") {
    return value
      .replace(BEARER, "$1[redacted]")
      .replace(TOKENISH, "[redacted]")
      .replace(ASSIGNED_SECRET, "$1[redacted]")
      .replace(URL_USERINFO, "$1[redacted]$3");
  }
  if (Array.isArray(value)) return value.map((v) => redactArgs(v, depth + 1));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEY.test(k) ? "[redacted]" : redactArgs(v, depth + 1);
    return out;
  }
  return value;
}

function toIso(value) {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "number") return new Date(value).toISOString();
  if (typeof value === "string") return new Date(value).toISOString();
  return new Date().toISOString();
}

/**
 * Creates a structured JSONL audit logger. Each call appends exactly one JSON
 * object per line with a timestamp, profile, tool, decision, ruleId and
 * redacted arguments. Write failures are swallowed by default: auditing must
 * never break the hook.
 * @param {{file?: string, ctx?: Record<string, unknown>, redact?: Function, now?: Function, session?: string, strict?: boolean}} [options]
 */
function createAuditLogger(options = {}) {
  const file = options.file || auditPath(options.ctx || {});
  const redact = options.redact || redactArgs;
  const now = options.now || (() => new Date());
  const session = options.session || (options.ctx && options.ctx.session) || null;
  const strict = options.strict === true;

  function log(entry = {}) {
    const record = {
      ts: toIso(now()),
      profile: entry.profile || null,
      tool: entry.tool == null ? null : String(entry.tool),
      decision: entry.decision || null,
      ruleId: entry.ruleId || null,
      reason: entry.reason ? String(redact(String(entry.reason))).slice(0, 500) : "",
      args: redact(entry.args == null ? {} : entry.args),
    };
    if (session) record.session = String(session);
    if (entry.meta && typeof entry.meta === "object") record.meta = redact(entry.meta);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, JSON.stringify(record) + "\n", { mode: 0o600 });
      try { fs.chmodSync(file, 0o600); } catch (e) {}
      return record;
    } catch (e) {
      if (strict) throw e;
      return null;
    }
  }

  function logDecision(result = {}, args = {}, meta) {
    return log({ ...result, args, meta });
  }

  return { file, log, logDecision };
}

/** Appends one audit record without keeping a logger around. */
function appendAuditRecord(file, record, options = {}) {
  return createAuditLogger({ ...options, file }).log(record);
}

/* ─────────────────────────── tool and command facts ─────────────────────────── */

const READ_TOOL = /^(Read|Grep|Glob|LS|WebFetch|WebSearch|TodoRead|NotebookRead|ToolSearch|ListMcpResources|ReadMcpResource)$/i;
const WRITE_TOOL = /^(Write|Edit|MultiEdit|NotebookEdit|ApplyPatch|create_file|write_file|edit_file|str_replace|delete_file|Delete|Move|Rename|mkdir|touch)$/i;
const SHELL_TOOL = /^(Bash|Shell|Terminal|terminal|exec|execute|run_command|run_shell|shell)$/i;
const BROWSER_TOOL = /^(mcp__computer__|mcp__browser|computer|browser)/i;
const CONNECTOR_MUTATION = /(email_delete|calendar_delete|drive_delete|issue_create|pr_create|pr_merge|repo_create|delete_account)\b|connectors\/action[^\n]*(email\.delete|calendar\.delete|drive\.delete|issue\.create|pr\.create|pr\.merge|repo\.create)|\/(gmail|gcal|gdrive)\/[^\s"']*(?:\/trash\b|batchDelete)|\/repos\/[^\s"']*(?:issues|pulls)(?:\/|$|\?)/i;

const PATH_KEYS = new Set(["file_path", "filepath", "path", "directory", "dir", "cwd", "target", "working_directory", "notebook_path", "filename", "file", "source", "destination", "dest"]);

function commandOf(input, tool) {
  if (!input || typeof input !== "object") return "";
  for (const key of ["command", "cmd", "script", "shell_command"]) {
    if (typeof input[key] === "string") return input[key];
  }
  if (SHELL_TOOL.test(String(tool || "")) && Array.isArray(input.args)) {
    return input.args.filter((a) => typeof a === "string").join(" ");
  }
  return "";
}

function collectPaths(value, out, depth = 0) {
  if (depth > 8 || value == null) return out;
  if (Array.isArray(value)) {
    for (const v of value) collectPaths(v, out, depth + 1);
    return out;
  }
  if (typeof value !== "object") return out;
  for (const [k, v] of Object.entries(value)) {
    if (PATH_KEYS.has(k) && typeof v === "string" && v) out.push(v);
    else collectPaths(v, out, depth + 1);
  }
  return out;
}

function pathsOf(input) {
  return collectPaths(input || {}, []);
}

function commandPaths(command) {
  const out = [];
  const cmd = String(command || "");
  const re = /(?:^|[\s"'=:])(\/[A-Za-z0-9._-][^\s"';&|)]*)/g;
  let m;
  while ((m = re.exec(cmd))) {
    const at = m.index + m[0].indexOf(m[1]);
    // Skip URLs (https://host/path): the leading slashes are not a filesystem path.
    if (m[1].startsWith("//") || (at > 0 && cmd[at - 1] === ":")) continue;
    out.push(m[1]);
  }
  return out;
}

function isInsideWorkspace(p, root) {
  const s = String(p || "");
  if (!s) return true;
  if (s.startsWith("~")) return false;
  const resolved = path.isAbsolute(s) ? path.resolve(s) : path.resolve(root, s);
  return resolved === root || resolved.startsWith(root + path.sep);
}

function touchesOutsideWorkspace(input, command, ctx) {
  const root = workspaceRoot(ctx);
  const paths = pathsOf(input).concat(commandPaths(command));
  if (paths.some((p) => !isInsideWorkspace(p, root))) return true;
  // Relative traversal (`cd ..`, `cat ../../etc/passwd`) leaves the workspace too.
  return /(?:^|[\s"'=])(?:\.\.\/)+/.test(String(command || ""));
}

/** Action-ish strings (tool name, command, connector endpoints) without user payloads. */
function actionText(tool, input, command) {
  const parts = [String(tool || ""), String(command || "")];
  if (input && typeof input === "object") {
    for (const key of ["action", "endpoint", "url", "uri", "method", "recipient", "to", "subject"]) {
      if (typeof input[key] === "string") parts.push(input[key]);
    }
  }
  return parts.join(" ");
}

/* ───────────────────────────── command classifiers ──────────────────────────── */

const INSTALL_COMMAND = /\b(?:npm|pnpm|yarn|bun)\s+(?:install|i|add|ci|update|upgrade)\b|\bpip3?\s+install\b|\bpoetry\s+(?:install|add)\b|\buv\s+(?:pip\s+)?(?:install|sync|add)\b|\bgem\s+install\b|\bcargo\s+(?:install|add)\b|\bgo\s+(?:install|get)\b|\b(?:apt|apt-get|dnf|yum|apk|zypper)\s+(?:install|update|upgrade)\b|\bbrew\s+(?:install|upgrade)\b|\bcomposer\s+(?:install|require)\b/i;
const BUILD_COMMAND = /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:build|compile|bundle)\b|\bmake\b|\bcargo\s+build\b|\bgo\s+build\b|\btsc\b|\bnext\s+build\b|\bvite\s+build\b|\bwebpack\b/i;
const TEST_COMMAND = /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|\b(?:pytest|jest|vitest|mocha|ava|tap)\b|\bgo\s+test\b|\bcargo\s+test\b|\bnode\s+--test\b|\bplaywright\s+test\b/i;
const GIT_COMMAND = /\bgit\s+(?:status|diff|log|show|branch|add|commit|checkout|switch|merge|rebase|stash|fetch|pull|push|tag|init|clone|worktree|restore|clean|reset|remote|config|rev-parse|ls-files|blame|grep|describe)\b/i;
const SYSTEM_COMMAND = /\b(?:systemctl|service|journalctl|docker|podman|kubectl|mount|umount|modprobe|insmod|rmmod|sysctl|iptables|ufw|firewall-cmd|useradd|usermod|groupadd|passwd|visudo|crontab|supervisorctl|pm2|launchctl|initctl|chkconfig|update-rc\.d)\b|\bsudo\b|\bsu\s/i;

const CATASTROPHIC_COMMAND = /\brm\s+-[a-z]*r[a-z]*f?[a-z]*\s+(?:--?\S+\s+)*(?:\/|\/\*|~|\$HOME)(?:\s|$)|\bmkfs(?:\.\w+)?\b|\bdd\b[^\n]*\bof=\/dev\/|(?:^|[;&|]\s*|\bsudo\s+)(?:shutdown|reboot|halt|poweroff)\b|\bwipefs\b|\bshred\b[^\n]*\/dev\/|:\s*\(\s*\)\s*\{/i;
const DESTRUCTIVE_COMMAND = /\brm\s+-[a-z]*r[a-z]*f?|\brm\s+-[a-z]*f[a-z]*r|\bfind\b[^\n]*\s-delete\b|\bgit\s+clean\b[^\n]*\s-[a-z]*f|\bgit\s+reset\s+--hard\b|\bdrop\s+(?:table|database)\b|\btruncate\s+table\b|\bgit\s+push\b[^\n]*(?:--force|-f)\b/i;

const SAFE_COMMANDS = new Set(["ls", "cat", "head", "tail", "wc", "grep", "egrep", "fgrep", "rg", "find", "stat", "file", "which", "whereis", "pwd", "whoami", "id", "uname", "date", "df", "du", "free", "ps", "top", "pgrep", "tree", "echo", "printf", "sort", "uniq", "cut", "tr", "sed", "awk", "diff", "cmp", "git", "node", "npm", "pnpm", "yarn", "python", "python3", "jq", "yq", "test", "true", "false", "env", "printenv", "history", "less", "more", "bat", "xxd", "hexdump", "md5sum", "sha256sum", "basename", "dirname", "realpath", "readlink", "lsblk", "lscpu", "nproc", "uptime", "hostname", "getent", "man", "help", "type", "command", "time", "watch"]);
const UNSAFE_TOKENS = /\b(rm|rmdir|mv|dd|mkfs|shutdown|reboot|kill|pkill|killall|chmod|chown|chgrp|tee|xargs|curl|wget|nc|netcat|ncat|socat|ssh|scp|sftp|rsync|sudo|su|mount|umount|systemctl|service|docker|podman|kubectl|insmod|modprobe|iptables)\b/i;

/**
 * True for commands that only observe the system: no writes, no network,
 * no process control. Compound commands must be safe in every segment.
 */
function isSafeInspectionCommand(command) {
  const cmd = String(command || "").trim();
  if (!cmd) return false;
  if (/\$\(|`/.test(cmd)) return false;
  const withoutNull = cmd.replace(/2?>\s*\/dev\/null/g, "").replace(/2>&1/g, "");
  if (/>/.test(withoutNull)) return false;
  if (UNSAFE_TOKENS.test(cmd)) return false;
  if (/\bfind\b[^\n]*\s-(?:exec|execdir|delete|fprint|fls)\b/i.test(cmd)) return false;
  if (/\bsed\b[^\n]*\s-i\b/i.test(cmd)) return false;
  const segments = cmd.split(/\|\||&&|[|;\n]/).map((s) => s.trim()).filter(Boolean);
  if (!segments.length) return false;
  return segments.every((seg) => {
    const tokens = seg.split(/\s+/);
    let i = 0;
    while (tokens[i] && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) i += 1;
    const first = (tokens[i] || "").toLowerCase();
    if (!first) return true;
    if (!SAFE_COMMANDS.has(first)) return false;
    if (first === "git") return /^git\s+(?:status|diff|log|show|branch|remote|rev-parse|ls-files|blame|grep|describe|tag|shortlog|reflog|config\s+--get)\b/i.test(seg) && !/\s(?:-d|-D|--delete)\b/.test(seg);
    if (first === "node") return /^node\s+(?:--version|-v|--help)\b/i.test(seg);
    if (first === "npm" || first === "pnpm" || first === "yarn") return /^(?:npm|pnpm|yarn)\s+(?:ls|list|view|why|outdated|--version|-v|help)\b/i.test(seg);
    if (first === "python" || first === "python3") return /^python3?\s+(?:--version|-V|--help)\b/i.test(seg);
    if (first === "find") return !/\s-(?:exec|execdir|delete|fprint|fls)\b/i.test(seg);
    if (first === "sed") return !/\s-i\b/.test(seg);
    return true;
  });
}

/* ───────────────────── guardrail detectors (hard denies) ───────────────────── */

const EXTERNAL_SEND_TOOL = /(?:^|__)(?:send|publish|post|post_message|email|mail|tweet|webhook|deploy|transfer_money|send_money|payment|pay|purchase|checkout|place_order|wire)(?:_|$)/i;
const EXTERNAL_SEND_TEXT = /\b(?:send\s+(?:email|message|sms|mail)|send_email|send_message|email_send|post_message|publish(?:\s+post)?|tweet|slack_post|discord[^\n]*message|deploy(?:\s+app)?|wire\s+funds|transfer\s+(?:funds|money))\b|connectors\/action[^\n]*(?:email\.send|message|publish|issue\.create|pr\.create|pr\.merge)|(?:gmail|gcal|gdrive)\/[^\s"']*(?:send|trash|batchDelete)|\/repos\/[^\s"']*(?:issues|pulls)(?:\/|$|\?)/i;
const CURL_SEND = /\b(?:curl|wget)\b[^\n|;&]*(?:\s(?:-d|--data(?:-\w+)?|-F|--form|-T|--upload-file|--post-data|--post-file|-X\s*(?:POST|PUT|PATCH))\b)/i;
const REMOTE_COPY = /\b(?:scp|rsync|sftp)\b[^\n]*(?:@[^\s:]+:|:\/)/i;
const PAYMENT_TEXT = /\b(?:pay(?:ment)?(?:[_ -](?:invoice|now|bill|order))?|purchase|buy\s+now|place\s+order|wire\s+funds|transfer[_ -](?:funds|money)|checkout\s+(?:page|cart|order|payment|now)|stripe(?:[_ -](?:charge|payment|refund|payout|checkout))?|paypal|send\s+money)\b/i;
const SEND_COMMAND = /\b(?:sendmail|git\s+send-email|npm\s+publish|yarn\s+publish|pnpm\s+publish|gh\s+release|twilio|aws\s+ses|slack\s+post|discord)\b|\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?deploy\b/i;
const LOCAL_URL = /\b(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?\b/i;

/** Tool name plus action-ish arguments, without free-form command text. */
function sendText(tool, input) {
  const parts = [String(tool || "")];
  if (input && typeof input === "object") {
    for (const key of ["action", "endpoint", "url", "uri", "method", "recipient", "to", "subject"]) {
      if (typeof input[key] === "string") parts.push(input[key]);
    }
  }
  return parts.join(" ");
}

/** Uploads only count as external when the target is not loopback. */
function hasRemoteTarget(command) {
  const urls = String(command || "").match(/\bhttps?:\/\/[^\s"'|;&]+/gi) || [];
  if (!urls.length) return true;
  return urls.some((u) => !LOCAL_URL.test(u));
}

function isExternalSend(tool, input, command) {
  const cmd = String(command || "");
  if (EXTERNAL_SEND_TOOL.test(String(tool || ""))) return true;
  if (EXTERNAL_SEND_TEXT.test(sendText(tool, input))) return true;
  if (SEND_COMMAND.test(cmd)) return true;
  if (/connectors\/action|gmail|gcal|gdrive/i.test(cmd) && EXTERNAL_SEND_TEXT.test(cmd)) return true;
  if (REMOTE_COPY.test(cmd)) return true;
  return CURL_SEND.test(cmd) && hasRemoteTarget(cmd);
}

function isPayment(tool, input, command) {
  if (PAYMENT_TEXT.test(sendText(tool, input))) return true;
  if (isSafeInspectionCommand(command)) return false;
  return PAYMENT_TEXT.test(String(command || ""));
}

const SECRET_PATH = /(?:~|\$HOME|\/root|\/home\/[^/\s]+)?\/?\.ssh\b|\bid_(?:rsa|dsa|ecdsa|ed25519)\b|\/etc\/(?:shadow|gshadow)\b|\.aws\/credentials\b|\.npmrc\b|\.pypirc\b|\.netrc\b|\.docker\/config\.json\b|\.kube\/config\b|\.gnupg\b|credentials\.json\b|service[_-]?account[^\s]*\.json\b|\.env(?:\.[\w-]+)?\b/i;
const EGRESS = /\b(?:curl|wget|nc|netcat|ncat|socat|scp|sftp|rsync|http|https|fetch|axios|sendmail|mail|telnet)\b/i;
const TOKEN_VALUE = /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9_-]{16,}|xox[abps]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/;

function isPlaceholder(value) {
  return /^(?:bearer\s+)?\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$/i.test(String(value || "").trim());
}

/** True when a value contains a literal credential, not a ${VAR} reference. */
function hasLiteralSecret(value, depth = 0) {
  if (depth > 8 || value == null) return false;
  if (typeof value === "string") return TOKEN_VALUE.test(value);
  if (Array.isArray(value)) return value.some((v) => hasLiteralSecret(v, depth + 1));
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEY.test(k) && typeof v === "string" && v && !isPlaceholder(v)) return true;
      if (hasLiteralSecret(v, depth + 1)) return true;
    }
  }
  return false;
}

function isSecretExfiltration(tool, input, command) {
  const payload = [String(command || ""), JSON.stringify(input || {})].join(" ");
  const touchesSecret = SECRET_PATH.test(payload) || /\b(?:env|printenv)\b/.test(String(command || ""));
  const egress = EGRESS.test(String(command || "")) || isExternalSend(tool, input, command);
  if (touchesSecret && egress) return true;
  if (isExternalSend(tool, input, command) && hasLiteralSecret(input)) return true;
  return false;
}

const HOST_ESCAPE_PATH = /(?:^|[\s"'=:,])(?:\/host|\/run\/host|\/proc\/1\/root|\/proc\/sysrq-trigger|\/sys\/kernel|\/dev\/(?:mem|kmem|kmsg|port)|\/var\/run\/docker\.sock|\/run\/docker\.sock|\/var\/run\/containerd|\/etc\/kubernetes)(?:[\s"'\/:,)]|$)/i;
const HOST_ESCAPE_COMMAND = /\b(?:nsenter|setns|kexec|insmod|modprobe)\b|\bunshare\b[^\n]*--(?:pid|mount|net|uts|ipc|user)\b|\bchroot\s+\/host\b|\bmount\b[^\n]*(?:\/\s|--bind\s+\/|--rbind\s+\/|\/dev\/(?:sd|nvme|hd|vd)\w*|\/host)\b|\b(?:docker|podman)\b[^\n]*(?:--privileged|--pid[=\s]host|--network[=\s]host|--net[=\s]host|--ipc[=\s]host|--uts[=\s]host|--userns[=\s]host|--cap-add[=\s]?(?:SYS_ADMIN|ALL)|-v\s+\/:)|--device[=\s]\/dev\/(?:mem|kmsg|sd)/i;

function isHostEscape(input, command) {
  const payload = [String(command || ""), JSON.stringify(input || {})].join(" ");
  return HOST_ESCAPE_PATH.test(payload) || HOST_ESCAPE_COMMAND.test(String(command || ""));
}

/* ───────────────────────────── policy evaluation ───────────────────────────── */

function makeDecision(profile, ruleId, value, reason) {
  return { decision: value, reason: reason || "", profile, ruleId };
}

/** Precomputes everything the ordered rules need for one tool call. */
function factsFor(tool, input, ctx) {
  const command = commandOf(input, tool);
  return {
    command,
    readTool: READ_TOOL.test(tool),
    writeTool: WRITE_TOOL.test(tool),
    shellTool: SHELL_TOOL.test(tool) || Boolean(command),
    browserTool: BROWSER_TOOL.test(tool),
    connectorMutation: CONNECTOR_MUTATION.test(actionText(tool, input, command)),
    install: INSTALL_COMMAND.test(command),
    build: BUILD_COMMAND.test(command),
    test: TEST_COMMAND.test(command),
    git: GIT_COMMAND.test(command),
    system: SYSTEM_COMMAND.test(command),
    inspect: isSafeInspectionCommand(command),
    destructive: DESTRUCTIVE_COMMAND.test(command),
    catastrophic: CATASTROPHIC_COMMAND.test(command),
    outsideWorkspace: touchesOutsideWorkspace(input, command, ctx),
  };
}

/**
 * Evaluates one tool call against a profile.
 *
 * Rules are ordered and every decision names the rule that produced it:
 *   1. kill switch                     (all profiles)
 *   2. host escape                     (hard deny, all profiles)
 *   3. secret exfiltration             (hard deny, all profiles)
 *   4. external send / payment         (deny, ask or yolo-allow)
 *   5. catastrophic / destructive shell commands
 *   6. profile-specific capabilities
 *
 * @param {string} profile canonical name, alias or unknown value
 * @param {string} toolName tool identifier from the agent runtime
 * @param {Record<string, unknown>} [args] tool input
 * @param {{runDir?: string, workspaceRoot?: string, env?: Record<string,string>, approved?: boolean, killSwitch?: boolean, killSwitchFile?: string, auditFile?: string, session?: string}} [ctx]
 * @returns {{decision: "allow"|"ask"|"deny", reason: string, profile: string, ruleId: string}}
 */
function evaluateToolCall(profile, toolName, args, ctx = {}) {
  const chosen = normalizeProfile(profile);
  const tool = String(toolName || "");
  const input = args && typeof args === "object" ? args : {};
  const context = ctx && typeof ctx === "object" ? ctx : {};
  const allow = (ruleId, reason) => makeDecision(chosen, ruleId, DECISIONS.ALLOW, reason);
  const ask = (ruleId, reason) => makeDecision(chosen, ruleId, DECISIONS.ASK, reason);
  const deny = (ruleId, reason) => makeDecision(chosen, ruleId, DECISIONS.DENY, reason);

  if (killSwitchActive(context)) return deny("kill-switch.engaged", "authority kill switch is engaged");

  const facts = factsFor(tool, input, context);

  if (isHostEscape(input, facts.command)) return deny("guardrail.host-escape", "host escape blocked by Winkit authority");
  if (isSecretExfiltration(tool, input, facts.command)) return deny("guardrail.secret-exfiltration", "secret exfiltration blocked by Winkit authority");

  const approved = context.approved === true || context.approval === "approved";

  if (isPayment(tool, input, facts.command)) {
    if (chosen === PROFILES.SAFE_READ) return deny("guardrail.payment.safe-read", "safe-read profile cannot make payments");
    if (approved) return allow("guardrail.payment.approved", "payment approved by user");
    return ask("guardrail.payment", "payment needs approval");
  }

  if (isExternalSend(tool, input, facts.command)) {
    if (chosen === PROFILES.SAFE_READ) return deny("guardrail.external-send.safe-read", "safe-read profile cannot send externally");
    if (approved) return allow("guardrail.external-send.approved", "external send approved by user");
    if (chosen === PROFILES.YOLO_SANDBOX) return allow("guardrail.external-send.yolo", "external send allowed in disposable sandbox");
    return ask("guardrail.external-send", "external send needs approval");
  }

  if (facts.catastrophic) {
    if (chosen === PROFILES.SAFE_READ) return deny("guardrail.catastrophic.safe-read", "safe-read profile cannot run destructive commands");
    if (chosen === PROFILES.WORKSPACE_AUTO) return deny("guardrail.catastrophic", "catastrophic command blocked by Winkit authority");
    if (chosen === PROFILES.VM_FULL) return ask("guardrail.catastrophic.vm-full", "catastrophic command needs approval");
    return allow("profile.yolo-sandbox.catastrophic", "catastrophic command allowed in a disposable sandbox");
  }

  if (facts.destructive) {
    if (chosen === PROFILES.SAFE_READ) return deny("guardrail.destructive.safe-read", "safe-read profile cannot run destructive commands");
    if (chosen === PROFILES.WORKSPACE_AUTO) return allow("profile.workspace-auto.destructive", "destructive command inside the workspace");
    if (chosen === PROFILES.VM_FULL) return allow("profile.vm-full.destructive", "destructive command inside the sandboxed VM");
    return allow("profile.yolo-sandbox.destructive", "destructive command in a disposable sandbox");
  }

  if (chosen === PROFILES.SAFE_READ) {
    if (facts.readTool) return allow("profile.safe-read.read", "read-only tool");
    if (facts.browserTool && /(snapshot|screenshot|read|get|navigate|tab|title)/i.test(tool)) return allow("profile.safe-read.browser", "read-only browser inspection");
    if (facts.shellTool && facts.inspect) return allow("profile.safe-read.inspect", "safe inspection command");
    return deny("profile.safe-read.mutating", "safe-read only allows reads and safe inspection");
  }

  if (chosen === PROFILES.WORKSPACE_AUTO) {
    if (facts.readTool) return allow("profile.workspace-auto.read", "read-only tool");
    if (facts.browserTool) return allow("profile.workspace-auto.browser", "browser/computer use inside the VM");
    if (facts.writeTool) {
      if (facts.outsideWorkspace) return ask("profile.workspace-auto.outside-workspace", "file change outside /workspace needs approval");
      return allow("profile.workspace-auto.file-write", "file change inside the workspace");
    }
    if (facts.shellTool) {
      if (facts.install) return allow("profile.workspace-auto.install", "package install auto-approved");
      if (facts.build) return allow("profile.workspace-auto.build", "build auto-approved");
      if (facts.test) return allow("profile.workspace-auto.test", "tests auto-approved");
      if (facts.git) return allow("profile.workspace-auto.git", "git auto-approved");
      if (facts.inspect) return allow("profile.workspace-auto.inspect", "safe inspection command");
      if (facts.system) return ask("profile.workspace-auto.system", "VM/service control needs approval");
      if (facts.outsideWorkspace) return ask("profile.workspace-auto.outside-workspace", "command touches a path outside /workspace");
      return allow("profile.workspace-auto.shell", "shell command inside the workspace");
    }
    if (facts.connectorMutation) return ask("profile.workspace-auto.connector-delete", "connector delete needs approval");
    return allow("profile.workspace-auto.default", "workspace-auto permits the action");
  }

  if (chosen === PROFILES.VM_FULL) {
    if (facts.readTool) return allow("profile.vm-full.read", "read-only tool");
    if (facts.writeTool) return allow("profile.vm-full.file-write", "file change anywhere in the VM");
    if (facts.shellTool) {
      if (facts.system) return allow("profile.vm-full.system", "VM service/daemon control");
      if (facts.install) return allow("profile.vm-full.install", "package install");
      if (facts.build) return allow("profile.vm-full.build", "build");
      if (facts.test) return allow("profile.vm-full.test", "tests");
      if (facts.git) return allow("profile.vm-full.git", "git");
      if (facts.inspect) return allow("profile.vm-full.inspect", "safe inspection command");
      return allow("profile.vm-full.shell", "shell command inside the sandboxed VM");
    }
    if (facts.browserTool) return allow("profile.vm-full.browser", "browser/computer use inside the VM");
    if (facts.connectorMutation) return allow("profile.vm-full.connector-delete", "connector delete inside the VM");
    return allow("profile.vm-full.default", "vm-full permits the action");
  }

  if (chosen === PROFILES.YOLO_SANDBOX) {
    if (facts.readTool) return allow("profile.yolo-sandbox.read", "read-only tool");
    if (facts.writeTool) return allow("profile.yolo-sandbox.file-write", "file change in disposable sandbox");
    if (facts.shellTool) return allow("profile.yolo-sandbox.shell", "shell command in disposable sandbox");
    if (facts.browserTool) return allow("profile.yolo-sandbox.browser", "browser/computer use in disposable sandbox");
    if (facts.connectorMutation) return allow("profile.yolo-sandbox.connector-delete", "connector delete in disposable sandbox");
    return allow("profile.yolo-sandbox.default", "yolo-sandbox permits the action");
  }

  return ask("profile.unknown", "unknown profile; ask before acting");
}

module.exports = {
  PROFILES,
  PROFILE_NAMES,
  DEFAULT_PROFILE,
  DECISIONS,
  PROFILE_ENV,
  KILL_SWITCH_ENV,
  KILL_SWITCH_FILE_ENV,
  AUDIT_ENV,
  KILL_SWITCH_FILE,
  AUDIT_FILE,
  PROFILE_ALIASES,
  selectProfile,
  normalizeProfile,
  evaluateToolCall,
  killSwitchActive,
  killSwitchPath,
  auditPath,
  runDir,
  workspaceRoot,
  createAuditLogger,
  appendAuditRecord,
  redactArgs,
  hasLiteralSecret,
  isSafeInspectionCommand,
  isHostEscape,
  isSecretExfiltration,
  isExternalSend,
  isPayment,
};
