import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import { marked } from "marked";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import assistantAdminRoutes from "./assistant/admin-routes.ts";
import assistantRoutes from "./assistant/routes.ts";
import preferredPropertyAdminRoutes from "./features/preferred-property/admin-routes.ts";
import cleanerRoutes from "./features/preferred-property/routes.ts";
import channelManagerRoutes from "./features/channel-manager/routes.ts";
import type { ChannexClient } from "./features/channel-manager/channex-client.ts";
import stocktakeRoutes from "./features/stocktake/routes.ts";
import type { StocktakeImageStorage } from "./features/stocktake/types.ts";
import slackAdminRoutes from "./slack/admin-routes.ts";
import slackRoutes from "./slack/routes.ts";
import type { ManagedTelemetry } from "./assistant/telemetry.ts";
import { actorLabel, audit } from "./audit.ts";
import {
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  createSessionToken,
  readSessionCookie,
  requireAuth,
  resolveCurrentSession,
  verifyPassword,
  verifySessionToken,
} from "./auth/index.ts";
import type { CurrentSession } from "./auth/index.ts";
import type { ApplicationDatabase } from "./db/postgres.ts";
import { PostgresDatabase } from "./db/postgres.ts";
import type { UserRow } from "./db/types.ts";
import { registerClient } from "./realtime/broadcast.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));

