import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

// S2: phase rail + inline approvals + receipt verdict on apps/winkit dashboard.
assert.ok(existsSync(new URL("../apps/winkit/src/lib/trajectoryPhase.ts", import.meta.url)), "trajectoryPhase lib exists");
const phase = read("apps/winkit/src/lib/trajectoryPhase.ts");
for (const s of ["Plan", "Work", "Checkpoint", "Proof", "derivePhase", "receiptVerdict", "UNCERTAIN"])
  assert.ok(phase.includes(s), `phase lib: ${s}`);
const log = read("apps/winkit/src/components/ActivityLog.tsx");
for (const s of ["PhaseRail", "ApprovalCard", "Approve", "Deny", "resolveApproval", "receiptVerdict"])
  assert.ok(log.includes(s), `ActivityLog: ${s}`);
const traj = read("apps/winkit/src/lib/trajectory.ts");
assert.ok(traj.includes("approvalId"), "projector carries approvalId");
const ws2 = read("apps/winkit/src/components/Workspace.tsx");
assert.ok(!ws2.includes("PreviewPane"), "center preview duplicate removed");
console.log("s2-trajectory ok");
