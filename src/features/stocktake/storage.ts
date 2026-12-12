// Private image-storage transport (task T12). The browser never receives a
// storage key or credential: the Stocktake routes stream bytes through this
// small interface. The hosted implementation is Supabase Storage's private
// object API; tests inject `fetch` so they never contact a hosted service.

import { randomUUID } from "node:crypto";
import { StocktakeError } from "./errors.ts";
import type { StocktakeImageStorage } from "./types.ts";

/** Vercel caps a request at 4.5 MB; the server accepts at most 4 MB (design §8). */
export const IMAGE_MAX_BYTES = 4 * 1024 * 1024;

export type HostedImageStorageConfig = {
  url: string;
  key: string;
  bucket: string;
};

export type ImageFetch = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

/** Random, unguessable object names. The browser never sees them. */
export function randomObjectKey(): string {
  return `stocktake/${randomUUID()}.jpg`;
}

function storageFailure(): StocktakeError {
  return new StocktakeError("image_storage_unavailable");
}

/** Rejects an object name that could escape the bucket prefix. */
function checkedObjectKey(objectKey: string): string {
  if (
    objectKey.trim() === "" ||
    objectKey.startsWith("/") ||
    objectKey.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    throw storageFailure();
  }
  return objectKey;
}

function objectUrl(config: HostedImageStorageConfig, objectKey: string): string {
  const encoded = checkedObjectKey(objectKey).split("/").map(encodeURIComponent).join("/");
  return `${config.url}/storage/v1/object/${encodeURIComponent(config.bucket)}/${encoded}`;
}

/** Reads the three settings named by design §8. Returns null when the hosted
 * transport is not configured, never a partial configuration. */
export function hostedImageStorageConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): HostedImageStorageConfig | null {
  const url = env.SUPABASE_URL?.trim();
  const key = env.SUPABASE_STORAGE_KEY?.trim();
  const bucket = env.STOCKTAKE_BUCKET?.trim();
  if (!url || !key || !bucket) return null;
  return { url: url.replace(/\/+$/, ""), key, bucket };
}

/** Supabase Storage private-object transport. Requests carry the server
 * credential in a header only; failures never include a response body, the
 * credential or object contents. */
export function createHostedImageStorage(
  config: HostedImageStorageConfig,
  fetchImpl: ImageFetch = globalThis.fetch,
): StocktakeImageStorage {
  async function request(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetchImpl(url, init);
    } catch {
      throw storageFailure();
    }
  }

  return {
    async put(objectKey, bytes, contentType) {
      const response = await request(objectUrl(config, objectKey), {
        method: "POST",
        headers: {
          authorization: `Bearer ${config.key}`,
          apikey: config.key,
          "content-type": contentType,
          "x-upsert": "true",
        },
        body: new Uint8Array(bytes),
      });
      if (!response.ok) throw storageFailure();
    },

    async get(objectKey) {
      const response = await request(objectUrl(config, objectKey), {
        method: "GET",
        headers: {
          authorization: `Bearer ${config.key}`,
          apikey: config.key,
        },
      });
      if (response.status === 404) return null;
      if (!response.ok) throw storageFailure();
      return {
        bytes: Buffer.from(await response.arrayBuffer()),
        contentType: response.headers.get("content-type") ?? "image/jpeg",
      };
    },

    async delete(objectKey) {
      const response = await request(objectUrl(config, objectKey), {
        method: "DELETE",
        headers: {
          authorization: `Bearer ${config.key}`,
          apikey: config.key,
        },
      });
      // An already missing object counts as deleted (design §8).
      if (!response.ok && response.status !== 404) throw storageFailure();
    },
  };
}

/** In-memory storage for tests and local runs without hosting credentials. */
export function createInMemoryImageStorage(): StocktakeImageStorage {
  const objects = new Map<string, { bytes: Buffer; contentType: string }>();
  return {
    async put(objectKey, bytes, contentType) {
      objects.set(objectKey, { bytes: Buffer.from(bytes), contentType });
    },
    async get(objectKey) {
      const object = objects.get(objectKey);
      return object ? { bytes: Buffer.from(object.bytes), contentType: object.contentType } : null;
    },
    async delete(objectKey) {
      objects.delete(objectKey);
    },
  };
}
