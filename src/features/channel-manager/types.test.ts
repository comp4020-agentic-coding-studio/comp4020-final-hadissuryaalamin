import { describe, expect, it } from "vitest";
import { ChannelManagerAccessError, ChannelManagerError } from "./errors.ts";
import {
  accountInputSchema,
  ariInputSchema,
  authorizeChannelManagerActor,
  blockInputSchema,
  bookingsQuerySchema,
  calendarQuerySchema,
  connectInputSchema,
  isIsoDate,
  parseInput,
  propertySettingsInputSchema,
  type ChannelManagerActor,
} from "./types.ts";

const admin: ChannelManagerActor = { userId: 1, username: "ad", role: "admin", via: "web" };
const frontdesk: ChannelManagerActor = { userId: 2, username: "fd", role: "frontdesk", via: "web" };
const cleaner: ChannelManagerActor = { userId: 3, username: "cl", role: "cleaner", via: "web" };
const system: ChannelManagerActor = { userId: null, username: "system", role: "system", via: "cron" };

describe("authorizeChannelManagerActor", () => {
  it("lets admin and frontdesk through the roles they are given", () => {
    expect(() => authorizeChannelManagerActor(admin, ["admin", "frontdesk"])).not.toThrow();
    expect(() => authorizeChannelManagerActor(frontdesk, ["admin", "frontdesk"])).not.toThrow();
  });

  it("refuses frontdesk on admin-only operations", () => {
    expect(() => authorizeChannelManagerActor(frontdesk, ["admin"])).toThrow(ChannelManagerAccessError);
  });

  it("refuses every other role and the system actor", () => {
    expect(() => authorizeChannelManagerActor(cleaner, ["admin", "frontdesk"])).toThrow(ChannelManagerAccessError);
    expect(() => authorizeChannelManagerActor(system, ["admin", "frontdesk"])).toThrow(ChannelManagerAccessError);
  });
});

describe("isIsoDate", () => {
  it("accepts real calendar dates only", () => {
    expect(isIsoDate("2026-12-26")).toBe(true);
    expect(isIsoDate("2028-02-29")).toBe(true);
    expect(isIsoDate("2026-02-30")).toBe(false);
    expect(isIsoDate("2026-13-01")).toBe(false);
    expect(isIsoDate("26-12-01")).toBe(false);
    expect(isIsoDate("2026-12-1")).toBe(false);
  });
});

describe("parseInput", () => {
  it("throws invalid_input with the failing fields", () => {
    try {
      parseInput(blockInputSchema, { property_id: 1, start_date: "2026-12-28", end_date: "2026-12-26", kind: "maintenance" });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ChannelManagerError);
      expect(error).toMatchObject({ code: "invalid_input", status: 400 });
      expect((error as ChannelManagerError).details.fields).toEqual([
        { field: "end_date", message: "The end date must be after the start date" },
      ]);
    }
  });

  it("defaults the block label and notes", () => {
    const block = parseInput(blockInputSchema, { property_id: 1, start_date: "2026-12-26", end_date: "2026-12-28", kind: "owner_stay" });
    expect(block).toMatchObject({ label: "", notes: null });
  });
});

describe("ariInputSchema", () => {
  const base = { property_id: 1, start_date: "2026-12-24", end_date: "2026-12-31" };

  it("accepts a rate, minimum stay and stop sell", () => {
    expect(parseInput(ariInputSchema, { ...base, rate: 240, min_stay_arrival: 2, stop_sell: false })).toMatchObject({ rate: 240 });
  });

  it("needs at least one change", () => {
    expect(() => parseInput(ariInputSchema, base)).toThrow(ChannelManagerError);
  });

  it("rejects a reversed range, a zero rate and a range over 366 days", () => {
    expect(() => parseInput(ariInputSchema, { ...base, start_date: "2026-12-31", end_date: "2026-12-24", rate: 100 })).toThrow();
    expect(() => parseInput(ariInputSchema, { ...base, rate: 0 })).toThrow();
    expect(() => parseInput(ariInputSchema, { ...base, end_date: "2028-01-01", rate: 100 })).toThrow();
  });
});

describe("calendarQuerySchema and bookingsQuerySchema", () => {
  it("coerces query strings", () => {
    expect(parseInput(calendarQuerySchema, { propertyId: "4", from: "2026-12-15", to: "2026-12-28" })).toMatchObject({ propertyId: 4 });
    expect(parseInput(bookingsQuerySchema, { conflictOnly: "true", window: "upcoming", propertyId: "2" })).toMatchObject({
      conflictOnly: true,
      window: "upcoming",
      propertyId: 2,
    });
  });

  it("limits the calendar to 62 days", () => {
    expect(() => parseInput(calendarQuerySchema, { propertyId: 1, from: "2026-12-01", to: "2027-03-01" })).toThrow();
  });

  it("defaults the booking window to all and conflictOnly to false", () => {
    expect(parseInput(bookingsQuerySchema, {})).toMatchObject({ window: "all", conflictOnly: false });
  });
});

describe("connect, settings and account schemas", () => {
  it("accepts create and link modes and refuses a link without ids", () => {
    expect(parseInput(connectInputSchema, { mode: "create" })).toEqual({ mode: "create" });
    expect(() => parseInput(connectInputSchema, { mode: "link", channex_property_id: "p" })).toThrow();
    expect(parseInput(connectInputSchema, {
      mode: "link", channex_property_id: "p", channex_room_type_id: "r", channex_rate_plan_id: "t",
    })).toMatchObject({ mode: "link" });
  });

  it("refuses an http webhook callback", () => {
    expect(() => parseInput(connectInputSchema, { mode: "create", callback_url: "http://example.com/hook" })).toThrow();
  });

  it("validates settings", () => {
    expect(() => parseInput(propertySettingsInputSchema, {})).toThrow();
    expect(() => parseInput(propertySettingsInputSchema, { currency: "aud" })).toThrow();
    expect(() => parseInput(propertySettingsInputSchema, { timezone: "Mars/Olympus" })).toThrow();
    expect(parseInput(propertySettingsInputSchema, { currency: "AUD", timezone: "Australia/Sydney", base_rate: 185, default_min_stay: 2 })).toMatchObject({ base_rate: 185 });
  });

  it("keeps the password exactly as entered", () => {
    expect(parseInput(accountInputSchema, { username: " fd-sydney ", password: " pass word " })).toEqual({
      username: "fd-sydney",
      password: " pass word ",
    });
    expect(() => parseInput(accountInputSchema, { username: "fd", password: "   " })).toThrow();
  });
});
