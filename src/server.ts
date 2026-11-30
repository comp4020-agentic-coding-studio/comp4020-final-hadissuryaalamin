// Fastify app entrypoint — task 006. Wires together everything tasks
// 001-005 built: the DB singleton, the hand-rolled session-cookie auth, and
// the admin/cleaner route plugins. Run directly with `node src/server.ts`
// (Node 24's native TypeScript support strips types with no build step and
// no flag — see the Dockerfile for why the runtime image relies on this
// instead of a `tsc` build stage).

import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import { marked } from "marked";
import { WebSocketServer } from "ws";
import { db } from "./db/index.ts";
import type { UserRow } from "./db/types.ts";
import { PostgresDatabase } from "./db/postgres.ts";
import {
  verifyPassword,
  createSessionToken,
  readSessionCookie,
  verifySessionToken,
  buildSessionCookieHeader,
  buildClearSessionCookieHeader,
  seedAdminIfMissing,
} from "./auth/index.ts";
import { registerClient } from "./realtime/broadcast.ts";
import { actorLabel, audit } from "./audit.ts";
import adminRoutes from "./api/admin.ts";
import cleanerRoutes from "./api/cleaner.ts";
import assistantRoutes from "./api/assistant.ts";
import slackRoutes from "./api/slack.ts";
import type { ManagedTelemetry } from "./assistant/telemetry.ts";
import { createAssistantTelemetry } from "./assistant/telemetry.ts";
import { createCloudTelemetryProvider } from "./assistant/cloud-telemetry.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));

// SESSION_SECRET signs the session cookie (see src/auth/session.ts). It must
// be set for the app to boot at all (session.ts throws without it). In
// production, set it with `flyctl secrets set SESSION_SECRET=...` so it's
// stable across restarts/redeploys — logged-in sessions survive a restart
// only if the secret doesn't change. For local dev/test convenience (so the
// server boots with zero setup) we generate a random one here when it's
// missing; that's fine for a throwaway dev session but means every restart
// invalidates existing cookies, which is acceptable for a dev box and is NOT
// how it should run in prod (hence the recommendation above).
if (!process.env.SESSION_SECRET) {
  if (process.env.DATABASE_URL || process.env.VERCEL === "1") throw new Error("SESSION_SECRET must be configured for persistent deployments");
  process.env.SESSION_SECRET = randomBytes(32).toString("base64url");
}

export function buildApp(opts: { telemetry?: ManagedTelemetry } = {}): ReturnType<typeof Fastify> {
  const app = Fastify({ logger: true });

  // Reads the session cookie (if any) on every request and attaches
  // `request.session` — the shape `requireAuth`/`requireRole` in
  // src/auth/guards.ts read off `request`. Those guards also re-derive the
  // session themselves (they need to 401/403 independently of this hook
  // running), so this hook's job is purely to make `request.session`
  // available to routes that want to know who's logged in without
  // *requiring* a session (none currently do, but it's the integration
  // point the task calls for).
  app.addHook("onRequest", async (request, reply) => {
    if (request.url.startsWith("/api/")) reply.header("cache-control","private, no-store");
    const token = readSessionCookie(request.headers.cookie);
    const session = verifySessionToken(token);
    if (session) {
      request.session = session;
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
    const { pathname } = new URL(request.url ?? "", "http://localhost");
    if (pathname !== "/ws") {
      socket.destroy();
      return;
    }

    const token = readSessionCookie(request.headers.cookie);
    const session = verifySessionToken(token);
    if (!session) {
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (client) => {
      registerClient(client);
    });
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

  // GET /readme/ — renders the real README.md to HTML. spec/invariants.test.ts
  // checks every ATX heading appears, in order, in the served text.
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

  app.register(adminRoutes, { db });
  app.register(cleanerRoutes, { db });
  app.register(assistantRoutes, { db, telemetry: opts.telemetry });
  app.register(slackRoutes, { db, deps: opts.telemetry ? { telemetry: opts.telemetry } : undefined });
  if (opts.telemetry) app.addHook("onClose", async () => {
    try { await opts.telemetry!.shutdown(); } catch { /* Telemetry must not prevent application shutdown. */ }
  });
  if (db instanceof PostgresDatabase) app.addHook("onClose", async () => { await db.close(); });

  return app;
}

const cloudProvider = createCloudTelemetryProvider();
const app = buildApp({ telemetry: cloudProvider ? createAssistantTelemetry(cloudProvider) : undefined });
let initialized: Promise<void> | undefined;

function initialize(): Promise<void> {
  // Concurrent first requests must share privilege checks, seeding, and route setup.
  return initialized ??= (async () => {
    if (db instanceof PostgresDatabase) await db.assertRuntimePrivileges();
    await seedAdminIfMissing(db);
    await app.ready();
  })().catch((error: unknown) => { initialized = undefined; throw error; });
}

export default async function handler(request: IncomingMessage, response: ServerResponse): Promise<void> {
  await initialize();
  app.server.emit("request", request, response);
}

async function main(): Promise<void> {
  await initialize();
  const port = Number(process.env.PORT ?? 8080);
  await app.listen({ host: "0.0.0.0", port });
}

if (process.env.VERCEL !== "1") main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
