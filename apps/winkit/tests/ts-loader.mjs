// Lets node --test resolve extensionless relative TypeScript imports used by the Next.js sources.
const SRC = new URL("../src/", import.meta.url);

export async function resolve(specifier, context, nextResolve) {
  // Map the Next.js "@/" path alias onto src/ so route handlers can be tested directly.
  if (specifier === "next/cache" || specifier === "next/headers" || specifier === "next/server") specifier += ".js";
  if (specifier.startsWith("@/")) {
    const target = new URL(specifier.slice(2), SRC).href;
    for (const candidate of [target, target + ".ts", target + "/index.ts"]) {
      try {
        return await nextResolve(candidate, context);
      } catch {}
    }
    return nextResolve(target + ".ts", context);
  }
  try {
    return await nextResolve(specifier, context);
  } catch (err) {
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && !/\.[cm]?[jt]s$/.test(specifier)) {
      // TypeScript resolves "<dir>" to "<dir>/index.ts"; mirror it for tests that
      // import folder modules (e.g. src/db) through relative paths.
      try {
        return await nextResolve(specifier + ".ts", context);
      } catch {
        return nextResolve(specifier + "/index.ts", context);
      }
    }
    throw err;
  }
}
