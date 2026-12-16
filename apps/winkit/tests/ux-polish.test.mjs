import test from "node:test";
import assert from "node:assert/strict";

const timeline = await import("../src/lib/timeline.ts");
const panes = await import("../src/lib/panes.ts");
const errors = await import("../src/lib/errorInfo.ts");

/* ── timeline export ── */

const ENTRIES = [
  { id: 1, kind: "user", tag: "you", text: "fix the login bug", at: 1_700_000_000_000 },
  { id: 2, kind: "bash", tag: "bash", text: "npm test", detail: "3 failing", err: true, at: 1_700_000_065_000 },
  {
    id: 3, kind: "checkpoint", tag: "checkpoint", text: "Turn checkpoint", at: 1_700_000_120_000,
    checkpoint: { preSha: "aaaaaaaabbbb", postSha: "ccccccccdddd", filesChanged: 2, insertions: 10, deletions: 3 },
  },
  { id: 4, kind: "status", tag: "exit", text: "agent exited (code 0)" }, // hydrated, no timestamp
];
const STATS = { tools: 5, tokens: 1234, cost: 0.42, turns: 2, elapsedMs: 120_000 };

test("buildTimeline stamps ISO times, offsets, and kind counts in order", () => {
  const t = timeline.buildTimeline(ENTRIES, { exportedAt: 1_700_000_200_000, stats: STATS });
  assert.equal(t.entryCount, 4);
  assert.deepEqual(t.countsByKind, { user: 1, bash: 1, checkpoint: 1, status: 1 });
  assert.equal(t.entries[0].offsetMs, 0);
  assert.equal(t.entries[1].offsetMs, 65_000);
  assert.equal(t.entries[1].err, true);
  assert.equal(t.entries[3].at, null);
  assert.equal(t.entries[3].offsetMs, null);
  assert.equal(t.startedAt, new Date(1_700_000_000_000).toISOString());
  assert.equal(JSON.parse(timeline.timelineJson(ENTRIES, { exportedAt: 0 })).app, "winkit");
});