// Keep this factory outside Vercel's auto-detected Fastify entrypoint filenames.
export function buildApp(opts: {
  db: ApplicationDatabase;
  telemetry?: ManagedTelemetry;
  /** Injected private image storage; Stocktake routes return 503 when absent. */
  imageStorage?: StocktakeImageStorage;
  /** Injected Channex client; created from the environment in server.ts. */
  channexClient?: ChannexClient;
}): ReturnType<typeof Fastify> {
  const { db } = opts;
  const app = Fastify({ logger: true });

  // The signed cookie only identifies the user. The current database row
  // decides the role, so deleted users are signed out and a role change takes
  // effect at once. Guards in src/auth/guards.ts read this resolved identity.
  app.addHook("onRequest", async (request, reply) => {
    if (request.url.startsWith("/api/")) reply.header("cache-control","private, no-store");
    const token = readSessionCookie(request.headers.cookie);
    if (!token) return;
    const payload = verifySessionToken(token);
    if (!payload) return;
    const session = await resolveCurrentSession(db, payload);
    if (session) request.session = session;
    else {
      request.sessionInvalid = true;
      reply.header("set-cookie", buildClearSessionCookieHeader());
    }
  });

  app.addHook("onResponse", async (request) => {
    if (request.roleRefused && request.session && request.method !== "GET") {
      audit({
        ...await actorLabel(db, request.session.user_id),
        via: "web",
        action: `${request.method} ${request.routeOptions.url ?? request.url}`,
        outcome: "refused",
        detail: `needs ${request.roleRefused}`,
      });
    }
  });

  // WebSocket upgrade for live updates (src/realtime/broadcast.ts, task 001).
  // Hooked directly onto the raw HTTP server's `upgrade` event — this is
  // outside Fastify's request pipeline entirely, so the session cookie is
  // read and verified by hand, the same way the onRequest hook above does
  // it: same trust boundary as every HTTP route, no new auth path. No valid
  // session (or the wrong path) and the socket is destroyed instead of
  // completing the handshake.
  const wss = new WebSocketServer({ noServer: true });
  app.server.on("upgrade", (request, socket, head) => {
    void (async () => {
      try {
        const { pathname } = new URL(request.url ?? "", "http://localhost");
        if (pathname !== "/ws") {
          socket.destroy();
          return;
        }

        const token = readSessionCookie(request.headers.cookie);
        const payload = verifySessionToken(token);
        const session = payload ? await resolveCurrentSession(db, payload) : null;
        // Property sockets serve the existing Admin/Cleaner application only.
        if (!session || (session.role !== "admin" && session.role !== "cleaner")) {
          socket.destroy();
          return;
        }

        wss.handleUpgrade(request, socket, head, (client) => {
          registerClient(client, session.user_id);
        });
      } catch {
        // A refusal or lookup failure must destroy the socket, never crash the server.
        socket.destroy();
      }
    })();
  });

  // Static assets: task 007 lands its real frontend in public/; wiring this
  // up now means those files just work once they land. `index: true` means
  // GET / serves public/index.html automatically.
  app.register(fastifyStatic, {
    root: join(__dirname, "..", "public"),
    index: ["index.html"],
  });

  // POST /login — verifies username+password against `users`, sets the
  // signed session cookie.
  app.post<{ Body: { username?: string; password?: string } }>("/login", async (request, reply) => {
    const { username, password } = request.body ?? {};
    if (typeof username !== "string" || typeof password !== "string") {
      return reply.code(400).send({ error: "username and password are required" });
    }

    const user = await db.prepare("SELECT * FROM users WHERE username = ?").get(username) as UserRow | undefined;
    const valid = user ? await verifyPassword(password, user.password_hash) : false;
    if (!user || !valid) {
      audit({ actor: username, role: user?.role ?? "unknown", via: "web", action: "login", outcome: "refused", detail: "wrong username or password" });
      return reply.code(401).send({ error: "Invalid username or password" });
    }

    audit({ actor: user.username, role: user.role, via: "web", action: "login", outcome: "ok", detail: "signed in" });
    const token = createSessionToken({ user_id: user.id, role: user.role });
    reply.header("set-cookie", buildSessionCookieHeader(token));
    return reply.send({ user_id: user.id, username: user.username, role: user.role });
  });

  // POST /logout — clears the session cookie. No auth required to call it
  // (clearing an already-absent cookie is harmless).
  app.post("/logout", async (request, reply) => {
    if (request.session) {
      audit({ ...await actorLabel(db, request.session.user_id), via: "web", action: "logout", outcome: "ok", detail: "signed out" });
    }
    reply.header("set-cookie", buildClearSessionCookieHeader());
    return reply.send({ ok: true });
  });

  // GET /api/session — the resolved database identity every page starts from.
  app.get("/api/session", { preHandler: requireAuth }, async (request, reply) => {
    const { user_id, username, role } = request.session as CurrentSession;
    return reply.send({ user_id, username, role });
  });

  // Render README.md for the application's About page.
  app.get("/readme/", async (_request, reply) => {
    const markdown = readFileSync(join(__dirname, "..", "README.md"), "utf8");
    const renderer = new marked.Renderer();
    const renderImage = renderer.image.bind(renderer);
    // GitHub resolves public/ from the repo; the app serves that directory at /.
    renderer.image = (token) => renderImage({ ...token,
      href: token.href.startsWith("public/") ? `/${token.href.slice(7)}` : token.href });
    const body = marked.parse(markdown, { renderer }) as string;
    const html = `<!doctype html>
<html lang="en-AU">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>About this app</title>
    <link rel="icon" type="image/png" sizes="32x32" href="/staycrew-icon-32.png" />
    <link rel="stylesheet" href="/style.css" />
  </head>
  <body class="readme-body">
    <header class="topbar">
      <div class="brand-group">
        <a href="/" class="brand-mark" aria-label="Back to the app">SC</a>
        <span class="muted">About this app</span>
      </div>
      <a href="/">Back to the app</a>
    </header>
    <main class="card readme">
${body}
    </main>
  </body>
</html>
`;
    reply.type("text/html");
    return reply.send(html);
  });

  app.register(preferredPropertyAdminRoutes, { db });
  app.register(stocktakeRoutes, { db, imageStorage: opts.imageStorage });
  app.register(channelManagerRoutes, { db, channexClient: opts.channexClient });
  app.register(assistantAdminRoutes, { db });
  app.register(slackAdminRoutes, { db });
  app.register(cleanerRoutes, { db });
  app.register(assistantRoutes, { db, telemetry: opts.telemetry });
  app.register(slackRoutes, { db, deps: opts.telemetry ? { telemetry: opts.telemetry } : undefined });
  if (opts.telemetry) app.addHook("onClose", async () => {
    try { await opts.telemetry!.shutdown(); } catch { /* Telemetry must not prevent application shutdown. */ }
  });
  if (db instanceof PostgresDatabase) app.addHook("onClose", async () => { await db.close(); });

  return app;
}
