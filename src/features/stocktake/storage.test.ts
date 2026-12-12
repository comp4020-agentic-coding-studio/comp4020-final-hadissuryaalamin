import { describe, expect, it, vi } from "vitest";
import { StocktakeError } from "./errors.ts";
import {
  createHostedImageStorage,
  createInMemoryImageStorage,
  hostedImageStorageConfigFromEnv,
  randomObjectKey,
} from "./storage.ts";

describe("in-memory image storage", () => {
  it("stores, reads and deletes an object", async () => {
    const storage = createInMemoryImageStorage();
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    await storage.put("stocktake/one.jpg", bytes, "image/jpeg");
    const read = await storage.get("stocktake/one.jpg");
    expect(read?.contentType).toBe("image/jpeg");
    expect(read?.bytes.equals(bytes)).toBe(true);
    await storage.delete("stocktake/one.jpg");
    expect(await storage.get("stocktake/one.jpg")).toBeNull();
    // Deleting an object that is already gone is success.
    await storage.delete("stocktake/one.jpg");
  });

  it("returns null for an object that was never stored", async () => {
    const storage = createInMemoryImageStorage();
    expect(await storage.get("stocktake/missing.jpg")).toBeNull();
  });
});

describe("random object keys", () => {
  it("uses an unguessable name with a JPEG suffix", () => {
    const keys = new Set(Array.from({ length: 32 }, () => randomObjectKey()));
    expect(keys.size).toBe(32);
    for (const key of keys) {
      expect(key).toMatch(/^stocktake\/[0-9a-f-]{36}\.jpg$/);
      expect(key).not.toContain("..");
    }
  });
});

describe("hosted storage configuration", () => {
  it("reads the named environment settings and trims the base URL", () => {
    expect(hostedImageStorageConfigFromEnv({
      SUPABASE_URL: "https://storage.example.test/",
      SUPABASE_STORAGE_KEY: "server-only-key",
      STOCKTAKE_BUCKET: "stocktake-private",
    })).toEqual({
      url: "https://storage.example.test",
      key: "server-only-key",
      bucket: "stocktake-private",
    });
  });

  it("returns null when a setting is missing or blank", () => {
    expect(hostedImageStorageConfigFromEnv({})).toBeNull();
    expect(hostedImageStorageConfigFromEnv({
      SUPABASE_URL: "https://storage.example.test",
      SUPABASE_STORAGE_KEY: "   ",
      STOCKTAKE_BUCKET: "stocktake-private",
    })).toBeNull();
  });
});

describe("hosted storage transport", () => {
  const config = {
    url: "https://storage.example.test",
    key: "server-only-key",
    bucket: "stocktake-private",
  };

  it("uploads with a bearer header and never returns the server key", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 200 }));
    const storage = createHostedImageStorage(config, fetch);
    await storage.put("stocktake/one.jpg", Buffer.from([1, 2, 3]), "image/jpeg");
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://storage.example.test/storage/v1/object/stocktake-private/stocktake/one.jpg");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer server-only-key");
    expect(headers["content-type"]).toBe("image/jpeg");
    expect(String(init.body)).not.toContain("server-only-key");
  });

  it("reads object bytes and treats a missing object as null", async () => {
    const bytes = Buffer.from([0xff, 0xd8]);
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(bytes, { status: 200, headers: { "content-type": "image/jpeg" } }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    const storage = createHostedImageStorage(config, fetch);
    const found = await storage.get("stocktake/one.jpg");
    expect(found?.bytes.equals(bytes)).toBe(true);
    expect(found?.contentType).toBe("image/jpeg");
    expect(await storage.get("stocktake/gone.jpg")).toBeNull();
  });

  it("deletes idempotently and refuses failures with a safe error", async () => {
    const secret = "server-only-key";
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response("provider detail with " + secret, { status: 500 }));
    const storage = createHostedImageStorage(config, fetch);
    await storage.delete("stocktake/one.jpg");
    await storage.delete("stocktake/gone.jpg");
    let failure: unknown;
    try {
      await storage.delete("stocktake/failing.jpg");
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(StocktakeError);
    expect((failure as StocktakeError).code).toBe("image_storage_unavailable");
    expect(JSON.stringify(failure)).not.toContain(secret);
    expect((failure as Error).message).not.toContain(secret);
  });

  it("does not build a transport when storage is not configured", () => {
    expect(hostedImageStorageConfigFromEnv({})).toBeNull();
  });
});
