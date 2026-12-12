import { describe, expect, it } from "vitest";
import {
  ENTERED_QUANTITY_MAX,
  PAR_MAX,
  PURCHASE_PRICE_MAX,
  STORED_QUANTITY_MAX,
  accountInputSchema,
  adjustInputSchema,
  approveInputSchema,
  authorizeActor,
  enteredQuantitySchema,
  itemInputSchema,
  lineSaveInputSchema,
  orderDaysSchema,
  parSchema,
  rejectInputSchema,
  supplierInputSchema,
  type StocktakeActor,
} from "./types.ts";
import { StocktakeAccessError } from "./errors.ts";

const validItem = {
  name: "Bath Towel",
  category_id: 1,
  count_unit: "bundle",
  par: 145,
  supplier_id: 2,
  purchase_price: 12.5,
  supplier_reference: "BT-145",
  notes: null,
  count_frequency: "twice_weekly",
  high_to_pct: 15,
  active: true,
};

const validSupplier = {
  name: "Capital Linen",
  email: null,
  phone: null,
  website_url: null,
  order_days: [1, 2, 3, 4, 5, 6, 7],
  cover_day: 4,
  cover_pct: 10,
  active: true,
};

describe("stocktake quantity bounds", () => {
  it("accepts the documented maximum values", () => {
    expect(PAR_MAX).toBe(99_999);
    expect(ENTERED_QUANTITY_MAX).toBe(999_999);
    expect(STORED_QUANTITY_MAX).toBe(2_000_000_000);
    expect(parSchema.safeParse(PAR_MAX).success).toBe(true);
    expect(enteredQuantitySchema.safeParse(ENTERED_QUANTITY_MAX).success).toBe(true);
    expect(enteredQuantitySchema.safeParse(0).success).toBe(true);
  });

  it("refuses negative, fractional and over-limit values", () => {
    for (const value of [-1, 1.5, PAR_MAX + 1]) expect(parSchema.safeParse(value).success).toBe(false);
    for (const value of [-1, 1.5, ENTERED_QUANTITY_MAX + 1]) expect(enteredQuantitySchema.safeParse(value).success).toBe(false);
  });

  it("keeps a blank shelf or storage value distinct from zero", () => {
    const parsed = lineSaveInputSchema.parse({ shelf: null, storage: 0, revision: 12 });
    expect(parsed).toEqual({ shelf: null, storage: 0, revision: 12 });
  });
});

describe("stocktake catalogue input", () => {
  it("accepts a complete item and refuses an out-of-range PAR or percentage", () => {
    expect(itemInputSchema.parse(validItem)).toMatchObject({ name: "Bath Towel", par: 145 });
    expect(itemInputSchema.safeParse({ ...validItem, par: null }).success).toBe(true);
    expect(itemInputSchema.safeParse({ ...validItem, par: 100_000 }).success).toBe(false);
    expect(itemInputSchema.safeParse({ ...validItem, high_to_pct: 101 }).success).toBe(false);
    expect(itemInputSchema.safeParse({ ...validItem, count_frequency: "hourly" }).success).toBe(false);
  });

  it("keeps purchase prices inside the numeric(12,2) column range", () => {
    expect(PURCHASE_PRICE_MAX).toBe(9_999_999_999.99);
    expect(itemInputSchema.parse({ ...validItem, purchase_price: PURCHASE_PRICE_MAX }).purchase_price)
      .toBe(PURCHASE_PRICE_MAX);
    expect(itemInputSchema.safeParse({ ...validItem, purchase_price: 0 }).success).toBe(true);
    expect(itemInputSchema.safeParse({ ...validItem, purchase_price: 12.5 }).success).toBe(true);
    expect(itemInputSchema.safeParse({ ...validItem, purchase_price: null }).success).toBe(true);
    for (const purchase_price of [1e15, 10_000_000_000, Number.POSITIVE_INFINITY, Number.NaN, -0.01]) {
      expect(itemInputSchema.safeParse({ ...validItem, purchase_price }).success).toBe(false);
    }
  });

  it("requires at least one distinct ISO weekday in a supplier schedule", () => {
    expect(orderDaysSchema.safeParse([1, 4]).success).toBe(true);
    for (const order_days of [[], [0], [8], [1, 1], [1, 4, 1]]) {
      expect(orderDaysSchema.safeParse(order_days).success).toBe(false);
    }
    expect(supplierInputSchema.safeParse(validSupplier).success).toBe(true);
    expect(supplierInputSchema.safeParse({ ...validSupplier, order_days: [] }).success).toBe(false);
  });
});

