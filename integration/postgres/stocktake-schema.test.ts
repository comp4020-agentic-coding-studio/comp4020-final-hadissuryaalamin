import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { PostgresDatabase } from "../../src/db/postgres.ts";
import { createStocktakeFixture, STOCKTAKE_TABLES } from "./stocktake-fixture.ts";

const owner = new PostgresDatabase(inject("postgresOwnerUrl"));
const runtime = new PostgresDatabase(inject("postgresRuntimeUrl"));
const fixture = createStocktakeFixture(owner);
const API_ROLES = ["anon", "authenticated", "service_role"];

async function expectCode(work: () => Promise<unknown>, code: string): Promise<void> {
  await expect(work()).rejects.toMatchObject({ code });
}

beforeAll(async () => {
  await Promise.all([owner.query("SELECT 1"), runtime.query("SELECT 1")]);
});

beforeEach(async () => {
  await fixture.reset();
});

afterAll(async () => {
  await fixture.reset();
  await Promise.all([owner.close(), runtime.close()]);
});

describe("Stocktake schema: user roles", () => {
  it("stores all four roles and refuses any other role", async () => {
    for (const role of ["admin", "cleaner", "storekeeper", "purchasing"]) {
      expect(await fixture.user(role)).toBeGreaterThan(0);
    }
    const rows = (await owner.query("SELECT count(*) AS count FROM staycrew.users WHERE role IN ('storekeeper', 'purchasing')")).rows;
    expect(rows[0].count).toBe(2);
    await expectCode(() => fixture.user("manager"), "23514");
  });
});

describe("Stocktake schema: counts", () => {
  it("allows only one open count", async () => {
    await fixture.count({ status: "open" });
    await expectCode(() => fixture.count({ status: "open", count_date: "2027-03-01" }), "23505");
  });

  it("allows one non-discarded regular count per date and ignores discarded ones", async () => {
    await fixture.count({ count_date: "2027-04-01", status: "submitted" });
    await expectCode(() => fixture.count({ count_date: "2027-04-01" }), "23505");
    await fixture.count({ count_date: "2027-04-01", kind: "correction" });
    await fixture.count({ count_date: "2027-04-01", status: "discarded" });
    expect(await fixture.count({ count_date: "2027-04-02" })).toBeGreaterThan(0);
  });

  it("keeps count line revisions increasing when a line is removed and added again", async () => {
    const countId = await fixture.count();
    const itemId = await fixture.item();
    const first = await fixture.countLine(countId, itemId);
    const second = await fixture.countLine(countId, await fixture.item());
    await owner.query("DELETE FROM staycrew.stocktake_count_lines WHERE count_id = $1 AND item_id = $2", [countId, itemId]);
    const third = await fixture.countLine(countId, itemId);
    expect(Number(third.revision)).toBeGreaterThan(Number(second.revision));
    expect(Number(second.revision)).toBeGreaterThan(Number(first.revision));
  });
});

describe("Stocktake schema: suppliers and order days", () => {
  it("requires one to seven distinct ISO weekdays", async () => {
    for (const order_days of [[], [0], [8], [1, 1], [1, 2, 3, 4, 5, 6, 7, 1]]) {
      await expectCode(() => fixture.supplier({ order_days }), "23514");
    }
    expect(await fixture.supplier({ order_days: [1, 2, 3, 4, 5, 6, 7] })).toBeGreaterThan(0);
  });

  it("bounds the cover day and cover percentage", async () => {
    await expectCode(() => fixture.supplier({ cover_day: 0 }), "23514");
    await expectCode(() => fixture.supplier({ cover_day: 8 }), "23514");
    await expectCode(() => fixture.supplier({ cover_pct: 101 }), "23514");
    await expectCode(() => fixture.supplier({ cover_pct: -1 }), "23514");
    expect(await fixture.supplier({ cover_day: 4, cover_pct: 100 })).toBeGreaterThan(0);
  });
});

