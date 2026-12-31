/*
 * Pictures of the weapons, for looking them over:
 *   npm run sheet                     every sheet
 *   npm run sheet -- bare fits        only these
 *   ONLY=lmg,rail npm run sheet       only these weapons
 * They land in tests/e2e/output/weapons, which git ignores. Needs Playwright, like the browser tests; E2E_CHANNEL=chrome uses an installed Chrome.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "vite";
import { FIT_SLOTS, WEAPONS, packFit, partsFor, type Fit } from "@winkit/shared";
import type { Cell } from "../client/src/dev/sheet";

const { chromium } = createRequire(import.meta.url)("playwright"), OUT = new URL("../tests/e2e/output/weapons/", import.meta.url).pathname, only = process.env.ONLY?.split(","), guns = WEAPONS.map((g, weapon) => ({ g, weapon })).filter(({ g }) => !only || only.includes(g.id));
/** The n-th part in every place at once. */
const nth = (weapon: number, n: number): number => packFit(FIT_SLOTS.map((s) => { const p = partsFor(weapon, s); return p[n % p.length]!.id; }) as unknown as Fit);
const single = (weapon: number): Cell[] => FIT_SLOTS.flatMap((s, i) => partsFor(weapon, s).map((p) => ({ weapon, fit: p.id << (i * 4), view: "side" as const, label: `${WEAPONS[weapon]!.id}: ${p.name}` })));
const MOMENTS = [0.1, 0.2, 0.3, 0.45, 0.55, 0.65, 0.75, 0.85, 0.95];
const SHEETS: Record<string, () => [string, Cell[], number][]> = {
  bare: () => [["bare", guns.flatMap(({ g, weapon }): Cell[] => [{ weapon, view: "hip", label: g.name }, { weapon, view: "aim", label: `${g.name}, aimed` }, { weapon, view: "side", label: `${g.name}, model` }, { weapon, view: "far", label: `${g.name}, as others carry it` }]), 4]],
  fits: () => [["fits", guns.flatMap(({ g, weapon }): Cell[] => [0, 1, 2].flatMap((n): Cell[] => [{ weapon, fit: nth(weapon, n), view: "hip", label: `${g.name} ${n + 1}` }, { weapon, fit: nth(weapon, n), view: "aim", label: `${g.name} ${n + 1}, aimed` }])), 6]],
  others: () => [["others", guns.flatMap(({ g, weapon }): Cell[] => [0, 1, 2].map((n): Cell => ({ weapon, fit: nth(weapon, n), view: "far", label: `${g.name} ${n + 1}` }))), 6]],
  parts: () => guns.map(({ g, weapon }) => [`parts-${g.id}`, single(weapon), 5]),
  sights: () => [["sights", guns.flatMap(({ weapon }): Cell[] => partsFor(weapon, "optic").map((p) => ({ weapon, fit: p.id, view: "aim", label: `${WEAPONS[weapon]!.id}: ${p.name}` }))), 6]],
  loads: () => [["loads", guns.flatMap(({ g, weapon }): Cell[] => MOMENTS.map((reload) => ({ weapon, view: "hip", reload, label: `${g.id} ${Math.round(reload * 100)}%` }))), 9]],
  acts: () => [["acts", guns.flatMap(({ g, weapon }): Cell[] => [...[0.03, 0.1, 0.25, 0.4].map((shot): Cell => ({ weapon, view: "hip", shot, label: `${g.id} ${shot} s after a shot` })), ...[0.12, 0.25].map((up): Cell => ({ weapon, view: "hip", up, label: `${g.id} ${up} s after taking it up` })), ...[0.9, 2.3].map((look): Cell => ({ weapon, view: "hip", look, label: `${g.id} looked over, ${look} s` }))]), 8]],
};

const asked = process.argv.slice(2).filter((a) => a in SHEETS); mkdirSync(OUT, { recursive: true });
const server = await createServer({ root: new URL("../client", import.meta.url).pathname, server: { port: Number(process.env.SHEET_PORT ?? 5188), host: "127.0.0.1" }, logLevel: "error" }); await server.listen();
const browser = await chromium.launch({ channel: process.env.E2E_CHANNEL, args: ["--ignore-gpu-blocklist"] });
try {
  const page = await browser.newPage(), said: string[] = []; page.on("pageerror", (e: Error) => said.push(String(e))); page.on("console", (m: { type(): string; text(): string }) => { if (m.type() === "error" && !m.text().includes("404")) said.push(m.text()); });
  await page.goto(`${server.resolvedUrls!.local[0]}sheet.html`); await page.waitForFunction("window.sheet", undefined, { timeout: 90000 }).catch((e: Error) => { throw new Error([String(e), ...said].join("\n")); });
  for (const name of asked.length ? asked : Object.keys(SHEETS)) for (const [file, cells, across] of SHEETS[name]!()) {
    const url: string = await page.evaluate(`window.sheet(${JSON.stringify(cells)}, ${across})`); writeFileSync(`${OUT}${file}.jpg`, Buffer.from(url.slice(url.indexOf(",") + 1), "base64")); console.log(`${OUT}${file}.jpg`);
  }
  if (said.length) { console.error(said.slice(0, 10).join("\n")); process.exitCode = 1; }
} finally { await browser.close(); await server.close(); }
