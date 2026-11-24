import { expect, it } from "vitest";
import { requestReserve, withinBudget } from "./run_live.ts";

it("reserves full output and padded input before a paid request", () => {
  expect(requestReserve(5000, 1024)).toBeCloseTo(0.02324);
  expect(withinBudget(0.97, requestReserve(5000, 1024))).toBe(true);
  expect(withinBudget(0.98, requestReserve(5000, 1024))).toBe(false);
  expect(withinBudget(Number.NaN, 0.01)).toBe(false);
  expect(withinBudget(0, -1)).toBe(false);
});

it("rejects invalid reservations instead of treating them as free requests", () => {
  for (const [input, output] of [[-1, 1024], [Number.NaN, 1024], [1, 0], [1, 1025]]) {
    expect(() => requestReserve(input, output)).toThrow("Invalid token budget");
  }
});