test("timelineMarkdown renders a readable replay with checkpoints and errors", () => {
  const md = timeline.timelineMarkdown(ENTRIES, { exportedAt: 1_700_000_200_000, stats: STATS });
  assert.match(md, /^# Winkit session timeline/);
  assert.match(md, /fix the login bug/);
  assert.match(md, /\(\+1:05\) · bash · error/);
  assert.match(md, /> ↳ 3 failing/);
  assert.match(md, /Checkpoint: 2 files changed \(\+10 −3\) · cccccccc/);
  assert.match(md, /## --:--:-- · exit\n\nagent exited/);
  assert.match(md, /Cost: \$0\.42/);
  assert.equal(timeline.timelineMarkdown([], { exportedAt: 0 }).includes("Entries: 0"), true);
});

test("timelineFilename is sortable and extension-correct", () => {
  assert.match(timeline.timelineFilename(1_700_000_000_000, "json"), /^winkit-session-\d{8}-\d{6}\.json$/);
  assert.match(timeline.timelineFilename(1_700_000_000_000, "md"), /\.md$/);
});

/* ── pane layout math ── */

test("clampLayout enforces min/max, defaults, and the outer-column caps", () => {
  assert.deepEqual(panes.clampLayout(null), panes.DEFAULT_LAYOUT);
  assert.equal(panes.clampLayout({ sidebar: 10 }).sidebar, 240);
  assert.equal(panes.clampLayout({ sidebar: 9999 }).sidebar, 560);
  // Outer columns are also capped so the center VM stage keeps MIN_CENTER_WIDTH.
  const narrow = panes.clampLayout({ sidebar: 560 }, 1000);
  assert.ok(narrow.sidebar <= 450);
  assert.ok(narrow.sidebar + narrow.grid <= 1000 - panes.MIN_CENTER_WIDTH - 28, JSON.stringify(narrow));
  const defaults = panes.clampLayout(null, 1024);
  assert.ok(defaults.sidebar + defaults.grid <= 1024 - panes.MIN_CENTER_WIDTH - 28, JSON.stringify(defaults));
  const wideEnough = panes.clampLayout(null, 1800);
  assert.deepEqual(wideEnough, panes.DEFAULT_LAYOUT);
  assert.equal(panes.clampLayout({ grid: 10 }).grid, 320);
  assert.equal(panes.clampLayout({ grid: 9999 }).grid, 900);
  const wideGrid = panes.clampLayout({ grid: 900 }, 1000);
  assert.ok(wideGrid.grid <= 550);
  assert.ok(wideGrid.sidebar + wideGrid.grid <= 1000 - panes.MIN_CENTER_WIDTH - 28);
  assert.equal(panes.clampLayout({ col: 0 }).col, 0.28);
  assert.equal(panes.clampLayout({ row: Number.NaN }).row, 0.5);
});

test("drag math converts pixel deltas to clamped sizes", () => {
  assert.equal(panes.sidebarFromDrag(360, 40), 400);
  assert.equal(panes.sidebarFromDrag(360, -400), 240);
  // The grid handle sits on the VM|grid boundary: dragging left widens the grid.
  assert.equal(panes.gridFromDrag(560, -40), 600);
  assert.equal(panes.gridFromDrag(560, 40), 520);
  assert.equal(panes.fractionFromDrag(0.5, 100, 1000, panes.LAYOUT_LIMITS.col), 0.6);
  assert.equal(panes.fractionFromDrag(0.5, -900, 1000, panes.LAYOUT_LIMITS.col), 0.28);
  assert.equal(panes.fractionFromDrag(0.5, 100, 0, panes.LAYOUT_LIMITS.col), 0.5, "unknown container is a no-op");
});

test("persisted layout round-trips and corrupt data falls back to default", () => {
  const layout = { sidebar: 420, grid: 640, col: 0.6, row: 0.45 };
  assert.deepEqual(panes.parseLayout(panes.serializeLayout(layout)), layout);
  assert.deepEqual(panes.parseLayout("not json"), panes.DEFAULT_LAYOUT);
  assert.deepEqual(panes.parseLayout(null), panes.DEFAULT_LAYOUT);
  assert.deepEqual(panes.parseLayout('{"sidebar":"wide","col":9}'), { ...panes.DEFAULT_LAYOUT, col: 0.72 });
  assert.equal(panes.trackPair(0.5), "0.5000fr 0.5000fr");
});

/* ── error classification ── */

test("classifyError maps raw failures to kind, headline, and recovery actions", () => {
  assert.equal(errors.classifyError("Daemon unreachable").kind, "daemon-unreachable");
  assert.equal(errors.classifyError("Hosted VPS unreachable").kind, "daemon-unreachable");
  assert.equal(errors.classifyError("401 unauthorized").kind, "auth-expired");
  assert.equal(errors.classifyError("Docker daemon is not running").kind, "docker-unavailable");
  assert.equal(errors.classifyError("invalid x-api-key").kind, "validation");
  assert.equal(errors.classifyError("rate limit exceeded (429)").kind, "rate-limited");
  assert.equal(errors.classifyError("image build failed", "vm-boot").kind, "vm-boot-failed");
  assert.equal(errors.classifyError("something odd").kind, "unknown");
  assert.equal(errors.classifyError("something odd").detail, "something odd");
  // exactly one primary recovery action per classification
  for (const raw of ["Daemon unreachable", "401 unauthorized", "image build failed"]) {
    assert.equal(errors.classifyError(raw).actions.filter((a) => a.kind === "primary").length, 1);
  }
  // legacy adapter preserves the pre-41 shape for un-migrated callers
  assert.equal(errors.classifyErrorLegacy("Daemon unreachable").action, "reconnect");
  assert.equal(errors.classifyErrorLegacy("401 unauthorized").action, "open-compute");
});

test("linkErrorInfo covers link states and stays silent when healthy", () => {
  assert.equal(errors.linkErrorInfo("online"), null);
  assert.equal(errors.linkErrorInfo("offline").kind, "daemon-unreachable");
  assert.equal(errors.linkErrorInfo("unpaired").actions[0].label, "Connect compute");
  assert.equal(errors.linkErrorInfo("auth").kind, "auth-expired");
  assert.equal(errors.linkErrorInfo("online", "Docker is not running").kind, "docker-unavailable");
  assert.equal(errors.legacyLinkErrorInfo("auth").kind, "auth");
});
