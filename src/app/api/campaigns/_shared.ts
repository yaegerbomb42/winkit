/**
 * Shared host-side helpers for the Campaign Studio routes: bounded repo file
 * reads (README / package.json only) and campaign summary shaping.
 */
import fs from "node:fs";
import path from "node:path";
import { briefFromRepo, campaignSummary, type BriefExtraction, type Campaign } from "@/lib/campaigns";
import { hostedMode } from "@/lib/providers/probe";

export const MAX_README_BYTES = 512 * 1024;
export const MAX_PACKAGE_BYTES = 128 * 1024;
const README_NAMES = ["README.md", "readme.md", "Readme.md", "README.markdown", "README.rst"];

export type RepoBriefInput = { readme?: string; packageJson?: string; warnings: string[] };

function readBounded(file: string, max: number): string | undefined {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size <= 0 || st.size > max) return undefined;
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

/**
 * Accepts pasted README/package.json text and/or a repo directory. Path reads
 * are refused in hosted mode and only ever open the two known files.
 */
export function repoBriefInput(body: Record<string, unknown>): RepoBriefInput {
  const repo = body.repo && typeof body.repo === "object" ? (body.repo as Record<string, unknown>) : {};
  const warnings: string[] = [];
  let readme = typeof repo.readme === "string" ? repo.readme.slice(0, MAX_README_BYTES) : undefined;
  let packageJson = typeof repo.packageJson === "string" ? repo.packageJson.slice(0, MAX_PACKAGE_BYTES) : undefined;
  const rawPath = typeof repo.path === "string" ? repo.path.trim() : "";
  if (rawPath && (!readme || !packageJson)) {
    if (hostedMode()) {
      warnings.push("Repo path reads are disabled in hosted mode; paste README/package.json instead.");
    } else {
      const dir = path.resolve(rawPath.replace(/^~(?=$|\/)/, process.env.HOME || "~"));
      try {
        if (!fs.statSync(dir).isDirectory()) throw new Error("not a directory");
        if (!readme) readme = README_NAMES.map((n) => readBounded(path.join(dir, n), MAX_README_BYTES)).find(Boolean);
        if (!packageJson) packageJson = readBounded(path.join(dir, "package.json"), MAX_PACKAGE_BYTES);
        if (!readme && !packageJson) warnings.push("No README.md or package.json found in that directory.");
      } catch {
        warnings.push("Repo path is not a readable directory.");
      }
    }
  }
  return { readme, packageJson, warnings };
}

export function extractBrief(input: RepoBriefInput): BriefExtraction | null {
  if (!input.readme && !input.packageJson) return null;
  return briefFromRepo({ readme: input.readme, packageJson: input.packageJson });
}

/** Compact row for the campaign list. */
export function campaignRow(c: Campaign) {
  const s = campaignSummary(c);
  return {
    id: c.id,
    name: c.name,
    tagline: c.brief.tagline,
    status: s.status,
    assets: s.assets,
    approved: s.byState.approved,
    exported: s.byState.exported,
    bestAngle: s.bestAngle,
    averageScore: s.averageScore,
    quota: s.quota,
    updatedAt: c.updatedAt,
    createdAt: c.createdAt,
  };
}
