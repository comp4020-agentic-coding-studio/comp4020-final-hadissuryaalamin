import { defineConfig } from "vitest/config";

// Application, migration-tooling, and eval-scoring tests that don't need a
// running app. Unlike spec/ (see vitest.config.ts), these never block on,
// or require, a live server.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts", "evals/**/*.test.ts"],
  },
});
