// Hosted API parity dispatcher: /api/* families the static dashboard calls
// via /winkit/api/*, answered by the daemon (no Next server hosted).
import { handle as sessions } from "./sessions.mjs";
import { handle as memory } from "./memory.mjs";
import { handle as skills } from "./skills.mjs";
import { handle as mcp } from "./mcp.mjs";
import { handle as connectors } from "./connectors.mjs";
import { handle as checkpoints } from "./checkpoints.mjs";
import { handle as timeline } from "./timeline.mjs";
import { handle as preview } from "./preview.mjs";

const FAMILIES = [sessions, memory, skills, mcp, connectors, checkpoints, timeline, preview];
export const HOSTED_API_PREFIXES = ["/api/sessions", "/api/memory", "/api/skills", "/api/mcp/config", "/api/connectors/", "/api/checkpoints", "/api/timeline", "/api/preview/ports", "/api/preview/proxy"];

export function createHostedApi(deps = {}) {
  return {
    async handle(input) {
      if (!input?.owner) return { status: 401, body: { error: "unauthorized" } };
      const query = input.query instanceof URLSearchParams ? input.query : new URLSearchParams(input.query || "");
      for (const fn of FAMILIES) {
        const r = await fn({ ...input, query, body: input.body ?? {} }, deps);
        if (r) return r;
      }
      return null;
    },
  };
}
