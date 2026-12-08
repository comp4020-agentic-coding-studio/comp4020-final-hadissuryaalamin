import fastify from "fastify";
import type Database from "better-sqlite3";
import { beforeAll, describe, expect, it } from "vitest";
import orderRoutes from "../api/orders.ts";
import stockRoutes from "../api/stock.ts";
import { createSessionToken, SESSION_COOKIE_NAME } from "../auth/index.ts";
import { createConnection } from "../db/connection.ts";
import { grantTool } from "../tools/access.ts";
import { runTool, TOOLS_FOR_ROLE } from "./tools.ts";

beforeAll(() => { process.env.SESSION_SECRET = "test-secret"; });

const cookieFor = (userId: number, role: "admin" | "cleaner") =>
  ({ cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSessionToken({ user_id: userId, role }))}` });

/**
 * Users: 1 admin, 2 cleaner with the stock grant (an SR Buddy), 3 cleaner without it.
 *
 * Stock sessions: #1 finished (older), #2 finished (the latest), #4 still open. Linen: #3 finished.
 * The tool must read #2 and #3 and ignore #1 and #4.
 * Orders: #1 requested, #2 placed with one line fully received, #3 received, #4 cancelled, #5 draft.
 * Only #1 and #2 are open.
 */
async function world() {
  const db = createConnection(":memory:");
  db.exec(`
    INSERT INTO users (id, username, password_hash, role) VALUES (1, 'boss', 'h', 'admin'), (2, 'sam', 'h', 'cleaner'), (3, 'kim', 'h', 'cleaner');
    INSERT INTO cleaners (user_id, rank) VALUES (2, 'normal'), (3, 'normal');
    INSERT INTO stock_items (id, name, category, stocktake_type, par, par_unit, supplier) VALUES
      (1, 'Tissue', 'Consumables', 'stock', 40, NULL, 'Woolworths'),
      (2, 'Soap', 'Consumables', 'stock', 10, NULL, 'Woolworths'),
      (3, 'Pump', 'Containers', 'stock', NULL, NULL, NULL),
      (4, 'Bath towel', 'Capital Linen', 'capital_linen', 145, 'bundles', NULL);
    INSERT INTO stocktake_sessions (id, type, status, counted_by, started_at, finished_at) VALUES
      (1, 'stock', 'finished', 2, '2026-12-01T08:00:00.000Z', '2026-12-01T09:00:00.000Z'),
      (2, 'stock', 'finished', 2, '2026-12-08T08:00:00.000Z', '2026-12-08T09:00:00.000Z'),
      (3, 'capital_linen', 'finished', 2, '2026-12-08T07:00:00.000Z', '2026-12-08T07:30:00.000Z');
    INSERT INTO stocktake_sessions (id, type, status, counted_by, started_at) VALUES (4, 'stock', 'open', 2, '2026-12-09T08:00:00.000Z');
    INSERT INTO stock_counts (session_id, item_id, quantity) VALUES
      (1, 1, 5), (1, 2, 0),
      (2, 1, 38), (2, 2, 10),
      (3, 4, 100),
      (4, 1, 0);
    INSERT INTO purchase_orders (id, reference, supplier, status, requested_at) VALUES
      (1, 'ST-2-1', 'Woolworths', 'requested', '2026-12-08T09:00:01.000Z'),
      (2, 'ST-1-1', 'Local', 'placed', '2026-12-01T09:00:01.000Z'),
      (3, 'ST-1-2', 'Done Ltd', 'received', '2026-12-01T09:00:02.000Z'),
      (4, 'ST-1-3', 'Gone Ltd', 'cancelled', '2026-12-01T09:00:03.000Z'),
      (5, 'ST-2-2', 'Unsent Ltd', 'draft', NULL);
    INSERT INTO purchase_order_lines (id, order_id, item_id, item_name, counted, requested, ordered) VALUES
      (1, 1, 1, 'Tissue', 38, 2, 0),
      (2, 2, 1, 'Tissue', 5, 35, 6), (3, 2, 2, 'Soap', 0, 10, 3),
      (4, 3, 1, 'Tissue', 5, 35, 35),
      (5, 4, 2, 'Soap', 0, 10, 0),
      (6, 5, 1, 'Tissue', 5, 35, 0);
    INSERT INTO deliveries (id, order_id, received_by) VALUES (1, 2, 2);
    INSERT INTO delivery_lines (delivery_id, order_line_id, quantity) VALUES (1, 2, 2), (1, 3, 3);
  `);
  await grantTool(db, 2, "stocktake-delivery", "sr_buddy");
  return { db, admin: 1, buddy: 2, outsider: 3 };
}

const ctx = (db: Database.Database, userId: number, role: "admin" | "cleaner") => ({ db, role, userId });

describe("stock tools are listed for every role", () => {
  it("lists both read tools for cleaners and admins", () => {
    for (const role of ["cleaner", "admin"] as const) {
      const names = TOOLS_FOR_ROLE[role].map((tool) => tool.name);
      expect(names).toContain("get_low_stock");
      expect(names).toContain("get_open_orders");
    }
  });

  it("offers no tool that writes stock data", () => {
    const stockish = [...TOOLS_FOR_ROLE.cleaner, ...TOOLS_FOR_ROLE.admin].map((tool) => tool.name).filter((name) => /stock|order|deliver|count/.test(name));
    expect([...new Set(stockish)].sort()).toEqual(["get_low_stock", "get_open_orders"]);
  });
});

describe("get_low_stock", () => {
  it("returns the latest finished session of each type, ignoring older and open ones", async () => {
    const { db, admin } = await world();
    const result = await runTool("get_low_stock", ctx(db, admin, "admin")) as { sessions: { type: string; session_id: number; finished_at: string;
      items: { name: string; category: string; supplier: string | null; par: number; par_unit: string | null; counted: number; short: number }[] }[] };
    expect(result.sessions.map((s) => [s.type, s.session_id])).toEqual([["stock", 2], ["capital_linen", 3]]);
    expect(result.sessions[0].items).toEqual([
      { name: "Tissue", category: "Consumables", supplier: "Woolworths", par: 40, par_unit: null, counted: 38, short: 2 },
    ]);
    expect(result.sessions[1].items).toEqual([
      { name: "Bath towel", category: "Capital Linen", supplier: null, par: 145, par_unit: "bundles", counted: 100, short: 45 },
    ]);
    expect(result.sessions[0].finished_at).toBe("2026-12-08T09:00:00.000Z");
  });

  it("omits a type that has no finished session and never invents numbers for it", async () => {
    const db = createConnection(":memory:");
    db.exec(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'boss', 'h', 'admin');`);
    expect(await runTool("get_low_stock", ctx(db, 1, "admin"))).toEqual({ sessions: [] });
  });

  it("never lists an item with no par", async () => {
    const { db, admin } = await world();
    const result = await runTool("get_low_stock", ctx(db, admin, "admin")) as { sessions: { items: { name: string }[] }[] };
    expect(result.sessions.flatMap((s) => s.items.map((i) => i.name))).not.toContain("Pump");
  });

  it("returns the same numbers as GET /api/stock/shortfall for the same data", async () => {
    const { db, buddy } = await world();
    const app = fastify();
    app.register(stockRoutes, { db });
    const tool = await runTool("get_low_stock", ctx(db, buddy, "cleaner")) as { sessions: { type: string; items: { name: string; par: number; counted: number; short: number }[] }[] };
    for (const type of ["stock", "capital_linen"]) {
      const page = (await app.inject({ method: "GET", url: `/api/stock/shortfall?type=${type}`, headers: cookieFor(buddy, "cleaner") })).json() as
        { shortfall: { item: { name: string; par: number }; counted: number; short: number }[] };
      const fromTool = tool.sessions.find((s) => s.type === type)!.items;
      expect(fromTool.map(({ name, par, counted, short }) => ({ name, par, counted, short })))
        .toEqual(page.shortfall.map(({ item, counted, short }) => ({ name: item.name, par: item.par, counted, short })));
    }
  });
});

