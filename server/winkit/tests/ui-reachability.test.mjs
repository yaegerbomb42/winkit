import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

/* Audit guard (2026-12-13): ~30 workers shipped UI in a day; CampaignStudio
 * and SkillPackRunner landed unreachable and a TournamentPanel stub was dead
 * on arrival. Every component file must be imported by some other source
 * file, so a panel nobody can reach fails CI instead of rotting. */

const root = path.join(process.cwd(), "src");
const walk = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
const files = walk(root).filter((p) => /\.(ts|tsx)$/.test(p));
const text = new Map(files.map((p) => [p, fs.readFileSync(p, "utf8")]));

test("every component is reachable from another source file", () => {
  const components = files.filter((p) => p.includes(`${path.sep}components${path.sep}`) && p.endsWith(".tsx"));
  const dead = [];
  for (const p of components) {
    const base = path.basename(p, ".tsx");
    const importers = files.filter(
      (q) => q !== p && new RegExp(`from\\s+["'][^"']*/${base}["']`).test(text.get(q)),
    );
    if (importers.length === 0) dead.push(base);
  }
  // Workspace is the retired dashboard root; Shell replaced it. Delete this line with the old dashboard.
  const live = dead.filter((name) => name !== "Workspace");
  assert.deepEqual(live, [], `unreachable components: ${live.join(", ")}`);
});

test("settings Tools sections expose campaigns and skill packs", () => {
  const drawer = text.get(path.join(root, "components", "SettingsDrawer.tsx"));
  assert.match(drawer, /id: "campaigns", label: "Campaigns"/);
  assert.match(drawer, /id: "skillpacks", label: "Skill Packs"/);
  assert.match(drawer, /<CampaignStudio \/>/);
  assert.match(drawer, /<SkillPackRunner \/>/);
});


test("onboarding modal dismisses on Escape", () => {
  const onboarding = text.get(path.join(root, "components", "Onboarding.tsx"));
  assert.match(onboarding, /e\.key === "Escape"\) setFunnel\(dismissFunnel\(funnel\)\)/);
});
