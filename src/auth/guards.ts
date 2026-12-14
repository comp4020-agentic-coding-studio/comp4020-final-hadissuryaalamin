import type { FastifyReply, FastifyRequest } from "fastify";
import type { Role } from "../db/types.ts";
import type { CurrentSession } from "./current-session.ts";
import { readSessionCookie, verifySessionToken, type SessionPayload } from "./session.ts";

declare module "fastify" {
  interface FastifyRequest {
    /** The database identity resolved by the application's onRequest hook; a bare payload keeps standalone fixtures compiling. */
    session?: CurrentSession | SessionPayload;
    /** Set by the application hook when a signed cookie no longer resolves to a user. */
    sessionInvalid?: boolean;
    /** Set by `requireRole` when it 403s a signed-in user, so the server can log who was refused. */
    roleRefused?: string;
  }
}

/**
 * Prefers the identity the application hook resolved from the database. A
 * bare Fastify instance in a unit test may have no hook, so the signed cookie
 * is still accepted there; the running app always sets `sessionInvalid` when
 * a cookie fails to resolve, which wins over the cookie's role.
 */
function identity(request: FastifyRequest): CurrentSession | SessionPayload | null {
  if (request.session) return request.session;
  if (request.sessionInvalid) return null;
  return verifySessionToken(readSessionCookie(request.headers.cookie));
}

/** Fastify preHandler-shaped guard: 401s any request without a resolved identity. */
export async function requireAuth(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const session = identity(request);
  if (!session) {
    await reply.code(401).send({ error: "Unauthorized" });
    return;
  }
  request.session = session;
}

/** Fastify preHandler-shaped guard factory: 401s with no identity, 403s if the current role is not allowed. */
export function requireRole(...roles: Role[]) {
  return async function roleGuard(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const session = identity(request);
    if (!session) {
      await reply.code(401).send({ error: "Unauthorized" });
      return;
    }
    request.session = session;
    if (!roles.includes(session.role)) {
      request.roleRefused = roles.join(", ");
      await reply.code(403).send({ error: "Forbidden" });
    }
  };
}
