import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["integration/postgres/**/*.test.ts"],
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
