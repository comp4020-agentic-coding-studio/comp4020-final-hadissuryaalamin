import { beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyReply, FastifyRequest } from "fastify";
import { requireAuth, requireRole } from "./guards.ts";
import type { CurrentSession } from "./current-session.ts";

beforeAll(() => {
  process.env.SESSION_SECRET = "test-secret";
});

function fakeRequest(identity?: CurrentSession): FastifyRequest {
  return { headers: {}, session: identity } as unknown as FastifyRequest;
}

function fakeReply() {
  const reply = {
    code: vi.fn().mockReturnThis(),
    send: vi.fn().mockReturnThis(),
  };
  return reply as unknown as FastifyReply & { code: ReturnType<typeof vi.fn>; send: ReturnType<typeof vi.fn> };
}

const cleaner: CurrentSession = { user_id: 1, username: "cl", role: "cleaner" };
const admin: CurrentSession = { user_id: 2, username: "ad", role: "admin" };
const storekeeper: CurrentSession = { user_id: 3, username: "sk", role: "storekeeper" };
const purchasing: CurrentSession = { user_id: 4, username: "pu", role: "purchasing" };
const frontdesk: CurrentSession = { user_id: 5, username: "fd", role: "frontdesk" };

describe("requireAuth", () => {
  it("rejects a request with no resolved session", async () => {
    const reply = fakeReply();
    await requireAuth(fakeRequest(), reply);
    expect(reply.code).toHaveBeenCalledWith(401);
  });

  it("accepts a request with a resolved session", async () => {
    const request = fakeRequest(cleaner);
    const reply = fakeReply();
    await requireAuth(request, reply);
    expect(reply.code).not.toHaveBeenCalled();
    expect(request.session).toEqual(cleaner);
  });
});

describe("requireRole", () => {
  it("rejects a request with no resolved session with 401", async () => {
    const reply = fakeReply();
    await requireRole("admin")(fakeRequest(), reply);
    expect(reply.code).toHaveBeenCalledWith(401);
  });

  it("rejects a resolved identity whose current role is not allowed with 403", async () => {
    const request = fakeRequest(cleaner);
    const reply = fakeReply();
    await requireRole("admin")(request, reply);
    expect(reply.code).toHaveBeenCalledWith(403);
    expect(request.session).toEqual(cleaner);
  });

  it("accepts an allowed current role", async () => {
    const reply = fakeReply();
    await requireRole("admin")(fakeRequest(admin), reply);
    expect(reply.code).not.toHaveBeenCalled();
  });

  it("accepts any of several allowed roles", async () => {
    for (const identity of [admin, cleaner, storekeeper, purchasing, frontdesk]) {
      const reply = fakeReply();
      await requireRole("admin", "storekeeper", "purchasing")(fakeRequest(identity), reply);
      if (identity === cleaner || identity === frontdesk) expect(reply.code).toHaveBeenCalledWith(403);
      else expect(reply.code).not.toHaveBeenCalled();
    }
  });
});
