// tests/helpers/ts-resolve-hooks.mjs — ESM resolve hook so node --test can
// import engine sources that use Vite-style extensionless relative imports
// (e.g. `from "./audio"` -> audio.ts, `from "./geometry"` -> geometry.js).
// Registered by test files that import the engine; never run as a test
// itself (it lives in tests/helpers/, outside the `tests/*.mjs` glob).

import { pathToFileURL, fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import path from 'node:path';

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    const parentPath = fileURLToPath(context.parentURL);
    const base = path.resolve(path.dirname(parentPath), specifier);
    // A bare file wins over a same-named directory, matching Vite.
    for (const candidate of [base + '.ts', base + '.js', path.join(base, 'index.ts')]) {
      if (existsSync(candidate)) {
        return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
  }
  return nextResolve(specifier, context);
}
