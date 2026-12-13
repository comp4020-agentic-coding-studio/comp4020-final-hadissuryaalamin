// Cross-feature contract checks for task T30a. These run without PostgreSQL:
// they prove that the route tables, the registered routes and the direct
// operations agree on who may call what, and that every route refuses a
// signed-out caller, a Cleaner and a disallowed Stocktake role before it
// reaches the database adapter.

import fastify from "fastify";
import { beforeAll, describe, expect, it } from "vitest";
import { createSessionToken, SESSION_COOKIE_NAME } from "../../auth/session.ts";
import { createConnection } from "../../db/connection.ts";
import type { PostgresDatabase } from "../../db/postgres.ts";
import type { Role } from "../../db/types.ts";
import { createAccount, listAccounts } from "./accounts.ts";
import { STOCKTAKE_ACCOUNT_ROUTES } from "./account-routes.ts";
import { createItem, listCatalogue, setHighTo } from "./catalogue.ts";
import { STOCKTAKE_CATALOGUE_ROUTES } from "./catalogue-routes.ts";
import {
  addLine,
  confirmLine,
  discardCount,
  getCount,
  listToday,
  saveLine,
  startCount,
  submitCount,
} from "./counts.ts";
import { STOCKTAKE_COUNT_ROUTES } from "./count-routes.ts";
import { StocktakeAccessError } from "./errors.ts";
import { STOCKTAKE_IMAGE_ROUTES } from "./image-routes.ts";
import {
  isImageUploadRequest,
  readImage,
  removeCountPhoto,
  removeItemPhoto,
  uploadCountPhoto,
  uploadEvidence,
  uploadItemPhoto,
} from "./images.ts";
import { STOCKTAKE_PURGE_ROUTES } from "./purge-routes.ts";
import { getRequestDetail, listRequests } from "./queries.ts";
import { adjustLine, approveRequest, receiveRequest, rejectRequest } from "./requests.ts";
import { STOCKTAKE_REQUEST_ROUTES } from "./request-routes.ts";
import stocktakeRoutes, { STOCKTAKE_PREFIX } from "./routes.ts";
import type { ItemInput, StocktakeActor, StocktakeImageStorage } from "./types.ts";

beforeAll(() => {
  process.env.SESSION_SECRET = "stocktake-contract-secret";
  process.env.CRON_SECRET = "stocktake-contract-cron";
});

const ROUTE_TABLES = [
  ...STOCKTAKE_CATALOGUE_ROUTES,
  ...STOCKTAKE_ACCOUNT_ROUTES,
  ...STOCKTAKE_COUNT_ROUTES,
  ...STOCKTAKE_REQUEST_ROUTES,
  ...STOCKTAKE_IMAGE_ROUTES,
];

const STOCKTAKE_ROLES = ["admin", "storekeeper", "purchasing"] as const;