describe("stocktake request input", () => {
  it("requires a reason for a dropped line, a rejection and an adjustment", () => {
    expect(approveInputSchema.safeParse({ drops: [] }).success).toBe(true);
    expect(approveInputSchema.safeParse({ drops: [{ line_id: 1, reason: "No longer needed" }] }).success).toBe(true);
    expect(approveInputSchema.safeParse({ drops: [{ line_id: 1, reason: "  " }] }).success).toBe(false);
    expect(rejectInputSchema.safeParse({ reason: "Out of stock" }).success).toBe(true);
    expect(rejectInputSchema.safeParse({ reason: "" }).success).toBe(false);
    expect(adjustInputSchema.safeParse({ quantity: 8, reason: "Supplier short" }).success).toBe(true);
    expect(adjustInputSchema.safeParse({ quantity: 8 }).success).toBe(false);
    expect(adjustInputSchema.safeParse({ quantity: 8, reason: " ", evidence_image_id: 3 }).success).toBe(false);
  });

  it("allows only Storekeeper and Purchasing accounts", () => {
    expect(accountInputSchema.safeParse({ username: "casey", password: "long-password", role: "storekeeper" }).success).toBe(true);
    expect(accountInputSchema.safeParse({ username: "pat", password: "long-password", role: "purchasing" }).success).toBe(true);
    for (const role of ["admin", "cleaner", "manager"]) {
      expect(accountInputSchema.safeParse({ username: "x", password: "long-password", role }).success).toBe(false);
    }
  });

  it("preserves a nonblank password exactly as entered, including surrounding spaces", () => {
    const parsed = accountInputSchema.parse({
      username: "  casey  ",
      password: "  correct horse  ",
      role: "storekeeper",
    });
    expect(parsed.password).toBe("  correct horse  ");
    expect(parsed.username).toBe("casey");
  });

  it("refuses a blank or whitespace-only password without changing role rules", () => {
    for (const password of ["", "   ", "\t\n"]) {
      expect(accountInputSchema.safeParse({ username: "casey", password, role: "storekeeper" }).success).toBe(false);
    }
    expect(accountInputSchema.safeParse({ username: "casey", password: "pw", role: "admin" }).success).toBe(false);
  });
});

describe("authorizeActor", () => {
  const admin: StocktakeActor = { userId: 1, role: "admin", via: "web" };
  const storekeeper: StocktakeActor = { userId: 2, role: "storekeeper", via: "web" };
  const purchasing: StocktakeActor = { userId: 3, role: "purchasing", via: "slack" };
  const cleaner: StocktakeActor = { userId: 4, role: "cleaner", via: "web" };
  const system: StocktakeActor = { userId: null, role: "system", via: "system" };

  it("accepts only the listed Stocktake roles", () => {
    expect(() => authorizeActor(admin, ["admin"])).not.toThrow();
    expect(() => authorizeActor(storekeeper, ["storekeeper"])).not.toThrow();
    expect(() => authorizeActor(purchasing, ["purchasing"])).not.toThrow();
    expect(() => authorizeActor(admin, ["admin", "storekeeper", "purchasing"])).not.toThrow();
  });

  it("rejects Cleaner, a role outside the list and the system actor from business operations", () => {
    for (const [actor, roles] of [
      [cleaner, ["storekeeper"]],
      [admin, ["storekeeper"]],
      [purchasing, ["admin"]],
      [system, ["admin", "storekeeper", "purchasing"]],
    ] as const) {
      expect(() => authorizeActor(actor, roles)).toThrow(StocktakeAccessError);
    }
  });
});
