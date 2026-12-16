import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

if (IS_MAIN) {
  const root = path.resolve(import.meta.dirname, "..");
  const apiDir = path.join(root, "src", "app", "api");
  const apiBackup = path.join(root, ".api-pages-backup");

  if (fs.existsSync(apiBackup)) {
    throw new Error(`Backup dir already exists: ${apiBackup}`);
  }

  const hadApi = fs.existsSync(apiDir);
  if (hadApi) {
    fs.renameSync(apiDir, apiBackup);
  }

  for (const stale of [".next/dev/types", ".next/types"]) {
    const p = path.join(root, stale);
    if (fs.existsSync(p)) {
      fs.rmSync(p, { recursive: true, force: true });
    }
  }

  try {
    execSync("npx next build", {
      cwd: root,
      stdio: "inherit",
      env: { ...process.env, NEXT_EXPORT_PAGES: "true" },
    });
  } finally {
    if (hadApi && fs.existsSync(apiBackup)) {
      fs.renameSync(apiBackup, apiDir);
    }
  }

}
