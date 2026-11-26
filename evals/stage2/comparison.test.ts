import { afterEach, expect, it, vi } from "vitest";
import { compareOrchestrations } from "./run_comparison.ts";

afterEach(() => vi.unstubAllEnvs());

it("compares the real entry points on isolated proposal/confirmation fixtures and restores the selector", async () => {
  vi.stubEnv("ASSISTANT_ORCHESTRATION", "legacy");
  const report = await compareOrchestrations("confirm-claim");

  expect(report.passed).toBe(true);
  expect(report.comparison).toMatchObject({ sameInputs: true, messages: 2, exactReplies: 2 });
  expect(report.variants.legacy.failed).toBe(0);
  expect(report.variants.langgraph.failed).toBe(0);
  expect(report.variants.legacy.tokens).toBeNull();
  expect(report.variants.langgraph.tokens).toBeNull();
  expect(report.paidApiCalls).toBe(0);
  expect(report.source.inputSha256["evals/golden.ts"]).toMatch(/^[a-f0-9]{64}$/);
  expect(process.env.ASSISTANT_ORCHESTRATION).toBe("legacy");
}, 15_000);