function cookie(userId: number, role: Role): { cookie: string } {
  const token = createSessionToken({ user_id: userId, role });
  return { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}` };
}

function concrete(path: string): string {
  return `${STOCKTAKE_PREFIX}${path.replace(/:[A-Za-z]+/g, "999999999")}`;
}

async function buildStocktakeApp() {
  const db = createConnection(":memory:");
  const app = fastify();
  const registered: string[] = [];
  app.addHook("onRoute", (route) => {
    if (route.method === "HEAD" || route.method === "OPTIONS") return;
    registered.push(`${route.method} ${route.url}`);
  });
  await app.register(stocktakeRoutes, { db });
  await app.ready();
  return { app, db, registered };
}

describe("Stocktake route registration", () => {
  it("registers exactly the routes the module tables own", async () => {
    const { app, db, registered } = await buildStocktakeApp();
    const expected = [
      ...ROUTE_TABLES.map((route) => `${route.method} ${STOCKTAKE_PREFIX}${route.path}`),
      ...STOCKTAKE_PURGE_ROUTES.map((route) => `${route.method} ${route.path}`),
    ].sort();
    expect(registered.sort()).toEqual(expected);
    await app.close();
    db.close();
  });

  it("keeps the internal purge route behind the scheduler signature", async () => {
    const { app, db } = await buildStocktakeApp();
    const response = await app.inject({ method: "POST", url: "/api/internal/stocktake/purge" });
    expect(response.statusCode).toBe(401);
    await app.close();
    db.close();
  });
});

describe("Stocktake route access boundary", () => {
  it("refuses every route before the adapter check", async () => {
    const { app, db } = await buildStocktakeApp();
    for (const route of ROUTE_TABLES) {
      const url = concrete(route.path);
      const label = `${route.method} ${route.path}`;

      const signedOut = await app.inject({ method: route.method, url });
      expect(signedOut.statusCode, `${label} signed out`).toBe(401);

      const cleaner = await app.inject({ method: route.method, url, headers: cookie(9, "cleaner") });
      expect(cleaner.statusCode, `${label} as Cleaner`).toBe(403);

      for (const role of STOCKTAKE_ROLES) {
        if (route.roles.includes(role)) continue;
        const refused = await app.inject({ method: route.method, url, headers: cookie(9, role) });
        expect(refused.statusCode, `${label} as ${role}`).toBe(403);
      }

      for (const role of route.roles) {
        const allowed = await app.inject({ method: route.method, url, headers: cookie(9, role) });
        // Image uploads are refused by the route-local parser before the
        // adapter check; every other allowed route reaches the adapter.
        if (route.method === "POST" && isImageUploadRequest(url)) {
          expect(allowed.statusCode, `${label} as ${role}`).toBe(415);
          expect(allowed.json(), `${label} as ${role}`).toMatchObject({ code: "image_type" });
        } else {
          expect(allowed.statusCode, `${label} as ${role}`).toBe(503);
          expect(allowed.json(), `${label} as ${role}`).toMatchObject({ code: "stocktake_unavailable" });
        }
      }
    }
    await app.close();
    db.close();
  });
});

describe("Stocktake direct operations", () => {
  const db = createConnection(":memory:") as unknown as PostgresDatabase;
  const storage: StocktakeImageStorage = {
    put: async () => undefined,
    get: async () => null,
    delete: async () => undefined,
  };
  const web = (role: Role): StocktakeActor => ({ userId: 1, role, via: "web" });
  const itemInput: ItemInput = {
    name: "Contract item",
    category_id: 1,
    count_unit: "each",
    par: null,
    supplier_id: null,
    purchase_price: null,
    supplier_reference: null,
    notes: null,
    count_frequency: "weekly",
    high_to_pct: 15,
    active: true,
  };

  const cases: [string, () => Promise<unknown>][] = [
    ["listCatalogue", () => listCatalogue(db, web("storekeeper"))],
    ["createItem", () => createItem(db, itemInput, web("storekeeper"))],
    ["setHighTo", () => setHighTo(db, { on: true }, web("storekeeper"))],
    ["listToday", () => listToday(db, web("purchasing"))],
    ["startCount", () => startCount(db, web("admin"))],
    ["getCount", () => getCount(db, 1, web("cleaner"))],
    ["saveLine", () => saveLine(db, 1, 1, { shelf: 1, storage: 1, revision: 1 }, web("purchasing"))],
    ["confirmLine", () => confirmLine(db, 1, 1, { revision: 1 }, web("admin"))],
    ["addLine", () => addLine(db, 1, { item_id: 1 }, web("purchasing"))],
    ["discardCount", () => discardCount(db, 1, web("purchasing"))],
    ["submitCount", () => submitCount(db, 1, web("admin"))],
    ["listRequests", () => listRequests(db, {}, web("cleaner"))],
    ["getRequestDetail", () => getRequestDetail(db, 1, web("cleaner"))],
    ["approveRequest", () => approveRequest(db, 1, { drops: [] }, web("storekeeper"))],
    ["rejectRequest", () => rejectRequest(db, 1, { reason: "Not needed" }, web("storekeeper"))],
    ["adjustLine", () => adjustLine(db, 1, 1, { quantity: 1, reason: "Short" }, web("storekeeper"))],
    ["receiveRequest", () => receiveRequest(db, 1, { lines: [{ line_id: 1, received: 1 }] }, web("purchasing"))],
    ["listAccounts", () => listAccounts(db, web("storekeeper"))],
    ["createAccount", () => createAccount(db, { username: "x", password: "y", role: "storekeeper" }, web("storekeeper"))],
    ["readImage", () => readImage(db, storage, 1, web("cleaner"))],
    ["uploadCountPhoto", () => uploadCountPhoto(db, storage, 1, "right_shelf", Buffer.alloc(0), web("purchasing"))],
    ["removeCountPhoto", () => removeCountPhoto(db, 1, 1, web("purchasing"))],
    ["uploadItemPhoto", () => uploadItemPhoto(db, storage, 1, Buffer.alloc(0), web("storekeeper"))],
    ["removeItemPhoto", () => removeItemPhoto(db, 1, web("storekeeper"))],
    ["uploadEvidence", () => uploadEvidence(db, storage, 1, 1, Buffer.alloc(0), web("storekeeper"))],
  ];

  it("refuses a disallowed actor in every direct operation", async () => {
    for (const [name, call] of cases) {
      await expect(call(), name).rejects.toBeInstanceOf(StocktakeAccessError);
    }
  });
});