describe("Stocktake schema: settings and items", () => {
  it("starts with no settings row and allows only the single row", async () => {
    expect((await owner.query("SELECT count(*) AS count FROM staycrew.stocktake_settings")).rows[0].count).toBe(0);
    await fixture.settings();
    const editor = await fixture.user("admin");
    await expectCode(() => fixture.insert("stocktake_settings", { id: 2, updated_by: editor }), "23514");
  });

  it("bounds PAR at 99,999 and the High TO percentage at 100", async () => {
    await expectCode(() => fixture.item({ par: 100000 }), "23514");
    await expectCode(() => fixture.item({ par: -1 }), "23514");
    await expectCode(() => fixture.item({ high_to_pct: 101 }), "23514");
    await expectCode(() => fixture.item({ high_to_pct: -1 }), "23514");
    expect(await fixture.item({ par: 99999, high_to_pct: 100 })).toBeGreaterThan(0);
    expect(await fixture.item({ par: null })).toBeGreaterThan(0);
  });

  it("keeps active item names unique ignoring case and outer spaces", async () => {
    await fixture.item({ name: "Bath Towel" });
    await expectCode(() => fixture.item({ name: "  bath towel  " }), "23505");
    expect(await fixture.item({ name: "Bath Towel", active: false })).toBeGreaterThan(0);
  });
});

describe("Stocktake schema: requests", () => {
  it("allows one pending request per supplier and one for No supplier", async () => {
    const supplierId = await fixture.supplier();
    await fixture.request({ supplier_id: supplierId });
    await expectCode(() => fixture.request({ supplier_id: supplierId }), "23505");
    await fixture.request();
    await expectCode(() => fixture.request(), "23505");
    const countId = await fixture.count();
    expect(await fixture.request({ supplier_id: supplierId, status: "replaced", count_id: countId })).toBeGreaterThan(0);
  });

  it("gives every supplier request a unique PO number and none to No supplier", async () => {
    const supplierId = await fixture.supplier();
    const countId = await fixture.count();
    const first = await fixture.request({ supplier_id: supplierId, count_id: countId });
    const poNumber = (await owner.query("SELECT po_number FROM staycrew.stocktake_requests WHERE id = $1", [first])).rows[0].po_number;
    expect(poNumber).toMatch(/^PO-[0-9]{4,}$/);
    for (const bad of ["1", "PO-1", "PO-123", "po-0001", "PO-12a4", "PO-0001 "]) {
      await expectCode(() => fixture.insert("stocktake_requests", {
        po_number: bad, supplier_id: supplierId, count_id: countId, status: "replaced",
      }), "23514");
    }
    for (const good of ["PO-8001", "PO-12345"]) {
      expect(await fixture.insert("stocktake_requests", {
        po_number: good, supplier_id: supplierId, count_id: countId, status: "replaced",
      })).toBeTruthy();
    }
    await expectCode(() => fixture.insert("stocktake_requests", {
      po_number: poNumber, supplier_id: supplierId, count_id: countId, status: "replaced",
    }), "23505");
    await expectCode(() => fixture.insert("stocktake_requests", {
      po_number: "PO-9999", supplier_id: null, count_id: countId,
    }), "23514");
    await expectCode(() => fixture.insert("stocktake_requests", {
      po_number: null, supplier_id: supplierId, count_id: countId, status: "replaced",
    }), "23514");
    expect((await owner.query("SELECT po_number FROM staycrew.stocktake_requests WHERE id = $1", [await fixture.request()])).rows[0].po_number).toBeNull();
  });

  it("allows one line per request and item and keeps confirmed within requested", async () => {
    const countId = await fixture.count();
    const requestId = await fixture.request({ count_id: countId });
    const itemId = await fixture.item();
    await fixture.requestLine(requestId, itemId, { source_count_id: countId, requested: 5 });
    await expectCode(() => fixture.requestLine(requestId, itemId, { source_count_id: countId }), "23505");
    const other = await fixture.item();
    expect(await fixture.requestLine(requestId, other, { source_count_id: countId, requested: 5, confirmed: 5 })).toBeGreaterThan(0);
    const overItem = await fixture.item();
    const negativeItem = await fixture.item();
    await expectCode(() => fixture.requestLine(requestId, overItem, { source_count_id: countId, requested: 5, confirmed: 6 }), "23514");
    await expectCode(() => fixture.requestLine(requestId, negativeItem, { source_count_id: countId, requested: 5, confirmed: -1 }), "23514");
    expect(await fixture.requestLine(requestId, await fixture.item(), { source_count_id: countId, requested: 5, confirmed: 0 })).toBeGreaterThan(0);
  });

  it("caps entered and stored quantities at 2,000,000,000", async () => {
    const countId = await fixture.count();
    const itemId = await fixture.item();
    const shelfItem = await fixture.item();
    const negativeItem = await fixture.item();
    expect(await fixture.countLine(countId, itemId, { shelf: 2000000000, storage: 2000000000 })).toBeTruthy();
    await expectCode(() => fixture.countLine(countId, shelfItem, { shelf: 2000000001 }), "23514");
    await expectCode(() => fixture.countLine(countId, negativeItem, { shelf: -1 }), "23514");
    const requestId = await fixture.request();
    const requestedItem = await fixture.item();
    const incomingItem = await fixture.item();
    await expectCode(() => fixture.requestLine(requestId, requestedItem, { requested: 2000000001 }), "23514");
    await expectCode(() => fixture.requestLine(requestId, incomingItem, { incoming: 2000000001 }), "23514");
  });
});

