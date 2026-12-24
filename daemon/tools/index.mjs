export * from "./registry.mjs";
export * from "./result-budget.mjs";
export * from "./coding.mjs";
export * from "./search.mjs";
export * from "./computer.mjs";
export * from "./media.mjs";
export * from "./comms.mjs";
export * from "./calendar.mjs";
export * from "./monitor.mjs";
export * from "./docs.mjs";
export * from "./data.mjs";
export * from "./terminal.mjs";
export * from "./browser.mjs";
export { builtinCatalog, plannedToolIds } from "./catalog.mjs";
import { ToolRegistry, validateToolContract } from "./registry.mjs";
import { builtinCatalog } from "./catalog.mjs";
/** Registry preloaded with the full builtin catalog. */
export function createToolRegistry(opts = {}) {
  const catalog = builtinCatalog({
    root: opts.root, searchSources: opts.searchSources,
    mediaLibrary: opts.mediaLibrary, commsHub: opts.commsHub,
    calendar: opts.calendar, monitor: opts.monitor,
    browserDriver: opts.browserDriver, browserMemory: opts.browserMemory, fetchImpl: opts.fetchImpl,
  });
  for (const contract of catalog) {
    const err = validateToolContract(contract);
    if (err) throw new Error(`catalog contract ${contract?.id}: ${err}`);
  }
  const reg = new ToolRegistry({ journal: opts.journal || null, now: opts.now });
  reg.registerAll(catalog);
  return reg;
}

/**
 * Brain dispatch path: contract already validated at registration;
 * permission gate + journal happen inside registry.invoke.
 * Planned tools refuse honestly. Never invents a handler result.
 */
export async function dispatchRegisteredTool(registry, id, input = {}, opts = {}) {
  if (!registry || typeof registry.invoke !== "function") {
    return { outcome: "error", error: "tool registry unavailable", honest: true };
  }
  const tool = registry.get(id);
  if (!tool) return { outcome: "error", error: "unknown tool " + id, honest: true };
  const contractErr = validateToolContract(tool);
  if (contractErr) return { outcome: "error", error: "contract: " + contractErr, honest: true };
  return registry.invoke(id, input, opts);
}
