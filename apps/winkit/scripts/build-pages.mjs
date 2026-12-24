import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

// Temporary stubs written during the static-export build, restored
// byte-identical afterwards (mirrors scripts/export-pages.mjs in the
// daemon source tree):
// - catalog-cache is a Next.js "use cache" boundary static export
//   cannot build.
// - capabilities-store is server-only and imports an API route handler,
//   which this script stashes — leaving it in place fails typecheck.
const CATALOG_STUB = `/**
 * TEMPORARY export stub written by scripts/build-pages.mjs: the real module
 * is a Next.js "use cache" boundary, which static export cannot build.
 * Restored byte-identical after the build; do not commit this version.
 */
import { aggregateCatalog, CATALOG_TAG, seedOnlySnapshot } from "./catalog-aggregator";
import type { CatalogSnapshot } from "./catalog-schema";

export { CATALOG_TAG };

export async function getAggregatedCatalog(): Promise<CatalogSnapshot> {
  try {
    return await aggregateCatalog();
  } catch (e) {
    return seedOnlySnapshot((e as Error).message);
  }
}
`;

const CAPABILITIES_STUB = `/**
 * TEMPORARY export stub written by scripts/build-pages.mjs: the real module
 * is server-only and imports an API route handler, which static export
 * stashes — leaving it in place fails the export typecheck. Its only
 * importer is that stashed route. Restored byte-identical after the build;
 * do not commit this version.
 */
export type AutoInstallOutcome = { ok: boolean };
export type ExecutorOpts = Record<string, unknown>;
const unavailable = (): never => { throw new Error("capabilities store is server-only (export stub)"); };
export function capabilitiesFile(): string { return unavailable(); }
export function loadCapabilityStore(): never { return unavailable(); }
export const capabilityCatalogFor = (): never[] => [];
export function vaultCredentialNames(): string[] { return []; }
export async function executeAutoInstall(): Promise<never> { return unavailable(); }
export async function executeCapabilityUninstall(): Promise<never> { return unavailable(); }
export function publishToStore(): never { return unavailable(); }
export function capabilityCatalogSummary(): never { return unavailable(); }
`;

if (IS_MAIN) {
  const root = path.resolve(import.meta.dirname, "..");
  const apiDir = path.join(root, "src", "app", "api");
  const apiBackup = path.join(root, ".api-pages-backup");
  // Dynamic route handler (reads request headers) — cannot static-export.
  const wellKnownDir = path.join(root, "src", "app", ".well-known");
  const wellKnownBackup = path.join(root, ".well-known-pages-backup");
  const stubs = [
    { file: path.join(root, "src", "lib", "catalog-cache.ts"), stub: CATALOG_STUB },
    { file: path.join(root, "src", "lib", "server", "capabilities-store.ts"), stub: CAPABILITIES_STUB },
  ];

  for (const backup of [apiBackup, wellKnownBackup]) {
    if (fs.existsSync(backup)) {
      throw new Error(`Backup dir already exists: ${backup}`);
    }
  }

  const hadApi = fs.existsSync(apiDir);
  if (hadApi) {
    fs.renameSync(apiDir, apiBackup);
  }
  const hadWellKnown = fs.existsSync(wellKnownDir);
  if (hadWellKnown) {
    fs.renameSync(wellKnownDir, wellKnownBackup);
  }
  for (const s of stubs) {
    s.original = fs.existsSync(s.file) ? fs.readFileSync(s.file) : null;
    if (s.original !== null) fs.writeFileSync(s.file, s.stub);
  }

  for (const stale of [".next/dev/types", ".next/types"]) {
    const p = path.join(root, stale);
    if (fs.existsSync(p)) {
      fs.rmSync(p, { recursive: true, force: true });
    }
  }

  try {
    const promoteRoot = process.argv.includes("--root");
    execSync("npx next build", {
      cwd: root,
      stdio: "inherit",
      env: {
        ...process.env,
        NEXT_EXPORT_PAGES: "true",
        ...(promoteRoot ? { NEXT_EXPORT_BASE_PATH: "" } : {}),
      },
    });
    if (promoteRoot) {
      // S1 promotion: dashboard export becomes the site root. Old
      // landing/studio lives at /landing/; root 404 stays the site's.
      const repoRoot = path.resolve(root, "..", "..");
      const out = path.join(root, "out");
      for (const name of fs.readdirSync(out)) {
        if (name.startsWith("404") || name.startsWith("_not-found")) continue;
        if (name === "winkit.mjs" || name === "winkit-companion.mjs") continue;
        fs.cpSync(path.join(out, name), path.join(repoRoot, name), {
          recursive: true,
          force: true,
        });
      }
      console.log("promoted dashboard export to repo root");
    }
  } finally {
    for (const s of stubs) {
      if (s.original !== null) fs.writeFileSync(s.file, s.original);
    }
    if (hadWellKnown && fs.existsSync(wellKnownBackup)) {
      fs.renameSync(wellKnownBackup, wellKnownDir);
    }
    if (hadApi && fs.existsSync(apiBackup)) {
      fs.renameSync(apiBackup, apiDir);
    }
  }

}
