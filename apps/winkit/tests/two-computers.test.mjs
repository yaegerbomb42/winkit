import test from "node:test";
import assert from "node:assert/strict";
const c = await import("../src/lib/computerLens.ts");

// Fixture mirrors the merged #919 contract (docs/workspace-contracts.md
// "Two computers for admin"): admin, local picked but not online yet.
const adminCard = (over = {}) => ({
  kind: "vps-persistent",
  bothAvailable: true,
  selected: "local-byoc",
  active: "vps-persistent",
  choiceNote: "You picked this computer — paste the one command below to finish setup. Until it's online, work runs on your VPS computer, which stays ready either way.",
  choices: [
    {
      id: "vps-persistent", kind: "vps-persistent", title: "On your VPS",
      headline: "Always on, even when this computer is off.", state: "ready",
      available: true, selected: false, active: true,
      honestLabel: "Hardened container on the VPS — not a VM (no nested KVM on this host).",
      recommendedFor: "Long or overnight runs.",
      steps: ["Nothing to install."], permissions: ["Admin only."], limits: ["VPS files only."],
      install: null,
    },
    {
      id: "local-byoc", kind: "local-byoc", title: "On this computer",
      headline: "Use this computer. Paste one command, done.", state: "not-installed",
      available: true, selected: true, active: false,
      honestLabel: "Runs on your machine.",
      recommendedFor: "Work that needs this computer's files.",
      steps: ["Copy the command.", "Paste it in a terminal."],
      permissions: ["macOS may ask for folder access."], limits: ["Unsigned installer."],
      install: { os: "macos", label: "macOS", command: "curl -fsSL https://winkit.live/install.sh | bash -s -- --helper" },
    },
  ],
  ...over,
});

test("admin bothAvailable: two cards, selected vs active distinct, fallback honest", () => {
  const m = c.twoComputers(adminCard());
  assert.ok(m);
  assert.equal(m.selected, "local-byoc");
  assert.equal(m.active, "vps-persistent");
  assert.equal(m.fallback, true);
  assert.match(m.choiceNote, /Until it's online/);
  assert.equal(m.cards.length, 2);
  const [vps, local] = m.cards;
  assert.equal(vps.title, "On your VPS");
  assert.equal(vps.selected, false);
  assert.equal(vps.active, true);
  assert.equal(vps.command, null);
  assert.equal(local.title, "On this computer");
  assert.equal(local.selected, true);
  assert.equal(local.active, false);
  assert.match(local.command, /install\.sh/);
  assert.deepEqual(local.steps, ["Copy the command.", "Paste it in a terminal."]);
  assert.deepEqual(local.permissions, ["macOS may ask for folder access."]);
  assert.deepEqual(local.limits, ["Unsigned installer."]);
});

test("local online: active switches, no fallback, VPS still available", () => {
  const card = adminCard({ active: "local-byoc" });
  card.choices[0].active = false;
  card.choices[1].active = true;
  card.choices[1].state = "online";
  const m = c.twoComputers(card);
  assert.equal(m.active, "local-byoc");
  assert.equal(m.fallback, false);
  assert.equal(m.cards[0].available, true);
});

test("non-admin single choice hides the selector", () => {
  assert.equal(c.twoComputers({ bothAvailable: false, selected: "local-byoc", choices: [adminCard().choices[1]] }), null);
  assert.equal(c.twoComputers({ kind: "local-byoc" }), null);
  assert.equal(c.twoComputers(null), null);
  assert.equal(c.twoComputers(undefined), null);
  // bothAvailable claimed but only one usable card: never a fake selector
  assert.equal(c.twoComputers(adminCard({ choices: [adminCard().choices[0]] })), null);
});

test("malformed choices are dropped/sanitized, never rendered raw", () => {
  const card = adminCard();
  card.choices.push({ id: "evil", title: "x" }, null, "junk");
  card.choices[1].steps = ["ok", 42, null];
  const m = c.twoComputers(card);
  assert.equal(m.cards.length, 2);
  assert.deepEqual(m.cards[1].steps, ["ok"]);
});

test("invalid selected/active fall back to card flags, then VPS", () => {
  const m = c.twoComputers(adminCard({ selected: "bogus", active: "bogus" }));
  assert.equal(m.selected, "local-byoc"); // from choice.selected flag
  assert.equal(m.active, "vps-persistent"); // from choice.active flag
});

test("choice preference persists and parses strictly", () => {
  const mem = new Map();
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, v),
    removeItem: (k) => mem.delete(k),
  };
  assert.equal(c.loadComputerChoice(storage), null);
  c.saveComputerChoice(storage, "local-byoc");
  assert.equal(c.loadComputerChoice(storage), "local-byoc");
  c.saveComputerChoice(storage, "bogus");
  assert.equal(c.loadComputerChoice(storage), "local-byoc"); // invalid never stored
  mem.set(c.COMPUTER_CHOICE_KEY, "garbage");
  assert.equal(c.loadComputerChoice(storage), null);
  assert.equal(c.parseComputerChoice("vps-persistent"), "vps-persistent");
  assert.equal(c.parseComputerChoice(""), null);
});

test("setup path carries selected + probe, omits unknowns", () => {
  assert.equal(c.computerSetupPath("local-byoc"), "/computer/setup?selected=local-byoc");
  assert.equal(c.computerSetupPath(null), "/computer/setup");
  assert.equal(c.computerSetupPath("bogus"), "/computer/setup");
  assert.equal(
    c.computerSetupPath("vps-persistent", { installing: true, paired: false, online: true }),
    "/computer/setup?selected=vps-persistent&installing=true&online=true",
  );
});
