import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
export default defineConfig({
  resolve: { alias: { "@winkit/shared": fileURLToPath(new URL("./shared/src/index.ts", import.meta.url)) } },
  test: { include: ["tests/unit/**/*.test.ts"], testTimeout: 30000, hookTimeout: 60000 /* A server surveys the whole map when it starts, which takes a CI machine about 10 s */ },
});
