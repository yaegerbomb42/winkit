import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

// Isolate the daemon's home before importing it (imports have no side effects, but be safe).
process.env.WINKIT_HOME = process.env.WINKIT_HOME || tmp("winkit-test-home-");

export const daemon = await import("../public/winkit.mjs");
