import { describe, expect, it } from "vitest";
import {
  STOCKTAKE_ERROR_MESSAGE,
  STOCKTAKE_ERROR_STATUS,
  StocktakeAccessError,
  StocktakeError,
  invalidInputError,
  isStocktakeError,
  toStocktakeErrorBody,
} from "./errors.ts";

describe("StocktakeError", () => {
  it("maps every contract code to its status and a displayable sentence", () => {
    const expected: Record<string, number> = {
      invalid_input: 400,
      not_found: 404,
      request_replaced: 409,
      already_decided: 409,
      not_incoming: 409,
      line_finished: 409,
      count_submitted: 409,
      count_discarded: 409,
      cannot_discard: 409,
      image_unavailable: 409,
      line_changed: 409,
      name_taken: 409,
      image_too_large: 413,
      image_type: 415,
      count_empty: 422,
      count_incomplete: 422,
      supplier_required: 422,
      no_lines_left: 422,
      stocktake_unavailable: 503,
      image_storage_unavailable: 503,
    };
    for (const [code, status] of Object.entries(expected)) {
      const error = new StocktakeError(code as keyof typeof STOCKTAKE_ERROR_STATUS);
      expect(error.status, code).toBe(status);
      expect(error.message, code).toMatch(/[.!]$/);
      expect(STOCKTAKE_ERROR_MESSAGE[code as keyof typeof STOCKTAKE_ERROR_MESSAGE]).toBe(error.message);
    }
  });

  it("keeps typed details in the response body", () => {
    const error = new StocktakeError("count_incomplete", {
      missing_items: [{ item_id: 7, name: "Bath Towel" }],
      missing_areas: ["right_shelf"],
    });
    expect(toStocktakeErrorBody(error)).toEqual({
      error: "This count is not ready to submit.",
      code: "count_incomplete",
      missing_items: [{ item_id: 7, name: "Bath Towel" }],
      missing_areas: ["right_shelf"],
    });
  });

  it("keeps error and code authoritative when details reuse those keys", () => {
    const error = new StocktakeError("not_found", {
      error: "Spoofed sentence",
      code: "invalid_input",
      latest_request_id: 9,
    });
    expect(toStocktakeErrorBody(error)).toEqual({
      error: "The requested record was not found.",
      code: "not_found",
      latest_request_id: 9,
    });
  });

  it("turns Zod-style issues into invalid_input field messages", () => {
    const error = invalidInputError([
      { path: ["shelf"], message: "Expected a whole number" },
      { path: ["items", 1, "par"], message: "Too large" },
    ]);
    expect(error.code).toBe("invalid_input");
    expect(error.details.fields).toEqual([
      { field: "shelf", message: "Expected a whole number" },
      { field: "items.1.par", message: "Too large" },
    ]);
  });

  it("does not expose arbitrary Error objects as Stocktake errors", () => {
    expect(isStocktakeError(new StocktakeError("not_found"))).toBe(true);
    expect(isStocktakeError(new Error("boom"))).toBe(false);
  });
});

describe("StocktakeAccessError", () => {
  it("is a separate direct-operation refusal", () => {
    const error = new StocktakeAccessError(["storekeeper"]);
    expect(error).toBeInstanceOf(Error);
    expect(error.required).toEqual(["storekeeper"]);
  });
});
