import fastify from "fastify";
import { beforeAll, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { createConnection } from "../../db/connection.ts";
import { createSessionToken, SESSION_COOKIE_NAME } from "../../auth/session.ts";
import type { Role } from "../../db/types.ts";
import type { FastifyReply } from "fastify";
import channelManagerRoutes, {
  CHANNEL_MANAGER_ROUTES,
  channelManagerActorFromSession,
  replyChannelManagerError,
} from "./routes.ts";
import { ChannelManagerAccessError, ChannelManagerError } from "./errors.ts";
import { ChannexUpstreamError, HttpChannexClient, InMemoryChannexClient, type ChannexClient } from "./channex-client.ts";
import { CHANNEL_MANAGER_SYNC_SCOPE } from "./sync-auth.ts";

beforeAll(() => {
  process.env.SESSION_SECRET = "test-secret";
});

function cookie(userId: number, role: Role): { cookie: string } {
  const token = createSessionToken({ user_id: userId, role });
  return { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}` };
}

async function setupApp(opts?: { channexClient?: ChannexClient }) {
  const db = createConnection(":memory:");
  const app = fastify();
  await app.register(channelManagerRoutes, { db, channexClient: opts?.channexClient });
  await app.ready();
  return { app, db };
}

function routeUrl(route: { path: string }): string {
  return "/api/channel-manager" + route.path.replace(/:(\w+)/g, "1");
}

function cronHeaders(secret: string): Record<string, string> {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const signature = "v1=" + createHmac("sha256", secret).update(`${CHANNEL_MANAGER_SYNC_SCOPE}:${timestamp}`).digest("hex");
  return { "x-staycrew-timestamp": timestamp, "x-staycrew-signature": signature };
}

function fakeReply() {
  const sent: Array<{ status: number; body: unknown }> = [];
  const reply = {
    code(status: number) {
      return { send: async (body: unknown) => { sent.push({ status, body }); } };
    },
  };
  return { reply: reply as unknown as FastifyReply, sent };
}

describe("Channel Manager route table", () => {
  for (const route of CHANNEL_MANAGER_ROUTES) {
    const url = routeUrl(route);

    it(`401s ${route.method} ${route.path} without a session`, async () => {
      const { app, db } = await setupApp();
      const response = await app.inject({ method: route.method, url });
      expect(response.statusCode).toBe(401);
      await app.close();
      db.close();
    });

    const wrongRoles: Role[] = ["cleaner", "storekeeper", "purchasing"];
    if (!route.roles.includes("frontdesk")) wrongRoles.push("frontdesk");
    for (const role of wrongRoles) {
      it(`403s a ${role} on ${route.method} ${route.path}`, async () => {
        const { app, db } = await setupApp();
        const response = await app.inject({ method: route.method, url, headers: cookie(1, role) });
        expect(response.statusCode).toBe(403);
        expect(response.json()).toEqual({ error: "Forbidden" });
        await app.close();
        db.close();
      });
    }

    it(`503s an allowed role on ${route.method} ${route.path}`, async () => {
      const { app, db } = await setupApp();
      const response = await app.inject({ method: route.method, url, headers: cookie(1, route.roles[0]) });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({
        error: "Channel Manager needs PostgreSQL, which is not available.",
        code: "channel_manager_unavailable",
      });
      await app.close();
      db.close();
    });
  }

  it("403s a wrong role before parsing a malformed JSON body on an admin-only route", async () => {
    const { app, db } = await setupApp();
    const response = await app.inject({
      method: "PUT",
      url: "/api/channel-manager/properties/1/settings",
      headers: { ...cookie(1, "cleaner"), "content-type": "application/json" },
      payload: '{"currency":',
    });
    expect(response.statusCode).toBe(403);
    await app.close();
    db.close();
  });
});

describe("Channex webhook route", () => {
  it("503s when CHANNEX_WEBHOOK_SECRET is unset", async () => {
    delete process.env.CHANNEX_WEBHOOK_SECRET;
    const { app, db } = await setupApp();
    const response = await app.inject({ method: "POST", url: "/api/webhooks/channex" });
    expect(response.statusCode).toBe(503);
    await app.close();
    db.close();
  });

  it("401s a wrong secret", async () => {
    process.env.CHANNEX_WEBHOOK_SECRET = "whsec";
    const { app, db } = await setupApp();
    const response = await app.inject({
      method: "POST",
      url: "/api/webhooks/channex",
      headers: { "x-channex-webhook-secret": "wrong" },
    });
    expect(response.statusCode).toBe(401);
    await app.close();
    db.close();
  });

  it("503s channex_unconfigured when no channexClient is configured", async () => {
    process.env.CHANNEX_WEBHOOK_SECRET = "whsec";
    const { app, db } = await setupApp();
    const response = await app.inject({
      method: "POST",
      url: "/api/webhooks/channex",
      headers: { "x-channex-webhook-secret": "whsec" },
    });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: "Channex is not configured.", code: "channex_unconfigured" });
    await app.close();
    db.close();
  });

  it("503s channel_manager_unavailable on SQLite after a correct credential", async () => {
    process.env.CHANNEX_WEBHOOK_SECRET = "whsec";
    const client = new InMemoryChannexClient();
    const { app, db } = await setupApp({ channexClient: client });
    const response = await app.inject({
      method: "POST",
      url: "/api/webhooks/channex",
      headers: { "x-channex-webhook-secret": "whsec" },
    });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      error: "Channel Manager needs PostgreSQL, which is not available.",
      code: "channel_manager_unavailable",
    });
    await app.close();
    db.close();
  });
});

describe("Internal channel-manager sync route", () => {
  it("503s when CRON_SECRET is unset", async () => {
    delete process.env.CRON_SECRET;
    const { app, db } = await setupApp();
    const response = await app.inject({ method: "POST", url: "/api/internal/channel-manager/sync" });
    expect(response.statusCode).toBe(503);
    await app.close();
    db.close();
  });

  it("401s a wrong signature", async () => {
    process.env.CRON_SECRET = "cron-secret";
    const { app, db } = await setupApp();
    const response = await app.inject({
      method: "POST",
      url: "/api/internal/channel-manager/sync",
      headers: { "x-staycrew-timestamp": "1", "x-staycrew-signature": "v1=deadbeef" },
    });
    expect(response.statusCode).toBe(401);
    await app.close();
    db.close();
  });

  it("refuses a bearer token", async () => {
    process.env.CRON_SECRET = "cron-secret";
    const { app, db } = await setupApp();
    const response = await app.inject({
      method: "POST",
      url: "/api/internal/channel-manager/sync",
      headers: { authorization: "Bearer abc" },
    });
    expect(response.statusCode).toBe(401);
    await app.close();
    db.close();
  });

  it("503s channel_manager_unavailable on SQLite after a correct credential", async () => {
    process.env.CRON_SECRET = "cron-secret";
    const client = new InMemoryChannexClient();
    const { app, db } = await setupApp({ channexClient: client });
    const response = await app.inject({
      method: "POST",
      url: "/api/internal/channel-manager/sync",
      headers: cronHeaders("cron-secret"),
    });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      error: "Channel Manager needs PostgreSQL, which is not available.",
      code: "channel_manager_unavailable",
    });
    await app.close();
    db.close();
  });
});

describe("replyChannelManagerError", () => {
  it("maps ChannelManagerAccessError to 403 Forbidden", async () => {
    const { reply, sent } = fakeReply();
    await replyChannelManagerError(reply, new ChannelManagerAccessError(["admin"]));
    expect(sent).toEqual([{ status: 403, body: { error: "Forbidden" } }]);
  });

  it("maps ChannelManagerError to its status and body", async () => {
    const { reply, sent } = fakeReply();
    await replyChannelManagerError(reply, new ChannelManagerError("property_not_found"));
    expect(sent).toEqual([{ status: 404, body: { error: "The property was not found.", code: "property_not_found" } }]);
  });

  it("maps ChannexUpstreamError to 502 with its sanitized detail", async () => {
    const { reply, sent } = fakeReply();
    await replyChannelManagerError(reply, new ChannexUpstreamError("Channex said no"));
    expect(sent).toEqual([{
      status: 502,
      body: { error: "Channex did not accept the request.", code: "channex_upstream_error", detail: "Channex said no" },
    }]);
  });

  it("never puts a Channex API key in the mapped upstream error body", async () => {
    const apiKey = "sk-test-123";
    const fetchImpl = (async () => new Response(JSON.stringify({ message: `failed for ${apiKey}` }), {
      status: 500,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
    const client = new HttpChannexClient({ apiKey, fetch: fetchImpl });
    let caught: unknown;
    try {
      await client.fetchRevisionFeed();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ChannexUpstreamError);
    const { reply, sent } = fakeReply();
    await replyChannelManagerError(reply, caught);
    expect(JSON.stringify(sent[0].body)).not.toContain(apiKey);
  });
});

describe("channelManagerActorFromSession", () => {
  it("builds the web actor from a CurrentSession", async () => {
    const actor = await channelManagerActorFromSession({ user_id: 1, username: "ad", role: "admin" });
    expect(actor).toEqual({ userId: 1, username: "ad", role: "admin", via: "web" });
  });
});
