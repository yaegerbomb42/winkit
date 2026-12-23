# Third-Party Notices

Winkit is MIT-licensed (see LICENSE). It bundles the open-source packages
below, pinned by exact version and integrity hash in
`apps/winkit/package-lock.json` and `server/winkit/package-lock.json`.
Each package remains under its own license; weak-copyleft (LGPL/MPL/CC-BY)
packages ship unmodified under recorded reviews in
`ops/scripts/lib/oss-attribution.mjs`. Regenerate with
`node ops/scripts/oss-notices.mjs --write`; CI freshness + license policy
via `node ops/scripts/oss-notices.mjs --check`.

542 packages (80 prod, 462 dev-only).

manifest-sha256: 5d575c88af920ed4943ce670c6d69c70111a7d03cbabdfc7477f574a6a1f4582

| Package | Version | License | Scope | Trees |
|---|---|---|---|---|
| @alloc/quick-lru | 5.3.0 | MIT | dev | apps, server |
| @babel/code-frame | 7.29.17 | MIT | dev | apps, server |
| @babel/compat-data | 7.29.17 | MIT | dev | apps, server |
| @babel/core | 7.29.19 | MIT | dev | apps, server |
| @babel/generator | 7.29.19 | MIT | dev | apps, server |
| @babel/helper-compilation-targets | 7.29.17 | MIT | dev | apps, server |
| @babel/helper-globals | 7.29.17 | MIT | dev | apps, server |
| @babel/helper-module-imports | 7.29.17 | MIT | dev | apps, server |
| @babel/helper-module-transforms | 7.29.17 | MIT | dev | apps, server |
| @babel/helper-string-parser | 7.29.17 | MIT | dev | apps, server |
| @babel/helper-validator-identifier | 7.29.17 | MIT | dev | apps, server |
| @babel/helper-validator-option | 7.29.17 | MIT | dev | apps, server |
| @babel/helpers | 7.29.19 | MIT | dev | apps, server |
| @babel/parser | 7.29.19 | MIT | dev | apps, server |
| @babel/template | 7.29.17 | MIT | dev | apps, server |
| @babel/traverse | 7.29.18 | MIT | dev | apps, server |
| @babel/types | 7.29.18 | MIT | dev | apps, server |
| @drizzle-team/brocli | 0.10.2 | Apache-2.0 | dev | apps, server |
| @emnapi/core | 1.6.0 | MIT | dev | server |
| @emnapi/runtime | 1.6.0 | MIT | dev | server |
| @emnapi/runtime | 1.11.3 | MIT | prod | apps, server |
| @emnapi/wasi-threads | 1.1.0 | MIT | dev | server |
| @esbuild-kit/core-utils | 3.3.2 | MIT | dev | apps, server |
| @esbuild-kit/esm-loader | 2.6.5 | MIT | dev | apps, server |
| @esbuild/aix-ppc64 | 0.25.12 | MIT | dev | apps, server |
| @esbuild/aix-ppc64 | 0.28.2 | MIT | dev | apps, server |
| @esbuild/android-arm | 0.18.20 | MIT | dev | apps |
| @esbuild/android-arm | 0.25.12 | MIT | dev | apps, server |
| @esbuild/android-arm | 0.28.2 | MIT | dev | apps, server |
| @esbuild/android-arm64 | 0.18.20 | MIT | dev | apps |
| @esbuild/android-arm64 | 0.25.12 | MIT | dev | apps, server |
| @esbuild/android-arm64 | 0.28.2 | MIT | dev | apps, server |
| @esbuild/android-x64 | 0.18.20 | MIT | dev | apps |
| @esbuild/android-x64 | 0.25.12 | MIT | dev | apps, server |
| @esbuild/android-x64 | 0.28.2 | MIT | dev | apps, server |
| @esbuild/darwin-arm64 | 0.18.20 | MIT | dev | apps |
| @esbuild/darwin-arm64 | 0.25.12 | MIT | dev | apps, server |
| @esbuild/darwin-arm64 | 0.28.2 | MIT | dev | apps, server |
| @esbuild/darwin-x64 | 0.18.20 | MIT | dev | apps |
| @esbuild/darwin-x64 | 0.25.12 | MIT | dev | apps, server |
| @esbuild/darwin-x64 | 0.28.2 | MIT | dev | apps, server |
| @esbuild/freebsd-arm64 | 0.18.20 | MIT | dev | apps |
| @esbuild/freebsd-arm64 | 0.25.12 | MIT | dev | apps, server |
| @esbuild/freebsd-arm64 | 0.28.2 | MIT | dev | apps, server |
| @esbuild/freebsd-x64 | 0.18.20 | MIT | dev | apps |
| @esbuild/freebsd-x64 | 0.25.12 | MIT | dev | apps, server |
| @esbuild/freebsd-x64 | 0.28.2 | MIT | dev | apps, server |
| @esbuild/linux-arm | 0.18.20 | MIT | dev | apps |
| @esbuild/linux-arm | 0.25.12 | MIT | dev | apps, server |
| @esbuild/linux-arm | 0.28.2 | MIT | dev | apps, server |
| @esbuild/linux-arm64 | 0.18.20 | MIT | dev | apps |
| @esbuild/linux-arm64 | 0.25.12 | MIT | dev | apps, server |
| @esbuild/linux-arm64 | 0.28.2 | MIT | dev | apps, server |
| @esbuild/linux-ia32 | 0.18.20 | MIT | dev | apps |
| @esbuild/linux-ia32 | 0.25.12 | MIT | dev | apps, server |
| @esbuild/linux-ia32 | 0.28.2 | MIT | dev | apps, server |
| @esbuild/linux-loong64 | 0.18.20 | MIT | dev | apps |
| @esbuild/linux-loong64 | 0.25.12 | MIT | dev | apps, server |
| @esbuild/linux-loong64 | 0.28.2 | MIT | dev | apps, server |
| @esbuild/linux-mips64el | 0.18.20 | MIT | dev | apps |
| @esbuild/linux-mips64el | 0.25.12 | MIT | dev | apps, server |
| @esbuild/linux-mips64el | 0.28.2 | MIT | dev | apps, server |
| @esbuild/linux-ppc64 | 0.18.20 | MIT | dev | apps |
| @esbuild/linux-ppc64 | 0.25.12 | MIT | dev | apps, server |
| @esbuild/linux-ppc64 | 0.28.2 | MIT | dev | apps, server |
| @esbuild/linux-riscv64 | 0.18.20 | MIT | dev | apps |
| @esbuild/linux-riscv64 | 0.25.12 | MIT | dev | apps, server |
| @esbuild/linux-riscv64 | 0.28.2 | MIT | dev | apps, server |
| @esbuild/linux-s390x | 0.18.20 | MIT | dev | apps |
| @esbuild/linux-s390x | 0.25.12 | MIT | dev | apps, server |
| @esbuild/linux-s390x | 0.28.2 | MIT | dev | apps, server |
| @esbuild/linux-x64 | 0.18.20 | MIT | dev | apps |
| @esbuild/linux-x64 | 0.25.12 | MIT | dev | apps, server |
| @esbuild/linux-x64 | 0.28.2 | MIT | dev | apps, server |
| @esbuild/netbsd-arm64 | 0.25.12 | MIT | dev | apps, server |
| @esbuild/netbsd-arm64 | 0.28.2 | MIT | dev | apps, server |
| @esbuild/netbsd-x64 | 0.18.20 | MIT | dev | apps |
| @esbuild/netbsd-x64 | 0.25.12 | MIT | dev | apps, server |
| @esbuild/netbsd-x64 | 0.28.2 | MIT | dev | apps, server |
| @esbuild/openbsd-arm64 | 0.25.12 | MIT | dev | apps, server |
| @esbuild/openbsd-arm64 | 0.28.2 | MIT | dev | apps, server |
| @esbuild/openbsd-x64 | 0.18.20 | MIT | dev | apps |
| @esbuild/openbsd-x64 | 0.25.12 | MIT | dev | apps, server |
| @esbuild/openbsd-x64 | 0.28.2 | MIT | dev | apps, server |
| @esbuild/openharmony-arm64 | 0.25.12 | MIT | dev | apps, server |
| @esbuild/openharmony-arm64 | 0.28.2 | MIT | dev | apps, server |
| @esbuild/sunos-x64 | 0.18.20 | MIT | dev | apps |
| @esbuild/sunos-x64 | 0.25.12 | MIT | dev | apps, server |
| @esbuild/sunos-x64 | 0.28.2 | MIT | dev | apps, server |
| @esbuild/win32-arm64 | 0.18.20 | MIT | dev | apps |
| @esbuild/win32-arm64 | 0.25.12 | MIT | dev | apps, server |
| @esbuild/win32-arm64 | 0.28.2 | MIT | dev | apps, server |
| @esbuild/win32-ia32 | 0.18.20 | MIT | dev | apps |
| @esbuild/win32-ia32 | 0.25.12 | MIT | dev | apps, server |
| @esbuild/win32-ia32 | 0.28.2 | MIT | dev | apps, server |
| @esbuild/win32-x64 | 0.18.20 | MIT | dev | apps |
| @esbuild/win32-x64 | 0.25.12 | MIT | dev | apps, server |
| @esbuild/win32-x64 | 0.28.2 | MIT | dev | apps, server |
| @eslint-community/eslint-utils | 4.9.1 | MIT | dev | apps, server |
| @eslint-community/eslint-utils | 4.10.1 | MIT | dev | apps, server |
| @eslint-community/regexpp | 4.12.4 | MIT | dev | apps, server |
| @eslint/config-array | 0.21.2 | Apache-2.0 | dev | apps, server |
| @eslint/config-helpers | 0.4.2 | Apache-2.0 | dev | apps, server |
| @eslint/core | 0.17.0 | Apache-2.0 | dev | apps, server |
| @eslint/eslintrc | 3.3.7 | MIT | dev | apps, server |
| @eslint/js | 9.39.4 | MIT | dev | apps, server |
| @eslint/object-schema | 2.1.7 | Apache-2.0 | dev | apps, server |
| @eslint/plugin-kit | 0.4.1 | Apache-2.0 | dev | apps, server |
| @humanfs/core | 0.19.2 | Apache-2.0 | dev | apps, server |
| @humanfs/node | 0.16.8 | Apache-2.0 | dev | apps, server |
| @humanfs/types | 0.15.0 | Apache-2.0 | dev | apps, server |
| @humanwhocodes/module-importer | 1.0.1 | Apache-2.0 | dev | apps, server |
| @humanwhocodes/retry | 0.4.3 | Apache-2.0 | dev | apps, server |
| @img/colour | 1.1.0 | MIT | prod | apps, server |
| @img/sharp-darwin-arm64 | 0.35.6 | Apache-2.0 | prod | apps, server |
| @img/sharp-darwin-x64 | 0.35.6 | Apache-2.0 | prod | apps, server |
| @img/sharp-freebsd-wasm32 | 0.35.6 | Apache-2.0 | prod | apps, server |
| @img/sharp-libvips-darwin-arm64 | 1.3.5 | LGPL-3.0-or-later | prod | apps, server |
| @img/sharp-libvips-darwin-x64 | 1.3.5 | LGPL-3.0-or-later | prod | apps, server |
| @img/sharp-libvips-linux-arm | 1.3.5 | LGPL-3.0-or-later | prod | apps, server |
| @img/sharp-libvips-linux-arm64 | 1.3.5 | LGPL-3.0-or-later | prod | apps, server |
| @img/sharp-libvips-linux-ppc64 | 1.3.5 | LGPL-3.0-or-later | prod | apps, server |
| @img/sharp-libvips-linux-riscv64 | 1.3.5 | LGPL-3.0-or-later | prod | apps, server |
| @img/sharp-libvips-linux-s390x | 1.3.5 | LGPL-3.0-or-later | prod | apps, server |
| @img/sharp-libvips-linux-x64 | 1.3.5 | LGPL-3.0-or-later | prod | apps, server |
| @img/sharp-libvips-linuxmusl-arm64 | 1.3.5 | LGPL-3.0-or-later | prod | apps, server |
| @img/sharp-libvips-linuxmusl-x64 | 1.3.5 | LGPL-3.0-or-later | prod | apps, server |
| @img/sharp-linux-arm | 0.35.6 | Apache-2.0 | prod | apps, server |
| @img/sharp-linux-arm64 | 0.35.6 | Apache-2.0 | prod | apps, server |
| @img/sharp-linux-ppc64 | 0.35.6 | Apache-2.0 | prod | apps, server |
| @img/sharp-linux-riscv64 | 0.35.6 | Apache-2.0 | prod | apps, server |
| @img/sharp-linux-s390x | 0.35.6 | Apache-2.0 | prod | apps, server |
| @img/sharp-linux-x64 | 0.35.6 | Apache-2.0 | prod | apps, server |
| @img/sharp-linuxmusl-arm64 | 0.35.6 | Apache-2.0 | prod | apps, server |
| @img/sharp-linuxmusl-x64 | 0.35.6 | Apache-2.0 | prod | apps, server |
| @img/sharp-wasm32 | 0.35.6 | Apache-2.0 AND LGPL-3.0-or-later AND MIT | prod | apps, server |
| @img/sharp-webcontainers-wasm32 | 0.35.6 | Apache-2.0 | prod | apps, server |
| @img/sharp-win32-arm64 | 0.35.6 | Apache-2.0 AND LGPL-3.0-or-later | prod | apps, server |
| @img/sharp-win32-ia32 | 0.35.6 | Apache-2.0 AND LGPL-3.0-or-later | prod | apps, server |
| @img/sharp-win32-x64 | 0.35.6 | Apache-2.0 AND LGPL-3.0-or-later | prod | apps, server |
| @isaacs/nonrecursive-glob-match | 1.1.0 | BlueOak-1.0.0 | dev | apps, server |
| @jridgewell/gen-mapping | 0.3.13 | MIT | dev | apps, server |
| @jridgewell/remapping | 2.3.5 | MIT | dev | apps, server |
| @jridgewell/resolve-uri | 3.1.3 | MIT | dev | apps, server |
| @jridgewell/sourcemap-codec | 1.6.0 | MIT | dev | apps, server |
| @jridgewell/trace-mapping | 0.3.31 | MIT | dev | apps, server |
| @napi-rs/wasm-runtime | 1.0.7 | MIT | dev | server |
| @next/env | 16.4.6 | MIT | prod | apps, server |
| @next/eslint-plugin-next | 16.4.6 | MIT | dev | apps, server |
| @next/swc-darwin-arm64 | 16.4.6 | MIT | prod | apps, server |
| @next/swc-darwin-x64 | 16.4.6 | MIT | prod | apps, server |
| @next/swc-linux-arm64-gnu | 16.4.6 | MIT | prod | apps, server |
| @next/swc-linux-arm64-musl | 16.4.6 | MIT | prod | apps, server |
| @next/swc-linux-x64-gnu | 16.4.6 | MIT | prod | apps, server |
| @next/swc-linux-x64-musl | 16.4.6 | MIT | prod | apps, server |
| @next/swc-win32-arm64-msvc | 16.4.6 | MIT | prod | apps, server |
| @next/swc-win32-x64-msvc | 16.4.6 | MIT | prod | apps, server |
| @nodelib/fs.scandir | 2.1.5 | MIT | dev | apps, server |
| @nodelib/fs.stat | 2.0.5 | MIT | dev | apps, server |
| @nodelib/fs.walk | 1.2.8 | MIT | dev | apps, server |
| @nolyfill/is-core-module | 1.0.39 | MIT | dev | apps, server |
| @rtsao/scc | 1.1.0 | MIT | dev | apps, server |
| @swc/helpers | 0.5.23 | Apache-2.0 | prod | apps, server |
| @tailwindcss/node | 4.1.17 | MIT | dev | apps, server |
| @tailwindcss/oxide | 4.1.17 | MIT | dev | apps, server |
| @tailwindcss/oxide-android-arm64 | 4.1.17 | MIT | dev | apps, server |
| @tailwindcss/oxide-darwin-arm64 | 4.1.17 | MIT | dev | apps, server |
| @tailwindcss/oxide-darwin-x64 | 4.1.17 | MIT | dev | apps, server |
| @tailwindcss/oxide-freebsd-x64 | 4.1.17 | MIT | dev | apps, server |
| @tailwindcss/oxide-linux-arm-gnueabihf | 4.1.17 | MIT | dev | apps, server |
| @tailwindcss/oxide-linux-arm64-gnu | 4.1.17 | MIT | dev | apps, server |
| @tailwindcss/oxide-linux-arm64-musl | 4.1.17 | MIT | dev | apps, server |
| @tailwindcss/oxide-linux-x64-gnu | 4.1.17 | MIT | dev | apps, server |
| @tailwindcss/oxide-linux-x64-musl | 4.1.17 | MIT | dev | apps, server |
| @tailwindcss/oxide-wasm32-wasi | 4.1.17 | MIT | dev | apps, server |
| @tailwindcss/oxide-win32-arm64-msvc | 4.1.17 | MIT | dev | apps, server |
| @tailwindcss/oxide-win32-x64-msvc | 4.1.17 | MIT | dev | apps, server |
| @tailwindcss/postcss | 4.1.17 | MIT | dev | apps, server |
| @tybys/wasm-util | 0.10.1 | MIT | dev | server |
| @types/estree | 1.0.11 | MIT | dev | apps, server |
| @types/json-schema | 7.0.15 | MIT | dev | apps, server |
| @types/json5 | 0.0.29 | MIT | dev | apps, server |
| @types/node | 22.19.15 | MIT | prod | apps, server |
| @types/pg | 8.18.0 | MIT | prod | apps, server |
| @types/react | 19.2.14 | MIT | prod | apps, server |
| @types/react-dom | 19.2.3 | MIT | dev | apps, server |
| @typescript-eslint/eslint-plugin | 8.75.0 | MIT | dev | apps, server |
| @typescript-eslint/parser | 8.75.0 | MIT | dev | apps, server |
| @typescript-eslint/project-service | 8.75.0 | MIT | dev | apps, server |
| @typescript-eslint/scope-manager | 8.75.0 | MIT | dev | apps, server |
| @typescript-eslint/tsconfig-utils | 8.75.0 | MIT | dev | apps, server |
| @typescript-eslint/type-utils | 8.75.0 | MIT | dev | apps, server |
| @typescript-eslint/types | 8.75.0 | MIT | dev | apps, server |
| @typescript-eslint/typescript-estree | 8.75.0 | MIT | dev | apps, server |
| @typescript-eslint/utils | 8.75.0 | MIT | dev | apps, server |
| @typescript-eslint/visitor-keys | 8.75.0 | MIT | dev | apps, server |
| @unrs/resolver-binding-android-arm-eabi | 1.13.0 | MIT | dev | apps, server |
| @unrs/resolver-binding-android-arm64 | 1.13.0 | MIT | dev | apps, server |
| @unrs/resolver-binding-darwin-arm64 | 1.13.0 | MIT | dev | apps, server |
| @unrs/resolver-binding-darwin-x64 | 1.13.0 | MIT | dev | apps, server |
| @unrs/resolver-binding-freebsd-x64 | 1.13.0 | MIT | dev | apps, server |
| @unrs/resolver-binding-linux-arm-gnueabihf | 1.13.0 | MIT | dev | apps, server |
| @unrs/resolver-binding-linux-arm-musleabihf | 1.13.0 | MIT | dev | apps, server |
| @unrs/resolver-binding-linux-arm64-gnu | 1.13.0 | MIT | dev | apps, server |
| @unrs/resolver-binding-linux-arm64-musl | 1.13.0 | MIT | dev | apps, server |
| @unrs/resolver-binding-linux-loong64-gnu | 1.13.0 | MIT | dev | apps, server |
| @unrs/resolver-binding-linux-loong64-musl | 1.13.0 | MIT | dev | apps, server |
| @unrs/resolver-binding-linux-ppc64-gnu | 1.13.0 | MIT | dev | apps, server |
| @unrs/resolver-binding-linux-riscv64-gnu | 1.13.0 | MIT | dev | apps, server |
| @unrs/resolver-binding-linux-riscv64-musl | 1.13.0 | MIT | dev | apps, server |
| @unrs/resolver-binding-linux-s390x-gnu | 1.13.0 | MIT | dev | apps, server |
| @unrs/resolver-binding-linux-x64-gnu | 1.13.0 | MIT | dev | apps, server |
| @unrs/resolver-binding-linux-x64-musl | 1.13.0 | MIT | dev | apps, server |
| @unrs/resolver-binding-openharmony-arm64 | 1.13.0 | MIT | dev | apps, server |
| @unrs/resolver-binding-win32-arm64-msvc | 1.13.0 | MIT | dev | apps, server |
| @unrs/resolver-binding-win32-ia32-msvc | 1.13.0 | MIT | dev | apps, server |
| @unrs/resolver-binding-win32-x64-msvc | 1.13.0 | MIT | dev | apps, server |
| acorn | 8.19.2 | MIT | dev | apps, server |
| acorn-jsx | 5.3.2 | MIT | dev | apps, server |
| ajv | 6.15.0 | MIT | dev | apps, server |
| ansi-styles | 4.3.0 | MIT | dev | apps, server |
| argparse | 2.0.1 | Python-2.0 | dev | apps, server |
| aria-query | 5.3.2 | Apache-2.0 | dev | apps, server |
| array-buffer-byte-length | 1.0.2 | MIT | dev | apps, server |
| array-includes | 3.2.1 | MIT | dev | apps, server |
| array.prototype.findlast | 1.2.5 | MIT | dev | apps, server |
| array.prototype.findlastindex | 1.2.6 | MIT | dev | apps, server |
| array.prototype.flat | 1.3.3 | MIT | dev | apps, server |
| array.prototype.flatmap | 1.3.3 | MIT | dev | apps, server |
| array.prototype.tosorted | 1.1.4 | MIT | dev | apps, server |
| arraybuffer.prototype.slice | 1.0.4 | MIT | dev | apps, server |
| ast-types-flow | 0.0.8 | MIT | dev | apps, server |
| async-function | 1.0.0 | MIT | dev | apps, server |
| available-typed-arrays | 1.0.7 | MIT | dev | apps, server |
| axe-core | 4.14.1 | MPL-2.0 | dev | apps, server |
| axobject-query | 4.1.0 | Apache-2.0 | dev | apps, server |
| balanced-match | 1.0.2 | MIT | dev | apps, server |
| balanced-match | 4.0.4 | MIT | dev | apps, server |
| baseline-browser-mapping | 2.11.44 | Apache-2.0 | prod | apps, server |
| brace-expansion | 1.1.22 | MIT | dev | apps, server |
| brace-expansion | 5.1.4 | MIT | dev | apps, server |
| braces | 3.0.3 | MIT | dev | apps, server |
| browserslist | 4.29.6 | MIT | dev | apps, server |
| buffer-from | 1.1.2 | MIT | dev | apps, server |
| call-bind | 1.0.9 | MIT | dev | apps, server |
| call-bind-apply-helpers | 1.0.2 | MIT | dev | apps, server |
| call-bound | 1.0.4 | MIT | dev | apps, server |
| callsites | 3.1.0 | MIT | dev | apps, server |
| caniuse-lite | 1.0.30001832 | CC-BY-4.0 | prod | apps, server |
| chalk | 4.1.2 | MIT | dev | apps, server |
| client-only | 0.0.1 | MIT | prod | apps, server |
| color-convert | 2.0.1 | MIT | dev | apps, server |
| color-name | 1.1.4 | MIT | dev | apps, server |
| concat-map | 0.0.1 | MIT | dev | apps, server |
| convert-source-map | 2.0.0 | MIT | dev | apps, server |
| cross-spawn | 7.1.2 | MIT | dev | apps, server |
| csstype | 3.2.4 | MIT | prod | apps, server |
| damerau-levenshtein | 1.0.8 | BSD-2-Clause | dev | apps, server |
| data-view-buffer | 1.0.2 | MIT | dev | apps, server |
| data-view-byte-length | 1.0.2 | MIT | dev | apps, server |
| data-view-byte-offset | 1.0.1 | MIT | dev | apps, server |
| debug | 3.2.7 | MIT | dev | apps, server |
| debug | 4.4.3 | MIT | dev | apps, server |
| deep-is | 0.1.4 | MIT | dev | apps, server |
| define-data-property | 1.1.4 | MIT | dev | apps, server |
| define-properties | 1.2.1 | MIT | dev | apps, server |
| detect-libc | 2.1.2 | Apache-2.0 | prod | apps, server |
| doctrine | 2.1.0 | Apache-2.0 | dev | apps, server |
| dotenv | 17.3.1 | BSD-2-Clause | prod | apps, server |
| drizzle-kit | 0.31.10 | MIT | dev | apps |
| drizzle-kit | 0.31.11 | MIT | dev | server |
| drizzle-orm | 0.45.2 | Apache-2.0 | prod | apps |
| drizzle-orm | 0.45.4 | Apache-2.0 | prod | server |
| dunder-proto | 1.0.1 | MIT | dev | apps, server |
| electron-to-chromium | 1.5.506 | ISC | dev | apps, server |
| emoji-regex | 9.2.2 | MIT | dev | apps, server |
| enhanced-resolve | 5.27.2 | MIT | dev | apps, server |
| es-abstract | 1.24.2 | MIT | dev | apps, server |
| es-abstract-get | 1.0.0 | MIT | dev | apps, server |
| es-define-property | 1.0.1 | MIT | dev | apps, server |
| es-errors | 1.3.0 | MIT | dev | apps, server |
| es-iterator-helpers | 1.4.0 | MIT | dev | apps, server |
| es-object-atoms | 1.1.2 | MIT | dev | apps, server |
| es-set-tostringtag | 2.1.0 | MIT | dev | apps, server |
| es-shim-unscopables | 1.1.0 | MIT | dev | apps, server |
| es-to-primitive | 1.3.4 | MIT | dev | apps, server |
| esbuild | 0.18.20 | MIT | dev | apps |
| esbuild | 0.25.12 | MIT | dev | apps, server |
| esbuild | 0.28.2 | MIT | dev | apps, server |
| escalade | 3.2.0 | MIT | dev | apps, server |
| escape-string-regexp | 4.0.0 | MIT | dev | apps, server |
| eslint | 9.39.4 | MIT | dev | apps, server |
| eslint-config-next | 16.4.6 | MIT | dev | apps, server |
| eslint-import-resolver-node | 0.3.10 | MIT | dev | apps, server |
| eslint-import-resolver-typescript | 3.10.1 | ISC | dev | apps, server |
| eslint-module-utils | 2.14.0 | MIT | dev | apps, server |
| eslint-plugin-import | 2.32.0 | MIT | dev | apps, server |
| eslint-plugin-jsx-a11y | 6.10.2 | MIT | dev | apps, server |
| eslint-plugin-react | 7.37.5 | MIT | dev | apps, server |
| eslint-plugin-react-hooks | 7.1.1 | MIT | dev | apps, server |
| eslint-scope | 8.4.0 | BSD-2-Clause | dev | apps, server |
| eslint-visitor-keys | 3.4.3 | Apache-2.0 | dev | apps, server |
| eslint-visitor-keys | 4.2.1 | Apache-2.0 | dev | apps, server |
| eslint-visitor-keys | 5.0.1 | Apache-2.0 | dev | apps, server |
| espree | 10.4.0 | BSD-2-Clause | dev | apps, server |
| esquery | 1.7.0 | BSD-3-Clause | dev | apps, server |
| esrecurse | 4.3.0 | BSD-2-Clause | dev | apps, server |
| estraverse | 5.3.0 | BSD-2-Clause | dev | apps, server |
| esutils | 2.0.3 | BSD-2-Clause | dev | apps, server |
| fast-deep-equal | 3.1.3 | MIT | dev | apps, server |
| fast-glob | 3.3.1 | MIT | dev | apps, server |
| fast-json-stable-stringify | 2.1.0 | MIT | dev | apps, server |
| fast-levenshtein | 2.0.6 | MIT | dev | apps, server |
| fastq | 1.20.3 | ISC | dev | apps, server |
| fdir | 6.5.0 | MIT | dev | apps, server |
| file-entry-cache | 8.0.0 | MIT | dev | apps, server |
| fill-range | 7.1.1 | MIT | dev | apps, server |
| find-up | 5.0.0 | MIT | dev | apps, server |
| flat-cache | 4.0.1 | MIT | dev | apps, server |
| flatted | 3.6.1 | ISC | dev | apps, server |
| for-each | 0.3.5 | MIT | dev | apps, server |
| fsevents | 2.3.3 | MIT | dev | apps, server |
| function-bind | 1.1.2 | MIT | dev | apps, server |
| function.prototype.name | 1.2.0 | MIT | dev | apps, server |
| functions-have-names | 1.2.3 | MIT | dev | apps, server |
| generator-function | 2.0.1 | MIT | dev | apps, server |
| gensync | 1.0.0-beta.2 | MIT | dev | apps, server |
| get-intrinsic | 1.3.0 | MIT | dev | apps, server |
| get-proto | 1.0.1 | MIT | dev | apps, server |
| get-symbol-description | 1.1.0 | MIT | dev | apps, server |
| get-tsconfig | 4.14.7 | MIT | dev | apps, server |
| glob-parent | 5.1.2 | ISC | dev | apps, server |
| glob-parent | 6.0.2 | ISC | dev | apps, server |
| globals | 14.0.0 | MIT | dev | apps, server |
| globals | 16.4.0 | MIT | dev | apps, server |
| globalthis | 1.0.4 | MIT | dev | apps, server |
| gopd | 1.2.0 | MIT | dev | apps, server |
| graceful-fs | 4.2.12 | BlueOak-1.0.0 | dev | apps, server |
| has-bigints | 1.1.0 | MIT | dev | apps, server |
| has-flag | 4.0.0 | MIT | dev | apps, server |
| has-property-descriptors | 1.0.2 | MIT | dev | apps, server |
| has-proto | 1.2.0 | MIT | dev | apps, server |
| has-symbols | 1.1.0 | MIT | dev | apps, server |
| has-tostringtag | 1.0.2 | MIT | dev | apps, server |
| hasown | 2.0.4 | MIT | dev | apps, server |
| hermes-estree | 0.25.1 | MIT | dev | apps, server |
| hermes-parser | 0.25.1 | MIT | dev | apps, server |
| ignore | 5.3.2 | MIT | dev | apps, server |
| ignore | 7.0.17 | MIT | dev | apps, server |
| import-fresh | 3.3.1 | MIT | dev | apps, server |
| imurmurhash | 0.1.4 | MIT | dev | apps, server |
| internal-slot | 1.1.0 | MIT | dev | apps, server |
| ipaddr.js | 2.5.0 | MIT | prod | apps |
| is-array-buffer | 3.0.5 | MIT | dev | apps, server |
| is-async-function | 2.1.1 | MIT | dev | apps, server |
| is-bigint | 1.1.0 | MIT | dev | apps, server |
| is-boolean-object | 1.2.2 | MIT | dev | apps, server |
| is-bun-module | 2.0.0 | MIT | dev | apps, server |
| is-callable | 1.2.7 | MIT | dev | apps, server |
| is-core-module | 2.18.0 | MIT | dev | apps, server |
| is-data-view | 1.0.2 | MIT | dev | apps, server |
| is-date-object | 1.1.0 | MIT | dev | apps, server |
| is-document.all | 1.0.0 | MIT | dev | apps, server |
| is-extglob | 2.1.1 | MIT | dev | apps, server |
| is-finalizationregistry | 1.1.1 | MIT | dev | apps, server |
| is-generator-function | 1.1.2 | MIT | dev | apps, server |
| is-glob | 4.0.3 | MIT | dev | apps, server |
| is-map | 2.0.3 | MIT | dev | apps, server |
| is-negative-zero | 2.0.3 | MIT | dev | apps, server |
| is-number | 7.0.0 | MIT | dev | apps, server |
| is-number-object | 1.1.1 | MIT | dev | apps, server |
| is-regex | 1.2.1 | MIT | dev | apps, server |
| is-set | 2.0.3 | MIT | dev | apps, server |
| is-shared-array-buffer | 1.0.4 | MIT | dev | apps, server |
| is-string | 1.1.1 | MIT | dev | apps, server |
| is-symbol | 1.1.1 | MIT | dev | apps, server |
| is-typed-array | 1.1.15 | MIT | dev | apps, server |
| is-weakmap | 2.0.2 | MIT | dev | apps, server |
| is-weakref | 1.1.1 | MIT | dev | apps, server |
| is-weakset | 2.0.4 | MIT | dev | apps, server |
| isarray | 2.0.5 | MIT | dev | apps, server |
| isexe | 2.0.0 | ISC | dev | apps, server |
| iterator.prototype | 1.1.5 | MIT | dev | apps, server |
| jiti | 2.7.0 | MIT | dev | apps, server |
| js-tokens | 4.0.0 | MIT | dev | apps, server |
| js-yaml | 4.3.3 | MIT | dev | apps, server |
| jsesc | 3.1.0 | MIT | dev | apps, server |
| json-buffer | 3.0.1 | MIT | dev | apps, server |
| json-schema-traverse | 0.4.1 | MIT | dev | apps, server |
| json-stable-stringify-without-jsonify | 1.0.1 | MIT | dev | apps, server |
| json5 | 1.0.2 | MIT | dev | apps, server |
| json5 | 2.2.3 | MIT | dev | apps, server |
| jsx-ast-utils | 3.3.5 | MIT | dev | apps, server |
| keyv | 4.5.4 | MIT | dev | apps, server |
| language-subtag-registry | 0.3.23 | CC0-1.0 | dev | apps, server |
| language-tags | 1.0.9 | MIT | dev | apps, server |
| levn | 0.4.1 | MIT | dev | apps, server |
| lightningcss | 1.30.2 | MPL-2.0 | dev | apps, server |
| lightningcss-android-arm64 | 1.30.2 | MPL-2.0 | dev | apps, server |
| lightningcss-darwin-arm64 | 1.30.2 | MPL-2.0 | dev | apps, server |
| lightningcss-darwin-x64 | 1.30.2 | MPL-2.0 | dev | apps, server |
| lightningcss-freebsd-x64 | 1.30.2 | MPL-2.0 | dev | apps, server |
| lightningcss-linux-arm-gnueabihf | 1.30.2 | MPL-2.0 | dev | apps, server |
| lightningcss-linux-arm64-gnu | 1.30.2 | MPL-2.0 | dev | apps, server |
| lightningcss-linux-arm64-musl | 1.30.2 | MPL-2.0 | dev | apps, server |
| lightningcss-linux-x64-gnu | 1.30.2 | MPL-2.0 | dev | apps, server |
| lightningcss-linux-x64-musl | 1.30.2 | MPL-2.0 | dev | apps, server |
| lightningcss-win32-arm64-msvc | 1.30.2 | MPL-2.0 | dev | apps, server |
| lightningcss-win32-x64-msvc | 1.30.2 | MPL-2.0 | dev | apps, server |
| locate-path | 6.0.0 | MIT | dev | apps, server |
| lodash.merge | 4.6.2 | MIT | dev | apps, server |
| loose-envify | 1.4.0 | MIT | dev | apps, server |
| lru-cache | 5.1.1 | ISC | dev | apps, server |
| lucide-react | 1.90.0 | ISC | prod | apps, server |
| magic-string | 0.30.21 | MIT | dev | apps, server |
| math-intrinsics | 1.1.0 | MIT | dev | apps, server |
| merge2 | 1.4.1 | MIT | dev | apps, server |
| micromatch | 4.0.8 | MIT | dev | apps, server |
| minimatch | 3.1.5 | ISC | dev | apps, server |
| minimatch | 11.0.12 | BlueOak-1.0.0 | dev | apps, server |
| minimist | 1.2.8 | MIT | dev | apps, server |
| ms | 2.1.3 | MIT | dev | apps, server |
| nanoid | 3.3.20 | MIT | prod | apps, server |
| napi-postinstall | 0.3.8 | MIT | dev | apps, server |
| natural-compare | 1.4.0 | MIT | dev | apps, server |
| next | 16.4.6 | MIT | prod | apps, server |
| node-exports-info | 1.6.2 | MIT | dev | apps, server |
| node-releases | 2.0.69 | MIT | dev | apps, server |
| object-assign | 4.1.1 | MIT | dev | apps, server |
| object-inspect | 1.14.0 | MIT | dev | apps, server |
| object-keys | 1.1.1 | MIT | dev | apps, server |
| object.assign | 4.1.7 | MIT | dev | apps, server |
| object.entries | 1.1.9 | MIT | dev | apps, server |
| object.fromentries | 2.0.8 | MIT | dev | apps, server |
| object.groupby | 1.0.3 | MIT | dev | apps, server |
| object.values | 1.2.1 | MIT | dev | apps, server |
| optionator | 0.9.4 | MIT | dev | apps, server |
| own-keys | 1.0.2 | MIT | dev | apps, server |
| p-limit | 3.1.0 | MIT | dev | apps, server |
| p-locate | 5.0.0 | MIT | dev | apps, server |
| parent-module | 1.0.1 | MIT | dev | apps, server |
| path-exists | 4.0.0 | MIT | dev | apps, server |
| path-key | 3.1.1 | MIT | dev | apps, server |
| path-parse | 1.0.7 | MIT | dev | apps, server |
| pg | 8.20.0 | MIT | prod | apps |
| pg | 8.23.1 | MIT | prod | server |
| pg-cloudflare | 1.4.1 | MIT | prod | apps, server |
| pg-connection-string | 2.14.1 | MIT | prod | apps, server |
| pg-int8 | 1.0.1 | ISC | prod | apps, server |
| pg-pool | 3.14.0 | MIT | prod | apps, server |
| pg-protocol | 1.16.1 | MIT | prod | apps, server |
| pg-types | 2.2.0 | MIT | prod | apps, server |
| pgpass | 1.0.5 | MIT | prod | apps, server |
| picocolors | 1.1.1 | ISC | prod | apps, server |
| picomatch | 2.3.2 | MIT | dev | apps, server |
| picomatch | 4.0.7 | MIT | dev | apps, server |
| possible-typed-array-names | 1.1.0 | MIT | dev | apps, server |
| postcss | 8.5.23 | MIT | prod | apps, server |
| postcss | 8.5.35 | MIT | dev | server |
| postgres-array | 2.0.0 | MIT | prod | apps, server |
| postgres-bytea | 1.0.1 | MIT | prod | apps, server |
| postgres-date | 1.0.7 | MIT | prod | apps, server |
| postgres-interval | 1.2.0 | MIT | prod | apps, server |
| prelude-ls | 1.2.1 | MIT | dev | apps, server |
| prop-types | 15.8.1 | MIT | dev | apps, server |
| punycode | 2.3.1 | MIT | dev | apps, server |
| queue-microtask | 1.2.3 | MIT | dev | apps, server |
| react | 19.2.6 | MIT | prod | apps, server |
| react-dom | 19.2.6 | MIT | prod | apps, server |
| react-is | 16.13.1 | MIT | dev | apps, server |
| reflect.getprototypeof | 1.0.10 | MIT | dev | apps, server |
| regexp.prototype.flags | 1.5.4 | MIT | dev | apps, server |
| resolve | 2.0.0-next.7 | MIT | dev | apps, server |
| resolve-from | 4.0.0 | MIT | dev | apps, server |
| resolve-pkg-maps | 1.0.0 | MIT | dev | apps, server |
| reusify | 1.1.0 | MIT | dev | apps, server |
| run-parallel | 1.2.0 | MIT | dev | apps, server |
| safe-array-concat | 1.1.4 | MIT | dev | apps, server |
| safe-push-apply | 1.0.0 | MIT | dev | apps, server |
| safe-regex-test | 1.1.0 | MIT | dev | apps, server |
| scheduler | 0.27.0 | MIT | prod | apps, server |
| semver | 6.3.2 | ISC | dev | apps, server |
| semver | 7.8.6 | ISC | prod | apps, server |
| set-function-length | 1.2.2 | MIT | dev | apps, server |
| set-function-name | 2.0.2 | MIT | dev | apps, server |
| set-proto | 1.0.0 | MIT | dev | apps, server |
| sharp | 0.35.6 | Apache-2.0 | prod | apps, server |
| shebang-command | 2.0.0 | MIT | dev | apps, server |
| shebang-regex | 3.0.0 | MIT | dev | apps, server |
| side-channel | 1.1.1 | MIT | dev | apps, server |
| side-channel-list | 1.0.1 | MIT | dev | apps, server |
| side-channel-map | 1.0.1 | MIT | dev | apps, server |
| side-channel-weakmap | 1.0.2 | MIT | dev | apps, server |
| source-map | 0.6.1 | BSD-3-Clause | dev | apps, server |
| source-map-js | 1.3.0 | BSD-3-Clause | prod | apps, server |
| source-map-support | 0.5.21 | MIT | dev | apps, server |
| split2 | 4.2.0 | ISC | prod | apps, server |
| stable-hash | 0.0.5 | MIT | dev | apps, server |
| stop-iteration-iterator | 1.1.0 | MIT | dev | apps, server |
| string.prototype.includes | 2.0.1 | MIT | dev | apps, server |
| string.prototype.matchall | 4.1.0 | MIT | dev | apps, server |
| string.prototype.repeat | 1.0.0 | MIT | dev | apps, server |
| string.prototype.trim | 1.2.11 | MIT | dev | apps, server |
| string.prototype.trimend | 1.0.10 | MIT | dev | apps, server |
| string.prototype.trimstart | 1.0.8 | MIT | dev | apps, server |
| strip-bom | 3.0.0 | MIT | dev | apps, server |
| strip-json-comments | 3.1.1 | MIT | dev | apps, server |
| styled-jsx | 5.1.6 | MIT | prod | apps, server |
| supports-color | 7.2.0 | MIT | dev | apps, server |
| supports-preserve-symlinks-flag | 1.0.0 | MIT | dev | apps, server |
| tailwindcss | 4.1.17 | MIT | dev | apps, server |
| tapable | 2.3.6 | MIT | dev | apps, server |
| tinyglobby | 0.2.17 | MIT | dev | apps, server |
| to-regex-range | 5.0.1 | MIT | dev | apps, server |
| ts-api-utils | 2.5.0 | MIT | dev | apps, server |
| tsconfig-paths | 3.15.0 | MIT | dev | apps, server |
| tslib | 2.8.1 | 0BSD | dev | server |
| tslib | 2.9.1 | 0BSD | prod | apps, server |
| tsx | 4.23.15 | MIT | dev | apps, server |
| type-check | 0.4.0 | MIT | dev | apps, server |
| typed-array-buffer | 1.0.3 | MIT | dev | apps, server |
| typed-array-byte-length | 1.0.3 | MIT | dev | apps, server |
| typed-array-byte-offset | 1.0.5 | MIT | dev | apps, server |
| typed-array-length | 1.0.8 | MIT | dev | apps, server |
| typescript | 5.9.3 | Apache-2.0 | dev | apps, server |
| typescript-eslint | 8.75.0 | MIT | dev | apps, server |
| unbox-primitive | 1.1.0 | MIT | dev | apps, server |
| undici-types | 6.21.0 | MIT | prod | apps, server |
| unrs-resolver | 1.13.0 | MIT | dev | apps, server |
| update-browserslist-db | 1.4.0 | MIT | dev | apps, server |
| uri-js | 4.4.1 | BSD-2-Clause | dev | apps, server |
| which | 2.0.2 | ISC | dev | apps, server |
| which-boxed-primitive | 1.1.1 | MIT | dev | apps, server |
| which-builtin-type | 1.2.1 | MIT | dev | apps, server |
| which-collection | 1.0.2 | MIT | dev | apps, server |
| which-typed-array | 1.1.24 | MIT | dev | apps, server |
| word-wrap | 1.2.5 | MIT | dev | apps, server |
| xtend | 4.0.2 | MIT | prod | apps, server |
| yallist | 3.1.1 | ISC | dev | apps, server |
| yocto-queue | 0.1.0 | MIT | dev | apps, server |
| zod | 4.6.7 | MIT | prod | apps, server |
| zod-validation-error | 4.0.2 | MIT | dev | apps, server |

## Adopted source (copied or ported code)

Code below was adapted from permissively licensed projects. Each file carries
an attribution header; the upstream license text is kept in the listed file.

### openai/codex — apply-patch seek_sequence

- License: Apache-2.0 (Copyright 2025 OpenAI)
- Upstream: https://github.com/openai/codex/blob/254fb6369c0ee81c68cdcf0c996116e7156410a4/codex-rs/apply-patch/src/seek_sequence.rs
- Pinned commit: 254fb6369c0ee81c68cdcf0c996116e7156410a4
- Changes: Ported Rust -> JavaScript; added match-level reporting
- Files: `server/winkit/daemon/tools/seek-sequence.mjs`, `server/winkit/tests/seek-sequence.test.mjs`
- License text: `legal/third-party/openai-codex-LICENSE-Apache-2.0.txt`