describe("Stocktake schema: events and images", () => {
  it("requires an actor unless the event came from the system", async () => {
    const actor = await fixture.user("admin");
    await expectCode(() => fixture.event({ via: "web" }), "23514");
    await expectCode(() => fixture.event({ via: "system", actor_id: actor }), "23514");
    expect(await fixture.event({ via: "web", actor_id: actor })).toBeGreaterThan(0);
    expect(await fixture.event({ via: "system" })).toBeGreaterThan(0);
  });

  it("makes each image point at exactly what its kind needs", async () => {
    const countId = await fixture.count();
    const itemId = await fixture.item();
    const countId2 = await fixture.count({ count_date: "2027-06-01" });
    const lineId = await fixture.requestLine(await fixture.request(), itemId);
    await expectCode(() => fixture.insert("stocktake_images", {
      kind: "count_area", count_id: countId, object_key: "k1", bytes: 1, created_by: itemId,
    }), "23514");
    await expectCode(() => fixture.insert("stocktake_images", {
      kind: "count_area", count_id: countId, request_line_id: lineId, area: "unpacked",
      object_key: "k2", bytes: 1, created_by: itemId,
    }), "23514");
    await expectCode(() => fixture.insert("stocktake_images", {
      kind: "order_evidence", count_id: countId2, item_id: itemId, object_key: "k3", bytes: 1, created_by: itemId,
    }), "23514");
    await expectCode(() => fixture.insert("stocktake_images", {
      kind: "item_photo", item_id: itemId, area: "unpacked", object_key: "k4", bytes: 1, created_by: itemId,
    }), "23514");
    await expectCode(() => fixture.insert("stocktake_images", {
      kind: "count_area", count_id: countId, area: "garage", object_key: "k5", bytes: 1, created_by: itemId,
    }), "23514");
    expect(await fixture.image({ kind: "order_evidence", request_line_id: lineId })).toBeGreaterThan(0);
    expect(await fixture.image({ kind: "item_photo", item_id: itemId })).toBeGreaterThan(0);
  });
});

describe("Stocktake schema: access", () => {
  it("gives the runtime role no way to change or remove an event", async () => {
    const actor = await fixture.user("admin");
    const existing = await fixture.event({ via: "web", actor_id: actor });
    expect((await runtime.query("SELECT id FROM staycrew.stocktake_events WHERE id = $1", [existing])).rows).toHaveLength(1);
    await expect(runtime.query(
      "INSERT INTO staycrew.stocktake_events (via, action, entity_type, entity_id) VALUES ('system', 'x', 'count', 1)",
    )).resolves.toBeDefined();
    await expectCode(() => runtime.query("UPDATE staycrew.stocktake_events SET action = 'changed' WHERE id = $1", [existing]), "42501");
    await expectCode(() => runtime.query("DELETE FROM staycrew.stocktake_events WHERE id = $1", [existing]), "42501");
    expect((await runtime.query("SELECT count(*) AS count FROM staycrew.stocktake_events")).rows[0].count).toBe(2);
  });

  it("denies every new table to the Data API roles", async () => {
    for (const role of API_ROLES) {
      for (const table of STOCKTAKE_TABLES) {
        await expectCode(() => owner.transaction(async (client) => {
          await client.query(`SET LOCAL ROLE ${role}`);
          await client.query(`SELECT * FROM staycrew.${table}`);
        }), "42501");
      }
    }
  });

  it("enables row level security on every new table", async () => {
    const rows = (await owner.query(
      `SELECT relname, relrowsecurity FROM pg_class
       WHERE relnamespace = 'staycrew'::regnamespace AND relkind = 'r' AND relname = ANY($1::text[])
       ORDER BY relname`,
      [STOCKTAKE_TABLES],
    )).rows;
    expect(rows.map((row) => row.relname)).toEqual([...STOCKTAKE_TABLES].sort());
    expect(rows.every((row) => row.relrowsecurity)).toBe(true);
  });
});