describe("get_open_orders", () => {
  type Result = { orders: { id: number; reference: string; supplier: string; status: string; requested_at: string | null;
    lines: { item_name: string; requested: number; ordered: number; received: number; outstanding: number }[] }[] };

  it("returns requested and placed orders only, newest first", async () => {
    const { db, admin } = await world();
    const result = await runTool("get_open_orders", ctx(db, admin, "admin")) as Result;
    expect(result.orders.map((o) => [o.id, o.status])).toEqual([[2, "placed"], [1, "requested"]]);
  });

  it("shows what was asked for on a requested order and only the unreceived lines on a placed one", async () => {
    const { db, admin } = await world();
    const { orders } = await runTool("get_open_orders", ctx(db, admin, "admin")) as Result;
    const requested = orders.find((o) => o.id === 1)!;
    expect(requested.lines).toEqual([{ item_name: "Tissue", requested: 2, ordered: 0, received: 0, outstanding: 0 }]);
    const placed = orders.find((o) => o.id === 2)!;
    expect(placed.lines).toEqual([{ item_name: "Tissue", requested: 35, ordered: 6, received: 2, outstanding: 4 }]);
  });

  it("returns the same numbers as GET /api/orders for the same data", async () => {
    const { db, buddy } = await world();
    const app = fastify();
    app.register(orderRoutes, { db });
    const tool = await runTool("get_open_orders", ctx(db, buddy, "cleaner")) as Result;
    for (const status of ["requested", "placed"]) {
      const page = (await app.inject({ method: "GET", url: `/api/orders?status=${status}`, headers: cookieFor(buddy, "cleaner") })).json() as
        { orders: { id: number; outstanding: number; lines: { item_name: string; requested: number; ordered: number; received: number; outstanding: number }[] }[] };
      expect(page.orders.length).toBeGreaterThan(0);
      for (const order of page.orders) {
        const fromTool = tool.orders.find((o) => o.id === order.id)!;
        expect(fromTool.lines.reduce((sum, line) => sum + line.outstanding, 0)).toBe(order.outstanding);
        for (const line of fromTool.lines) {
          const onPage = order.lines.find((candidate) => candidate.item_name === line.item_name)!;
          expect(line).toEqual({ item_name: onPage.item_name, requested: onPage.requested, ordered: onPage.ordered, received: onPage.received, outstanding: onPage.outstanding });
        }
      }
    }
  });

  it("never exposes who requested an order or its Slack identifiers", async () => {
    const { db, admin } = await world();
    const { orders } = await runTool("get_open_orders", ctx(db, admin, "admin")) as Result;
    for (const order of orders) {
      expect(Object.keys(order).sort()).toEqual(["id", "lines", "placed_at", "reference", "requested_at", "status", "supplier"]);
    }
  });
});

