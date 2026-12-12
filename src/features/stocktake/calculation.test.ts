import { describe, expect, it } from "vitest";
import {
  appliedHighToPct,
  calculateLine,
  effectivePar,
  orderQuantity,
} from "./calculation.ts";

describe("appliedHighToPct", () => {
  it("uses the item percentage only while the global switch is on", () => {
    expect(appliedHighToPct(true, 15)).toBe(15);
    expect(appliedHighToPct(false, 15)).toBe(0);
    expect(appliedHighToPct(true, 0)).toBe(0);
    expect(appliedHighToPct(false, 0)).toBe(0);
  });
});

describe("effectivePar", () => {
  it("passes every PRD section 7 example", () => {
    expect(effectivePar(70, 0, 0)).toBe(70);
    expect(effectivePar(145, 0, 0)).toBe(145);
    expect(effectivePar(145, 15, 0)).toBe(167);
    expect(effectivePar(145, 0, 10)).toBe(160);
    expect(effectivePar(145, 15, 10)).toBe(182);
  });

  it("adds the two percentages before rounding up exactly once", () => {
    expect(effectivePar(100, 15, 10)).toBe(125);
    expect(effectivePar(1, 15, 0)).toBe(2);
    expect(effectivePar(1, 0, 10)).toBe(2);
    expect(effectivePar(1, 15, 10)).toBe(2);
    expect(effectivePar(3, 15, 0)).toBe(4); // 3.45 rounds up
    expect(effectivePar(99999, 100, 100)).toBe(299997);
  });
});

describe("orderQuantity", () => {
  it("returns only a positive shortage and never a negative order", () => {
    expect(orderQuantity(70, 50, 0, 0)).toBe(20);
    expect(orderQuantity(70, 40, 5, 20)).toBe(5);
    expect(orderQuantity(145, 120, 0, 0)).toBe(25);
    expect(orderQuantity(167, 120, 0, 0)).toBe(47);
    expect(orderQuantity(160, 120, 0, 0)).toBe(40);
    expect(orderQuantity(182, 120, 0, 0)).toBe(62);
    expect(orderQuantity(70, 70, 0, 0)).toBe(0);
    expect(orderQuantity(70, 100, 0, 0)).toBe(0);
    expect(orderQuantity(70, 0, 0, 80)).toBe(0);
  });

  it("handles the maximum valid values without losing precision", () => {
    expect(orderQuantity(299997, 0, 0, 0)).toBe(299997);
    expect(orderQuantity(299997, 999999, 0, 0)).toBe(0);
    expect(orderQuantity(299997, 0, 0, 2000000000)).toBe(0);
    expect(orderQuantity(1, 0, 0, 0)).toBe(1);
  });
});

describe("calculateLine", () => {
  const base = {
    par: 70,
    highToPct: 15,
    highToOn: false,
    coverPct: 0,
    shelf: 30,
    storage: 20,
    incoming: 0,
    hasSupplier: true,
  };

  it("reports on hand, effective PAR, preview order and result for the count screen", () => {
    expect(calculateLine(base)).toEqual({
      on_hand: 50,
      high_to_pct: 0,
      cover_pct: 0,
      effective_par: 70,
      preview_order: 20,
      shortage: 20,
      result: "order",
      no_par: false,
    });
  });

  it("uses High TO and cover percentages that the caller resolved for this date", () => {
    const both = calculateLine({
      ...base,
      par: 145,
      highToPct: 15,
      highToOn: true,
      coverPct: 10,
      shelf: 60,
      storage: 60,
    });
    expect(both).toMatchObject({
      high_to_pct: 15,
      cover_pct: 10,
      effective_par: 182,
      on_hand: 120,
      preview_order: 62,
      shortage: 62,
      result: "order",
    });

    expect(calculateLine({ ...base, par: 145, highToPct: 15, highToOn: true, shelf: 167, storage: 0 }))
      .toMatchObject({ high_to_pct: 15, effective_par: 167, preview_order: 0, result: "ok" });
    expect(calculateLine({ ...base, highToPct: 0, highToOn: true, shelf: 70, storage: 0 }))
      .toMatchObject({ high_to_pct: 0, effective_par: 70, preview_order: 0, result: "ok" });
  });

  it("matches the full PRD section 7 table through the line preview", () => {
    const rows = [
      { par: 70, high: false, cover: 0, stock: 50, incoming: 0, effective: 70, order: 20 },
      { par: 70, high: false, cover: 0, stock: 45, incoming: 20, effective: 70, order: 5 },
      { par: 145, high: false, cover: 0, stock: 120, incoming: 0, effective: 145, order: 25 },
      { par: 145, high: true, cover: 0, stock: 120, incoming: 0, effective: 167, order: 47 },
      { par: 145, high: false, cover: 10, stock: 120, incoming: 0, effective: 160, order: 40 },
      { par: 145, high: true, cover: 10, stock: 120, incoming: 0, effective: 182, order: 62 },
    ];
    for (const row of rows) {
      const split = Math.floor(row.stock / 2);
      expect(calculateLine({
        par: row.par,
        highToPct: 15,
        highToOn: row.high,
        coverPct: row.cover,
        shelf: split,
        storage: row.stock - split,
        incoming: row.incoming,
        hasSupplier: true,
      }), JSON.stringify(row)).toMatchObject({
        on_hand: row.stock,
        effective_par: row.effective,
        preview_order: row.order,
        shortage: row.order,
      });
    }
  });

  it("matches AC-30 for Biscuits", () => {
    expect(calculateLine({
      ...base, par: 16, highToPct: 15, highToOn: false, coverPct: 0, shelf: 5, storage: 10, incoming: 0,
    })).toMatchObject({
      on_hand: 15,
      effective_par: 16,
      preview_order: 1,
      shortage: 1,
      result: "order",
    });
  });

  it("treats a blank quantity as unknown, not zero, and explicit zero as counted", () => {
    const blank = calculateLine({ ...base, shelf: null, storage: 10 });
    expect(blank).toMatchObject({
      on_hand: null,
      effective_par: 70,
      preview_order: null,
      shortage: null,
      result: "ok",
    });
    expect(calculateLine({ ...base, shelf: 10, storage: null }).on_hand).toBeNull();
    expect(calculateLine({ ...base, shelf: null, storage: null }).preview_order).toBeNull();
    expect(calculateLine({ ...base, shelf: 0, storage: 0 })).toMatchObject({
      on_hand: 0,
      preview_order: 70,
      shortage: 70,
      result: "order",
    });
  });

  it("does not order an item without a PAR and flags the missing value", () => {
    expect(calculateLine({ ...base, par: null, shelf: 5, storage: 10, incoming: 0 })).toMatchObject({
      on_hand: 15,
      effective_par: null,
      preview_order: 0,
      shortage: 0,
      result: "ok",
      no_par: true,
    });
  });

  it("classifies a shortage without a supplier as No supplier", () => {
    expect(calculateLine({ ...base, hasSupplier: false })).toMatchObject({
      preview_order: 20,
      result: "no_supplier",
    });
    expect(calculateLine({ ...base, hasSupplier: false, shelf: 70, storage: 0 }))
      .toMatchObject({ preview_order: 0, result: "ok" });
  });

  it("keeps incoming quantities from being ordered twice", () => {
    expect(calculateLine({ ...base, shelf: 20, storage: 25, incoming: 20 })).toMatchObject({
      on_hand: 45,
      preview_order: 5,
      shortage: 5,
    });
    expect(calculateLine({ ...base, shelf: 0, storage: 0, incoming: 70 })).toMatchObject({
      preview_order: 0,
      result: "ok",
    });
  });
});
