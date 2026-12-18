import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const tmp = (prefix) => fs.mkdtempSync(path.join(tmpRoot(), prefix));

// macOS puts os.tmpdir() under /var/folders, and the installer intentionally
// refuses a --prefix inside /var. Prefer a tmp root the installer accepts.
function tmpRoot() {
  const dir = os.tmpdir();
  if (process.platform === "darwin" && (dir === "/var" || dir.startsWith("/var/"))) return "/tmp";
  return dir;
}

// Isolate the daemon's home before importing it (imports have no side effects, but be safe).
process.env.WINKIT_HOME = process.env.WINKIT_HOME || tmp("winkit-test-home-");

export const daemon = await import("../public/winkit.mjs");