describe("access", () => {
  const FORBIDDEN = { status: "forbidden", message: expect.stringMatching(/not been given access.*admin/i) };

  it("gives an account with no grant the refusal text, not data", async () => {
    const { db, outsider } = await world();
    expect(await runTool("get_low_stock", ctx(db, outsider, "cleaner"))).toEqual(FORBIDDEN);
    expect(await runTool("get_open_orders", ctx(db, outsider, "cleaner"))).toEqual(FORBIDDEN);
  });

  it("lets a granted SR Buddy and an admin without any grant read the data", async () => {
    const { db, buddy, admin } = await world();
    expect(await runTool("get_low_stock", ctx(db, buddy, "cleaner"))).toHaveProperty("sessions");
    expect(await runTool("get_open_orders", ctx(db, buddy, "cleaner"))).toHaveProperty("orders");
    expect(db.prepare("SELECT count(*) AS n FROM tool_access WHERE user_id = ?").get(admin)).toEqual({ n: 0 });
    expect(await runTool("get_low_stock", ctx(db, admin, "admin"))).toHaveProperty("sessions");
  });

  it("starts giving the refusal again the moment a grant is revoked", async () => {
    const { db, buddy } = await world();
    db.prepare("DELETE FROM tool_access WHERE user_id = ?").run(buddy);
    expect(await runTool("get_open_orders", ctx(db, buddy, "cleaner"))).toEqual(FORBIDDEN);
  });
});

describe("read-only", () => {
  const TABLES = ["stock_items", "stocktake_sessions", "stock_counts", "purchase_orders", "purchase_order_lines", "deliveries", "delivery_lines", "pending_proposals", "tool_access"];
  const snapshot = (db: Database.Database) => TABLES.map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all());

  it("changes nothing in the database, whatever arguments the model sends", async () => {
    const { db, admin, outsider } = await world();
    const before = snapshot(db);
    for (const name of ["get_low_stock", "get_open_orders"]) {
      await runTool(name, ctx(db, admin, "admin"), { status: "placed", delete: true, order_id: 2 });
      await runTool(name, ctx(db, outsider, "cleaner"), { status: "placed" });
    }
    expect(snapshot(db)).toEqual(before);
  });
});
