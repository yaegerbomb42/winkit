export * from "./registry.mjs";
export * from "./coding.mjs";
export * from "./search.mjs";
export * from "./computer.mjs";
export { builtinCatalog } from "./catalog.mjs";
import { ToolRegistry } from "./registry.mjs";
import { builtinCatalog } from "./catalog.mjs";
/** Registry preloaded with the full builtin catalog. */
export function createToolRegistry(opts = {}) {
  const reg = new ToolRegistry({ journal: opts.journal || null, now: opts.now });
  reg.registerAll(builtinCatalog({ root: opts.root, searchSources: opts.searchSources }));
  return reg;
}
