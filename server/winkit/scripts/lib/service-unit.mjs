/**
 * Daemon continuity prerequisites for Persistent Mode (helper lane support
 * only — the persistent engine/governor/UI belong to the second coordinator).
 *
 * Long-running trajectories need the local daemon to survive crashes and
 * reboots/logins. The default supervisor (local-service.mjs) deliberately
 * does not; `--keep-alive` opts into a per-user service unit:
 *   macOS: ~/Library/LaunchAgents/com.winkit.daemon.plist (launchd)
 *   Linux: ~/.config/systemd/user/winkit.service (systemd --user)
 * Both run the installed launcher (`<prefix>/bin/winkit start`), restart on
 * failure, and start at login. No root, no system-wide unit. Uninstall
 * removes the unit. Generators are pure; install/remove take exec seams.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const SERVICE_LABEL = "com.winkit.daemon";

const xmlEscape = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const shQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

export function launchdPlist({ prefix, nodePath = process.execPath }) {
  const launcher = path.join(prefix, "bin", "winkit");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${SERVICE_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/sh</string>
    <string>-c</string>
    <string>${xmlEscape(`${shQuote(launcher)} start`)}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>${xmlEscape(path.dirname(nodePath))}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin</string>
    <key>WINKIT_PREFIX</key><string>${xmlEscape(prefix)}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardOutPath</key><string>${xmlEscape(path.join(prefix, "logs", "service.log"))}</string>
  <key>StandardErrorPath</key><string>${xmlEscape(path.join(prefix, "logs", "service.log"))}</string>
</dict>
</plist>
`;
}

export function systemdUnit({ prefix, nodePath = process.execPath }) {
  const launcher = path.join(prefix, "bin", "winkit");
  return `[Unit]
Description=Winkit daemon (persistent mode continuity)
After=network.target

[Service]
Type=oneshot
RemainAfterExit=yes
Environment=WINKIT_PREFIX=${prefix}
Environment=PATH=${path.dirname(nodePath)}:/usr/local/bin:/usr/bin:/bin
ExecStart=/bin/sh -c "${launcher} start"
ExecStop=/bin/sh -c "${launcher} stop"

[Install]
WantedBy=default.target
`;
}

/** Where the unit lives per platform, or null when unsupported (win32: WSL). */
export function serviceUnitPath(platform, homeDir = os.homedir()) {
  if (platform === "darwin") return path.join(homeDir, "Library", "LaunchAgents", `${SERVICE_LABEL}.plist`);
  if (platform === "linux") return path.join(homeDir, ".config", "systemd", "user", "winkit.service");
  return null;
}

export function serviceCommands(platform, unitPath) {
  if (platform === "darwin") return {
    load: ["launchctl", ["load", "-w", unitPath]],
    unload: ["launchctl", ["unload", "-w", unitPath]],
  };
  if (platform === "linux") return {
    load: ["systemctl", ["--user", "daemon-reload"]],
    enable: ["systemctl", ["--user", "enable", "--now", "winkit.service"]],
    unload: ["systemctl", ["--user", "disable", "--now", "winkit.service"]],
  };
  return null;
}

/**
 * Install + load the keep-alive unit. deps: { platform, homeDir, exec }.
 * Idempotent: rewrites the unit and reloads. Fail-closed on win32/unknown.
 */
export function installKeepAlive({ prefix }, deps = {}) {
  const platform = deps.platform || process.platform;
  const unitPath = serviceUnitPath(platform, deps.homeDir || os.homedir());
  if (!unitPath) throw new Error(`keep-alive service is not supported on ${platform} (on Windows the daemon runs in WSL2; enable systemd there and re-run inside WSL)`);
  const exec = deps.exec;
  if (!exec) throw new Error("installKeepAlive needs an exec seam");
  try { if (fs.lstatSync(unitPath).isSymbolicLink()) throw new Error(`refusing symlinked service unit ${unitPath}`); } catch (e) { if (e.code !== "ENOENT") throw e; }
  fs.mkdirSync(path.dirname(unitPath), { recursive: true });
  const content = platform === "darwin" ? launchdPlist({ prefix }) : systemdUnit({ prefix });
  const tmp = `${unitPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, { mode: 0o644 });
  fs.renameSync(tmp, unitPath);
  const cmds = serviceCommands(platform, unitPath);
  if (platform === "darwin") exec(...cmds.unload); // ignore: may not be loaded yet
  const load = exec(...cmds.load);
  if (!load.ok && platform === "darwin") throw new Error(`launchctl load failed for ${unitPath}; load it manually: launchctl load -w ${unitPath}`);
  if (cmds.enable) {
    const enable = exec(...cmds.enable);
    if (!enable.ok) throw new Error(`systemctl --user enable failed; enable manually: systemctl --user enable --now winkit.service (unit at ${unitPath})`);
  }
  return { unitPath, platform };
}

/** Unload + remove the unit if present. Safe when absent. */
export function removeKeepAlive(deps = {}) {
  const platform = deps.platform || process.platform;
  const unitPath = serviceUnitPath(platform, deps.homeDir || os.homedir());
  if (!unitPath) return { removed: null };
  const cmds = serviceCommands(platform, unitPath);
  if (deps.exec && cmds?.unload) { try { deps.exec(...cmds.unload); } catch { /* already unloaded */ } }
  try {
    if (!fs.lstatSync(unitPath).isSymbolicLink()) fs.rmSync(unitPath, { force: true });
    return { removed: unitPath };
  } catch { return { removed: null }; }
}
