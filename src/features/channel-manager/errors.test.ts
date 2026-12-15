import { describe, expect, it } from "vitest";
import {
  CHANNEL_MANAGER_ERROR_MESSAGE,
  CHANNEL_MANAGER_ERROR_STATUS,
  ChannelManagerError,
  invalidInputError,
  toChannelManagerErrorBody,
} from "./errors.ts";

describe("ChannelManagerError", () => {
  it("maps every code to the documented status", () => {
    expect(CHANNEL_MANAGER_ERROR_STATUS).toMatchObject({
      invalid_input: 400, property_not_found: 404, booking_not_found: 404, block_not_found: 404,
      booking_conflict: 409, block_conflict: 409, name_taken: 409, already_connected: 409,
      property_not_connected: 422, channex_upstream_error: 502,
      channel_manager_unavailable: 503, channex_unconfigured: 503,
    });
    for (const code of Object.keys(CHANNEL_MANAGER_ERROR_STATUS) as (keyof typeof CHANNEL_MANAGER_ERROR_STATUS)[]) {
      expect(CHANNEL_MANAGER_ERROR_MESSAGE[code].length).toBeGreaterThan(0);
    }
  });

  it("builds a body where error and code always win over details", () => {
    const error = new ChannelManagerError("booking_conflict", { booking_id: 7, error: "ignored", code: "ignored" });
    expect(toChannelManagerErrorBody(error)).toEqual({
      booking_id: 7,
      error: "These dates overlap an existing booking.",
      code: "booking_conflict",
    });
  });

  it("turns validation issues into fields", () => {
    const error = invalidInputError([{ path: ["a", 0, "b"], message: "bad" }]);
    expect(error.details.fields).toEqual([{ field: "a.0.b", message: "bad" }]);
  });
});
