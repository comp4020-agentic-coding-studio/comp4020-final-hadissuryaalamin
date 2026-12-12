import fastify from "fastify";
import { beforeAll, describe, expect, it } from "vitest";
import { createConnection } from "../../db/connection.ts";
import { createSessionToken, SESSION_COOKIE_NAME } from "../../auth/session.ts";
import type { Role } from "../../db/types.ts";
import { STOCKTAKE_CATALOGUE_ROUTES } from "./catalogue-routes.ts";
import { STOCKTAKE_ACCOUNT_ROUTES } from "./account-routes.ts";
import { STOCKTAKE_COUNT_ROUTES } from "./count-routes.ts";
import { STOCKTAKE_IMAGE_ROUTES } from "./image-routes.ts";
import { STOCKTAKE_PURGE_ROUTES } from "./purge-routes.ts";
import { STOCKTAKE_REQUEST_ROUTES } from "./request-routes.ts";
import {
  IMAGE_BODY_LIMIT,
  stocktakeGuard,
  stocktakeHandler,
  registerStocktakeImageParser,
} from "./routes.ts";

beforeAll(() => {
  process.env.SESSION_SECRET = "test-secret";
});

function cookie(userId: number, role: Role): { cookie: string } {
  const token = createSessionToken({ user_id: userId, role });
  return { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}` };
}

function buildProbeApp() {
  const db = createConnection(":memory:");
  const app = fastify();
  app.get(
    "/api/stocktake/probe",
    { onRequest: stocktakeGuard("storekeeper") },
    stocktakeHandler({ db }, async () => ({ ok: true })),
  );
  app.get(
    "/api/stocktake/admin-probe",
    { onRequest: stocktakeGuard("admin") },
    stocktakeHandler({ db }, async () => ({ ok: true })),
  );
  return { app, db };
}

describe("Stocktake route boundary", () => {
  it("401s a signed-out caller before the adapter check", async () => {
    const { app, db } = buildProbeApp();
    const response = await app.inject({ method: "GET", url: "/api/stocktake/probe" });
    expect(response.statusCode).toBe(401);
    await app.close();
    db.close();
  });

  it("403s a Cleaner before the adapter check", async () => {
    const { app, db } = buildProbeApp();
    const response = await app.inject({
      method: "GET", url: "/api/stocktake/probe", headers: cookie(5, "cleaner"),
    });
    expect(response.statusCode).toBe(403);
    await app.close();
    db.close();
  });

  it("403s a role the route does not allow", async () => {
    const { app, db } = buildProbeApp();
    const response = await app.inject({
      method: "GET", url: "/api/stocktake/probe", headers: cookie(1, "admin"),
    });
    expect(response.statusCode).toBe(403);
    await app.close();
    db.close();
  });

  it("503s an allowed role when the adapter is SQLite", async () => {
    const { app, db } = buildProbeApp();
    const response = await app.inject({
      method: "GET", url: "/api/stocktake/probe", headers: cookie(7, "storekeeper"),
    });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      error: "Stocktake needs PostgreSQL, which is not available.",
      code: "stocktake_unavailable",
    });
    await app.close();
    db.close();
  });
});

describe("Stocktake image upload boundary", () => {
  function buildImageProbe() {
    const db = createConnection(":memory:");
    const app = fastify();
    registerStocktakeImageParser(app);
    app.post(
      "/api/stocktake/probe-image",
      { onRequest: stocktakeGuard("storekeeper"), bodyLimit: IMAGE_BODY_LIMIT },
      stocktakeHandler({ db }, async () => ({ ok: true })),
    );
    return { app, db };
  }

  it("accepts an image request up to four megabytes and applies the route body limit", async () => {
    const { app, db } = buildImageProbe();
    const accepted = await app.inject({
      method: "POST",
      url: "/api/stocktake/probe-image",
      headers: { ...cookie(3, "storekeeper"), "content-type": "image/jpeg" },
      payload: Buffer.alloc(IMAGE_BODY_LIMIT),
    });
    expect(accepted.statusCode).toBe(503);

    const refused = await app.inject({
      method: "POST",
      url: "/api/stocktake/probe-image",
      headers: { ...cookie(3, "storekeeper"), "content-type": "image/jpeg" },
      payload: Buffer.alloc(IMAGE_BODY_LIMIT + 1),
    });
    expect(refused.statusCode).toBe(413);
    await app.close();
    db.close();
  });
});

describe("Stocktake route ownership", () => {
  it("lists every route named for each module", () => {
    const shape = (routes: readonly { method: string; path: string; roles: readonly string[] }[]) =>
      routes.map((route) => `${route.method} ${route.path} [${route.roles.join(",")}]`).sort();

    expect(shape(STOCKTAKE_CATALOGUE_ROUTES)).toEqual([
      "DELETE /items/:id/photo [admin]",
      "GET /catalogue [admin]",
      "POST /categories [admin]",
      "POST /items [admin]",
      "POST /items/:id/photo [admin]",
      "POST /suppliers [admin]",
      "PUT /categories/:id [admin]",
      "PUT /items/:id [admin]",
      "PUT /settings/high-to [admin]",
      "PUT /suppliers/:id [admin]",
    ]);
    expect(shape(STOCKTAKE_ACCOUNT_ROUTES)).toEqual([
      "GET /accounts [admin]",
      "POST /accounts [admin]",
    ]);
    expect(shape(STOCKTAKE_COUNT_ROUTES)).toEqual([
      "DELETE /counts/:id/photos/:imageId [storekeeper]",
      "GET /counts [admin,storekeeper,purchasing]",
      "GET /counts/:id [admin,storekeeper,purchasing]",
      "GET /today [storekeeper]",
      "POST /counts [storekeeper]",
      "POST /counts/:id/discard [storekeeper]",
      "POST /counts/:id/lines [storekeeper]",
      "POST /counts/:id/lines/:itemId/confirm [storekeeper]",
      "POST /counts/:id/photos [storekeeper]",
      "POST /counts/:id/submit [storekeeper]",
      "PUT /counts/:id/lines/:itemId [storekeeper]",
    ]);
    expect(shape(STOCKTAKE_REQUEST_ROUTES)).toEqual([
      "GET /requests [admin,storekeeper,purchasing]",
      "GET /requests/:id [admin,storekeeper,purchasing]",
      "POST /requests/:id/approve [purchasing]",
      "POST /requests/:id/lines/:lineId/evidence [purchasing]",
      "POST /requests/:id/receive [storekeeper]",
      "POST /requests/:id/reject [purchasing]",
      "PUT /requests/:id/lines/:lineId/confirmed [purchasing]",
    ]);
    expect(shape(STOCKTAKE_IMAGE_ROUTES)).toEqual([
      "GET /images/:id [admin,storekeeper,purchasing]",
    ]);
    expect(STOCKTAKE_PURGE_ROUTES).toEqual([
      { method: "POST", path: "/api/internal/stocktake/purge", auth: "scheduler" },
    ]);
  });
});
