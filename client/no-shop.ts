import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import type { Plugin } from "vite";

/*
 * Games portals allow no shop of our own. Its code is left out of their builds already; this takes it out of the pages
 * that are only copied, and stops the build should anything be left.
 */
const PART = /[ \t]*<!-- shop -->[\s\S]*?<!-- \/shop -->\n?/g, READ = new Set([".html", ".js", ".css"]);
const TRACES = [/stripe\.com|\bStripe\b/, /skin crate/i, /\/shop\b/, /[?&]shop=/, /terms\.html/, /recovery code/i, /Buy a crate/i];
export const withoutShop = (html: string): string => html.replace(PART, "");
/** What is left of a shop in a text. */
export const shopTraces = (text: string): string[] => TRACES.flatMap((t) => t.exec(text)?.[0] ?? []);
export function cleanBuild(dir: string): void {
  rmSync(join(dir, "terms.html"), { force: true }); const privacy = join(dir, "privacy.html"); if (existsSync(privacy)) writeFileSync(privacy, withoutShop(readFileSync(privacy, "utf8")));
  const left = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => READ.has(extname(f))).flatMap((f) => shopTraces(readFileSync(join(dir, f), "utf8")).map((t) => `${f}: ${t}`));
  if (left.length) throw new Error(`The build for a games portal has traces of the shop: ${left.join(", ")}`);
}
export function noShop(): Plugin { let dir = ""; return { name: "winkit-no-shop", apply: "build", configResolved: (c) => { dir = join(c.root, c.build.outDir); }, closeBundle: () => { cleanBuild(dir); } }; }
